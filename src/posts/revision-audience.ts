import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { PostEntity } from './entities/post.entity';
import { PostRevisionEntity } from './entities/post-revision.entity';
import { PostRevisionBlockAudienceEntity } from './entities/post-revision-block-audience.entity';

export type BlockAudience = Record<string, number[]>;

// 그룹은 순서 없는 집합이다. 선택 순서만 달라져도 새 이력이 생성되는 일을 막는다.
export function canonicalAudience(input: BlockAudience): BlockAudience {
  return Object.fromEntries(
    Object.entries(input).flatMap(([blockId, ids]) => {
      if (
        !blockId ||
        !Array.isArray(ids) ||
        ids.some((id) => !Number.isInteger(id) || id < 1 || id > 2147483647)
      )
        throw new BadRequestException('블록별 열람 그룹을 확인하세요.');
      return ids.length
        ? [[blockId, [...new Set(ids)].sort((a, b) => a - b)]]
        : [];
    }),
  );
}

type Link = Pick<
  PostRevisionBlockAudienceEntity,
  'revisionId' | 'blockId' | 'groupId'
>;

function byRevision(rows: Link[]) {
  const result = new Map<number, BlockAudience>();
  for (const { revisionId, blockId, groupId } of rows) {
    // LEFT JOIN에서 일치하는 그룹이 없는 이력도 결과에 남는다.
    if (groupId == null) continue;
    if (!result.has(revisionId)) result.set(revisionId, Object.create(null));
    const map = result.get(revisionId);
    (map[blockId] ??= []).push(groupId);
  }
  return result;
}

// 이력이 없을 때와 이력에 제한 블록이 없을 때를 구별한다.
// 글 자체의 권한은 원고 이력 없이도 달라질 수 있으므로 당시 등급은 가져오지 않는다.
export async function loadCurrentAudience(
  manager: EntityManager,
  post: Pick<PostEntity, 'id' | 'currentRevision' | 'currentEdition'>,
): Promise<BlockAudience> {
  const rows = await manager
    .createQueryBuilder(PostRevisionEntity, 'r')
    .leftJoin(PostRevisionBlockAudienceEntity, 'a', 'a.revisionId = r.id')
    .select('r.id', 'revisionId')
    .addSelect('a.blockId', 'blockId')
    .addSelect('a.groupId', 'groupId')
    .where(
      'r.postId = :postId AND r.revisionNo = :revision AND r.editionNo = :edition',
      {
        postId: post.id,
        revision: post.currentRevision,
        edition: post.currentEdition,
      },
    )
    .orderBy('a.groupId', 'ASC')
    .getRawMany<Link>();
  if (!rows.length)
    throw new NotFoundException('현재 원고의 이력을 찾을 수 없습니다.');
  return { ...byRevision(rows).get(rows[0].revisionId) };
}

export async function loadRevisionAudiences(
  manager: EntityManager,
  revisions: PostRevisionEntity[],
) {
  if (!revisions.length) return;
  const rows = await manager.find(PostRevisionBlockAudienceEntity, {
    where: { revisionId: In(revisions.map((r) => r.id)) },
    order: { groupId: 'ASC' },
  });
  const maps = byRevision(rows);
  for (const revision of revisions)
    revision.blockAudienceMap = { ...maps.get(revision.id) };
}

export async function insertRevisionAudience(
  manager: EntityManager,
  revisionId: number,
  audience: BlockAudience,
) {
  const rows = Object.entries(canonicalAudience(audience)).flatMap(
    ([blockId, groups]) =>
      groups.map((groupId) => ({ revisionId, blockId, groupId })),
  );
  // PostgreSQL의 한 명령당 매개변수 수를 넘기지 않도록 같은 트랜잭션에서 나누어 넣는다.
  for (let i = 0; i < rows.length; i += 1000)
    await manager.insert(
      PostRevisionBlockAudienceEntity,
      rows.slice(i, i + 1000),
    );
}
