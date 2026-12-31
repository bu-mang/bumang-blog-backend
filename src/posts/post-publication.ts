import { BadRequestException, ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { EntityManager, In } from 'typeorm';
import { UserGroupEntity } from 'src/user-groups/entities/user-group.entity';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostRevisionEntity } from './entities/post-revision.entity';
import { PostEntity } from './entities/post.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { extractInlineAudience } from './util/maskContent';
import { canReadFullPost, samePostAccess } from './util/postVisibility';
import {
  type BlockAudience as Audience,
  canonicalAudience,
  insertRevisionAudience,
  loadRevisionAudiences,
} from './revision-audience';

// 한 블록에 같은 그룹으로 가린 문장이 여러 개면 그룹 ID 집합만으로는
// 특정 문장의 마스크가 풀린 경우를 발견할 수 없다.
function inspectManuscript(content: string, requireBlocks = false) {
  const runs = new Map<string, { count: number; groups: number[] }>();
  const inline = new Map<string, Set<number>>();
  const blockIds = new Set<string>();
  function visit(node: unknown, blockId = '') {
    if (Array.isArray(node)) {
      node.forEach((child) => visit(child, blockId));
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const mask = (obj.styles as { masked?: unknown })?.masked;
    if (obj.type === 'text' && mask) {
      if (!blockId || typeof mask !== 'string' || !/^\d+(,\s*\d+)*$/.test(mask))
        throw new BadRequestException('인라인 열람 범위를 확인하세요.');
      const groups = [...new Set(mask.split(',').map(Number))].sort(
        (a, b) => a - b,
      );
      if (!inline.has(blockId)) inline.set(blockId, new Set());
      for (const id of groups) inline.get(blockId).add(id);
      const key = JSON.stringify([blockId, groups, obj.text]);
      runs.set(key, { count: (runs.get(key)?.count ?? 0) + 1, groups });
    }
    for (const k of ['content', 'rows', 'cells']) visit(obj[k], blockId);
  }
  function walkBlocks(blocks: unknown[]) {
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      const { id, content, children } = block as Record<string, unknown>;
      const blockId = typeof id === 'string' ? id : '';
      if (blockId) {
        if (blockIds.has(blockId))
          throw new BadRequestException('중복된 블록 ID를 확인하세요.');
        blockIds.add(blockId);
      }
      visit(content, blockId);
      if (Array.isArray(children)) walkBlocks(children);
    }
  }
  let blocks: unknown;
  try {
    blocks = JSON.parse(content);
  } catch {
    // 마스크가 없는 예전 일반 텍스트 글도 편집할 수 있다.
  }
  if (Array.isArray(blocks) && blocks.length) walkBlocks(blocks);
  else if (requireBlocks || content.includes('"masked"'))
    throw new BadRequestException('원고의 블록 형식을 확인하세요.');
  return {
    blockIds,
    inline: Object.fromEntries(
      [...inline].map(([key, set]) => [key, [...set].sort((a, b) => a - b)]),
    ),
    runs,
  };
}
type Manuscript = ReturnType<typeof inspectManuscript>;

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
      !Array.isArray(restored) ||
      !restored.length ||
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
  { inline, blockIds, runs }: Manuscript,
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
  if (!source || !canReadFullPost(source, role))
    throw new BadRequestException('이 글에 속한 원고만 복원할 수 있습니다.');

  await loadRevisionAudiences(manager, [source]);
  const original = inspectManuscript(source.content, true);
  for (const [key, { count }] of original.runs) {
    if ((runs.get(key)?.count ?? 0) < count)
      throw new BadRequestException(
        '가린 문장은 원래 권한으로 복원한 뒤 수정하세요.',
      );
  }
  checkRestoredGroups(source.blockAudienceMap, post.blockAudienceMap, blockIds);
  checkRestoredGroups(original.inline, inline, blockIds);
  return source;
}

// 비활성 그룹이 있던 원고는 그대로 보관·복원한다. 새 블록이나 문장에는 부여할 수 없다.
function checkInactiveGroups(
  previous: Pick<PostEntity, 'content' | 'blockAudienceMap'> | null,
  post: PostEntity,
  inactive: Set<number>,
  { inline, runs }: Manuscript,
) {
  if (!inactive.size) return;
  for (const [blockId, ids] of Object.entries(post.blockAudienceMap)) {
    const allowed = previous?.blockAudienceMap?.[blockId];
    if (
      ids.some(
        (id) =>
          inactive.has(id) && !(Array.isArray(allowed) && allowed.includes(id)),
      )
    )
      throw new BadRequestException(
        '비활성 그룹은 새 블록에 지정할 수 없습니다.',
      );
  }
  if (!audienceGroups(inline).some((id) => inactive.has(id))) return;
  const before = previous ? inspectManuscript(previous.content).runs : null;
  for (const [key, { count, groups }] of runs) {
    if (
      groups.some((id) => inactive.has(id)) &&
      (before?.get(key)?.count ?? 0) < count
    )
      throw new BadRequestException(
        '비활성 그룹은 새 문장에 지정할 수 없습니다.',
      );
  }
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
    current && !samePostAccess(current.postAccess, post.postAccess);
  // 부분 수정 시 빠진 매핑은 글 잠금 뒤 읽어 온 현재 이력에서 이어받는다.
  post.blockAudienceMap = canonicalAudience(
    input.blockAudienceMap ??
      post.blockAudienceMap ??
      current?.blockAudienceMap ??
      {},
  );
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
  let inlineChanged = false;

  if (input.restoredFromId && accessChanged) {
    throw new BadRequestException('복원 시 현재 글의 공개 설정을 유지하세요.');
  }
  if (snapshot) {
    const manuscript = inspectManuscript(post.content, !!input.restoredFromId);
    const { inline, blockIds } = manuscript;
    if (current && current.content !== post.content)
      inlineChanged = !isDeepStrictEqual(
        extractInlineAudience(current.content),
        inline,
      );
    if (Object.keys(post.blockAudienceMap).some((id) => !blockIds.has(id)))
      throw new BadRequestException(
        '원고에 없는 블록의 열람 그룹을 확인하세요.',
      );
    const previous = input.restoredFromId
      ? await validateRestore(manager, post, input, manuscript, role)
      : current;
    const ids = audienceGroups(post.blockAudienceMap, inline);
    if (ids.some((id) => !Number.isInteger(id) || id < 1 || id > 2147483647))
      throw new BadRequestException('블록의 그룹 ID가 유효하지 않습니다.');
    if (ids.length) {
      // 같은 트랜잭션에서 그룹 삭제와의 경합도 막는다.
      const found = await manager.getRepository(UserGroupEntity).find({
        select: { id: true, isActive: true },
        where: { id: In(ids) },
        lock: { mode: 'pessimistic_read' },
      });
      if (found.length !== ids.length)
        throw new BadRequestException(
          '삭제된 그룹이 있습니다. 원고의 공개 대상을 확인하세요.',
        );
      const inactive = new Set(
        found.filter((g) => !g.isActive).map((g) => g.id),
      );
      checkInactiveGroups(previous, post, inactive, manuscript);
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
  const result = await manager.getRepository(PostRevisionEntity).insert({
    postId: post.id,
    revisionNo: post.currentRevision,
    editionNo: post.currentEdition,
    title: post.title,
    content: post.content,
    previewText: post.previewText ?? null,
    thumbnailUrl: post.thumbnailUrl ?? null,
    postAccess: post.postAccess,
    categoryId: post.category?.id ?? null,
    tagIds: (post.tags ?? []).map((tag) => tag.id).sort((a, b) => a - b),
    editSource: input.editSource ?? 'unknown',
    agents: input.agents ?? [],
    changeNote: input.changeNote?.trim() || null,
    restoredFromId: input.restoredFromId ?? null,
    createdBy: editorId ?? null,
  });
  const id = result.identifiers[0]?.id;
  if (!id) throw new Error('저장한 원고의 이력 번호를 확인할 수 없습니다.');
  await insertRevisionAudience(manager, id, post.blockAudienceMap ?? {});
}
