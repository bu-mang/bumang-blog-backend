import { BadRequestException, ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { EntityManager, In } from 'typeorm';
import { UserGroupEntity } from 'src/user-groups/entities/user-group.entity';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostRevisionEntity } from './entities/post-revision.entity';
import { PostEntity } from './entities/post.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { canReadPost } from './util/canReadPost';
import { extractInlineAudience } from './util/maskContent';

type Audience = Record<string, number[]>;

// 한 블록에 같은 그룹으로 가린 문장이 여러 개면 그룹 ID 집합만으로는
// 특정 문장의 마스크가 풀린 경우를 발견할 수 없다.
function protectedRuns(content: string) {
  const runs = new Map<string, number>();
  function visit(node: unknown, blockId = '') {
    if (Array.isArray(node)) {
      node.forEach((child) => visit(child, blockId));
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id : blockId;
    const mask = (obj.styles as { masked?: unknown })?.masked;
    if (obj.type === 'text' && mask) {
      if (!id || typeof mask !== 'string' || !/^\d+(,\s*\d+)*$/.test(mask))
        throw new BadRequestException('인라인 열람 범위를 확인하세요.');
      const key = JSON.stringify([
        id,
        mask
          .split(',')
          .map(Number)
          .sort((a, b) => a - b),
        obj.text,
      ]);
      runs.set(key, (runs.get(key) ?? 0) + 1);
    }
    for (const k of ['children', 'content', 'rows', 'cells']) visit(obj[k], id);
  }
  try {
    const blocks: unknown = JSON.parse(content);
    if (!Array.isArray(blocks) || !blocks.length) throw new Error();
    visit(blocks);
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException('복원할 원고 형식을 확인하세요.');
  }
  return runs;
}

function audienceGroups(...maps: Audience[]): number[] {
  return [...new Set(maps.flatMap((map) => Object.values(map ?? {}).flat()))];
}

// 복원 중 에디터가 과거 블록의 권한이나 인라인 마스크를 잃어버려도 공개로 바뀌지 않게 한다.
function checkRestoredGroups(
  previous: Audience,
  next: Audience,
  blockIds: Set<string>,
) {
  for (const [blockId, allowed] of Object.entries(previous)) {
    if (!allowed.length) continue;
    const restored = next[blockId];
    if (
      !blockIds.has(blockId) ||
      !restored?.length ||
      restored.some((id) => !allowed.includes(id))
    ) {
      throw new BadRequestException(
        '복원할 원고의 비공개 구간과 그룹을 확인하세요.',
      );
    }
  }
}

async function validateRestore(
  manager: EntityManager,
  post: PostEntity,
  input: UpdatePostDto,
  inline: Audience,
  blockIds: Set<string>,
  role: RolesEnum,
) {
  if (
    input.restoreReviewed !== true ||
    !input.content ||
    !input.blockAudienceMap
  ) {
    throw new BadRequestException('복원할 본문과 공개 범위 확인이 필요합니다.');
  }
  const source = await manager.getRepository(PostRevisionEntity).findOneBy({
    id: input.restoredFromId,
    postId: post.id,
  });
  if (!source || !canReadPost(source.readPermission, role))
    throw new BadRequestException('이 글에 속한 원고만 복원할 수 있습니다.');

  const originalInline = extractInlineAudience(source.content);
  const restoredRuns = protectedRuns(post.content);
  for (const [key, count] of protectedRuns(source.content)) {
    if ((restoredRuns.get(key) ?? 0) < count)
      throw new BadRequestException(
        '가린 문장은 원래 권한으로 복원한 뒤 수정하세요.',
      );
  }
  checkRestoredGroups(source.blockAudienceMap, post.blockAudienceMap, blockIds);
  checkRestoredGroups(originalInline, inline, blockIds);
  return audienceGroups(source.blockAudienceMap, originalInline);
}

export function assertEditVersion(expected: number, current: number) {
  if (!Number.isInteger(expected) || expected !== current) {
    throw new ConflictException(
      '편집 중 글이 변경되었거나 이전 편집기에서 보낸 요청입니다. 원고를 보관하고 글을 새로 불러오세요.',
    );
  }
}

/** 글 잠금 이후 계산한다. 권한·분류만 바꾸면 편집 버전만 증가한다. */
export async function preparePublication(
  manager: EntityManager,
  current: PostEntity | null,
  post: PostEntity,
  input: UpdatePostDto,
  role: RolesEnum,
): Promise<boolean> {
  if (
    !current &&
    (input.newEdition || input.restoredFromId || input.restoreReviewed)
  ) {
    throw new BadRequestException('새 글은 1판으로 시작합니다.');
  }
  if (input.newEdition && !input.changeNote?.trim()) {
    throw new BadRequestException('새 판의 변경 사유를 입력하세요.');
  }
  const accessChanged =
    current &&
    (current.readPermission !== post.readPermission ||
      !isDeepStrictEqual(current.postVisibility, post.postVisibility));
  const blocksChanged =
    current &&
    !isDeepStrictEqual(current.blockAudienceMap, post.blockAudienceMap);
  const snapshot =
    !current ||
    !!input.newEdition ||
    !!input.restoredFromId ||
    blocksChanged ||
    current.title !== post.title ||
    current.content !== post.content ||
    current.previewText !== post.previewText ||
    current.thumbnailUrl !== post.thumbnailUrl;
  const blockIds = input.restoredFromId ? new Set<string>() : undefined;
  const inline = extractInlineAudience(post.content, blockIds);
  const inlineChanged =
    current &&
    current.content !== post.content &&
    !isDeepStrictEqual(extractInlineAudience(current.content), inline);

  if (input.restoredFromId && accessChanged) {
    throw new BadRequestException('복원 시 현재 글의 공개 설정을 유지하세요.');
  }
  if (snapshot) {
    const originalGroups = input.restoredFromId
      ? await validateRestore(manager, post, input, inline, blockIds, role)
      : [];
    const ids = audienceGroups(post.blockAudienceMap, inline, {
      originalGroups,
    });
    if (ids.some((id) => !Number.isInteger(id) || id < 1 || id > 2147483647))
      throw new BadRequestException('블록의 그룹 ID가 유효하지 않습니다.');
    if (ids.length) {
      // 같은 트랜잭션에서 그룹 삭제와의 경합도 막는다.
      const found = await manager.getRepository(UserGroupEntity).find({
        select: { id: true },
        where: { id: In(ids) },
        lock: { mode: 'pessimistic_read' },
      });
      if (found.length !== ids.length)
        throw new BadRequestException(
          '삭제된 그룹이 있습니다. 원고의 공개 대상을 확인하세요.',
        );
    }
  }

  if (current) {
    const revokeAll = accessChanged || blocksChanged || inlineChanged;
    if (revokeAll || (snapshot && !input.newEdition)) {
      await manager.getRepository(PostRevisionEntity).update(
        {
          postId: post.id,
          isPublic: true,
          ...(revokeAll ? {} : { editionNo: current.currentEdition }),
        },
        { isPublic: false },
      );
    }
    post.currentRevision = current.currentRevision + Number(snapshot);
    post.currentEdition = current.currentEdition + Number(!!input.newEdition);
    post.editVersion = current.editVersion + 1;
  } else {
    post.currentRevision = post.currentEdition = post.editVersion = 1;
  }
  return snapshot;
}

export async function appendRevision(
  manager: EntityManager,
  post: PostEntity,
  input: UpdatePostDto,
  editorId: number | undefined,
) {
  await manager.getRepository(PostRevisionEntity).insert({
    postId: post.id,
    revisionNo: post.currentRevision,
    editionNo: post.currentEdition,
    title: post.title,
    content: post.content,
    previewText: post.previewText ?? null,
    thumbnailUrl: post.thumbnailUrl ?? null,
    readPermission: post.readPermission ?? null,
    postVisibility: post.postVisibility,
    blockAudienceMap: post.blockAudienceMap ?? {},
    categoryId: post.category?.id ?? null,
    tagIds: (post.tags ?? []).map((tag) => tag.id).sort((a, b) => a - b),
    editSource: input.editSource ?? 'unknown',
    agents: input.agents ?? [],
    changeNote: input.changeNote?.trim() || null,
    restoredFromId: input.restoredFromId ?? null,
    createdBy: editorId ?? null,
  });
}
