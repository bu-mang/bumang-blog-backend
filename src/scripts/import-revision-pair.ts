import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DataSource, EntityManager } from 'typeorm';
import { PostEntity } from '../posts/entities/post.entity';
import { PostRevisionEntity } from '../posts/entities/post-revision.entity';
import {
  loadCurrentAudience,
  loadRevisionAudiences,
} from '../posts/revision-audience';
import {
  resolvePostAccess,
  type LegacyVisibility,
} from '../posts/util/postAccessInput';
import { samePostAccess } from '../posts/util/postVisibility';
import { openManuscript } from '../posts/revisions.service';

// 교체 직전에 작성자 권한으로 보관한 공개 원고와 교체 직후 응답만 받는다.
// DB의 글은 건드리지 않고 아직 사용되지 않은 이력의 번호만 보정한다.
type Copy = Pick<
  PostEntity,
  | 'id'
  | 'title'
  | 'content'
  | 'previewText'
  | 'thumbnailUrl'
  | 'postAccess'
  | 'blockAudienceMap'
> & {
  category: { id: number };
  tags: { id: number }[];
  createdAt: string;
  contentUpdatedAt: string | null;
  maskedBlockIds: string[];
};

export function loadPair(directory: string, postId: number) {
  const checksums = readFileSync(join(directory, 'SHA256SUMS'), 'utf8').split(
    /\r?\n/,
  );
  const copies = ['v1.json', 'v2.json'].map((file) => {
    const bytes = readFileSync(join(directory, file));
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!checksums.includes(hash + '  ' + file))
      throw Error('사본 체크섬 불일치');
    const backup: Copy & {
      readPermission?: string | null;
      postVisibility?: LegacyVisibility;
    } = JSON.parse(bytes.toString('utf8'));
    // 이전 응답의 본문 권한과 목록 노출 설정이 모두 있어야 공개 여부를 확인할 수 있다.
    const { postAccess, readPermission, postVisibility } = backup;
    if (
      readPermission != null ||
      (postAccess === undefined &&
        (readPermission !== null ||
          !postVisibility ||
          ![true, 'public'].includes(postVisibility.listed))) ||
      (postAccess !== undefined && postVisibility !== undefined)
    )
      throw Error('사본 접근 설정 불일치');
    const item: Copy = {
      ...backup,
      postAccess: resolvePostAccess(
        postAccess === undefined
          ? { readPermission: null, postVisibility }
          : { postAccess },
      ),
    };
    if (
      item.id !== postId ||
      !item.title ||
      !openManuscript(item) ||
      item.maskedBlockIds?.length !== 0 ||
      !Number.isInteger(item.category?.id) ||
      !Array.isArray(item.tags) ||
      item.tags.some((t) => !Number.isInteger(t.id))
    )
      throw Error('글 번호, 원고 또는 접근 설정 불일치');
    return item;
  });
  const [before, after] = copies;
  if (
    before.createdAt !== after.createdAt ||
    before.content === after.content ||
    !after.contentUpdatedAt
  )
    throw Error('교체 전후 시점 확인 필요');
  return { before, after };
}

function fields(copy: Copy) {
  return {
    title: copy.title,
    content: copy.content,
    previewText: copy.previewText,
    thumbnailUrl: copy.thumbnailUrl,
    postAccess: copy.postAccess,
    categoryId: copy.category.id,
    tagIds: copy.tags.map((t) => t.id).sort((a, b) => a - b),
  };
}

function matches(row: PostRevisionEntity, copy: Copy) {
  return (
    row &&
    openManuscript(row) &&
    Object.entries(fields(copy)).every(([k, v]) =>
      k === 'postAccess'
        ? samePostAccess(row.postAccess, copy.postAccess)
        : isDeepStrictEqual(row[k], v),
    )
  );
}

export async function importPair(
  tx: EntityManager,
  pair: ReturnType<typeof loadPair>,
  savedAt: Date,
) {
  const { before, after } = pair;
  if (
    before.id !== after.id ||
    !openManuscript(before) ||
    !openManuscript(after)
  )
    throw Error('공개 원고만 이관할 수 있습니다.');
  const id = after.id;
  const changedAt = new Date(after.contentUpdatedAt);
  if (!(savedAt >= new Date(before.createdAt) && savedAt < changedAt))
    throw Error('보관 시각 확인 필요');
  const post = await tx.findOne(PostEntity, {
    where: { id },
    lock: { mode: 'pessimistic_write' },
  });
  if (post) post.blockAudienceMap = await loadCurrentAudience(tx, post);
  if (
    !post ||
    !openManuscript(post) ||
    post.contentUpdatedAt?.getTime() !== changedAt.getTime() ||
    post.createdAt.getTime() !== new Date(after.createdAt).getTime() ||
    !['title', 'content', 'previewText', 'thumbnailUrl'].every((k) =>
      isDeepStrictEqual(post[k], after[k]),
    )
  )
    throw Error('현재 글이 교체 직후 사본과 다릅니다.');
  const rows = await tx.find(PostRevisionEntity, {
    where: { postId: id },
    order: { revisionNo: 'ASC' },
  });
  await loadRevisionAudiences(tx, rows);
  if (
    rows.length === 2 &&
    post.currentRevision === 2 &&
    post.currentEdition === 2 &&
    rows[0].editionNo === 1 &&
    rows[1].editionNo === 2 &&
    matches(rows[0], before) &&
    matches(rows[1], after)
  )
    return 'already-imported';
  if (
    rows.length !== 1 ||
    !rows[0].isBaseline ||
    rows[0].isPublic ||
    !matches(rows[0], after) ||
    post.currentRevision !== 1 ||
    post.currentEdition !== 1 ||
    post.editVersion !== 1
  )
    throw Error('편집된 이력 또는 기준본 불일치');
  await tx.update(PostRevisionEntity, rows[0].id, {
    revisionNo: 2,
    editionNo: 2,
    isBaseline: false,
    editSource: 'ai_assisted',
    agents: ['hemingway', 'perkins'],
    createdAt: changedAt,
    changeNote: '통합분석 요청과 응답 처리 과정을 중심으로 전면 개정',
  });
  await tx.insert(PostRevisionEntity, {
    postId: id,
    ...fields(before),
    revisionNo: 1,
    editionNo: 1,
    isBaseline: true,
    createdAt: savedAt,
  });
  // TypeORM의 자동 updatedAt 변경을 피한다. 조회수, 발행일, 본문 수정일도 유지한다.
  await tx.query(
    'UPDATE post_entity SET "currentEdition"=2,"currentRevision"=2,"editVersion"=2 WHERE id=$1',
    [id],
  );
  const [first, second] = await tx.find(PostRevisionEntity, {
    where: { postId: id },
    order: { revisionNo: 'ASC' },
  });
  await loadRevisionAudiences(tx, [first, second].filter(Boolean));
  if (
    !matches(first, before) ||
    !matches(second, after) ||
    first.isPublic ||
    second.isPublic
  )
    throw Error('이관 후 원본 대조 실패');
  return 'imported';
}

async function main() {
  const [directory, database, mode] = process.argv.slice(2);
  if (!directory || !database || !['--check', '--apply'].includes(mode))
    throw Error('사용법: <보관 폴더> <대상 DB 이름> --check 또는 --apply');
  const pair = loadPair(directory, 70);
  // 운영 비밀번호·실제 원고를 소스나 로그에 담지 않는다.
  const { AppDataSource: db } = await import('../data-source');
  if (
    db.options.type !== 'postgres' ||
    db.options.database !== database ||
    !db.options.host
  )
    throw Error('DB 대상 확인 필요');
  await runImport(db, pair, mode === '--apply');
}

async function runImport(
  db: DataSource,
  pair: ReturnType<typeof loadPair>,
  apply: boolean,
) {
  await db.initialize();
  const runner = db.createQueryRunner();
  try {
    await runner.startTransaction('SERIALIZABLE');
    const result = await importPair(
      runner.manager,
      pair,
      new Date('2026-12-31T15:16:36.492Z'),
    );
    await runner.query('SET CONSTRAINTS ALL IMMEDIATE');
    if (apply) await runner.commitTransaction();
    else await runner.rollbackTransaction();
    console.log({ postId: 70, result, committed: apply });
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await db.destroy();
  }
}

if (require.main === module)
  void main().catch((err) => {
    console.error(
      err instanceof Error &&
        err.constructor === Error &&
        /^[가-힣]/.test(err.message)
        ? err.message
        : '이관 중단. DB 연결과 이관 조건을 확인하세요.',
    );
    process.exitCode = 1;
  });
