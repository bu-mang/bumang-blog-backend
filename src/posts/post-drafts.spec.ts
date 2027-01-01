import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CategoryEntity } from 'src/categories/entities/category.entity';
import { GroupEntity } from 'src/categories/entities/group.entity';
import { TagsEntity } from 'src/tags/entities/tag.entity';
import { UserEntity } from 'src/users/entities/user.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { PostDrafts1798900000000 } from 'src/migrations/1798900000000-PostDrafts';
import { CreatePostDto } from './dto/create-post.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostEntity } from './entities/post.entity';
import { PostDraftCheckpointEntity } from './entities/post-draft-checkpoint.entity';
import { PostRevisionEntity } from './entities/post-revision.entity';
import {
  checkDocument,
  draftSchema,
  publicationInput,
} from './post-draft.schema';
import {
  CreateCheckpointDto,
  PublishDraftDto,
  SaveDraftDto,
} from './post-drafts.controller';
import { PostDraftsService } from './post-drafts.service';
import { PostsService } from './posts.service';
import { defaultPostAccess } from './util/postVisibility';

const content = JSON.stringify([
  { id: 'a', type: 'paragraph', content: [{ type: 'text', text: '본문' }] },
]);

describe('서버 원고 규약', () => {
  const { defaults, fields } = draftSchema(1, RolesEnum.GUEST);
  const complete = { ...defaults, title: '제목', content, categoryId: 1 };

  it('자동 저장은 로컬 3초, 서버 5분이고 체크포인트 요청은 버전과 ID만 필수다', async () => {
    expect(draftSchema(1, RolesEnum.GUEST).autosave).toEqual({
      localDebounceMs: 3000,
      serverIntervalMs: 300000,
    });
    const pipe = new ValidationPipe({ transform: true, whitelist: true });
    const checkpoint = (input: object) =>
      pipe.transform(input, { type: 'body', metatype: CreateCheckpointDto });
    const input = { version: 1, checkpointId: randomUUID() };
    expect(await checkpoint({ ...input, document: complete })).toEqual(input);
    expect(
      await checkpoint({ ...input, label: '가'.repeat(100) }),
    ).toHaveProperty('label');
    for (const change of [
      { version: 0 },
      { checkpointId: '잘못된 ID' },
      { label: '가'.repeat(101) },
      { label: null },
    ])
      await expect(checkpoint({ ...input, ...change })).rejects.toMatchObject({
        status: 400,
      });
  });

  it('guest만 본문을 제한하고 member와 host는 전체 공개로 시작한다', () => {
    expect(defaults.draftStatus).toBeNull();
    expect(defaults.postAccess).toEqual(defaultPostAccess(RolesEnum.GUEST));
    for (const role of [RolesEnum.MEMBER, RolesEnum.HOST]) {
      expect(draftSchema(2, role).defaults.postAccess).toEqual(
        defaultPostAccess(null),
      );
    }
  });

  it('빈 원고와 미완성 시리즈를 저장하되 발행 검사는 별도로 한다', () => {
    expect(fields).toEqual(expect.arrayContaining(Object.keys(defaults)));
    expect(fields).not.toContain('restoreReviewed');
    expect(fields).not.toContain('asCopy');
    checkDocument({ ...defaults, seriesTitle: '' });
    expect(() => publicationInput(defaults)).toThrow();
    for (const change of [
      { content: '[]' },
      { content: '[{"type":"paragraph","content":[]}]' },
      { title: '  ' },
      { categoryId: null },
      { seriesTitle: '' },
      { agents: [' 중복', '중복 '] },
    ])
      expect(() => publicationInput({ ...complete, ...change })).toThrow();
    const dto = publicationInput({
      ...complete,
      customPreview: true,
      agentNames: '원본',
    });
    expect(dto).toBeInstanceOf(CreatePostDto);
    expect(dto).not.toHaveProperty('groupId');
    expect(dto).not.toHaveProperty('customPreview');
    expect(dto).not.toHaveProperty('agentNames');
    const update = publicationInput(
      { ...complete, postId: 7, editVersion: 2 },
      true,
    );
    expect(update).toBeInstanceOf(UpdatePostDto);
    expect(update).toMatchObject({ editVersion: 2, restoreReviewed: true });
  });

  it('필수 키 누락, 잘못된 권한, 구형 필드와 원고 안의 발행 승인을 거부한다', () => {
    for (const key of Object.keys(defaults)) {
      const input = { ...defaults };
      delete input[key];
      expect(() => checkDocument(input)).toThrow();
    }
    for (const change of [
      { draftStatus: 'INVALID' },
      { postAccess: {} },
      { blockAudienceMap: { x: [-1] } },
      { content: 'not-json' },
      { content: '[{"type":"paragraph","id":"constructor"}]' },
      { editVersion: 1 },
      { postId: 1 },
      { restoreReviewed: true },
      { asCopy: true },
      { readPermission: 'guest' },
      { clientRequestId: randomUUID() },
    ])
      expect(() => checkDocument({ ...defaults, ...change })).toThrow();
  });

  it('기존 전역 파이프가 원고를 보존하고 발행 요청에서 본문을 무시한다', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });
    const save = (input: object) =>
      pipe.transform(input, { type: 'body', metatype: SaveDraftDto });
    const input = {
      version: 0,
      schemaVersion: 1,
      authorId: 1,
      document: { ...complete, blockAudienceMap: { a: [3] } },
    };
    expect(await save(input)).toEqual(input);
    expect(await save({ ...input, asCopy: true })).toMatchObject({
      asCopy: true,
    });
    await expect(save({ ...input, asCopy: 'true' })).rejects.toMatchObject({
      status: 400,
    });
    expect(await save({ ...input, draftStatus: 'PUBLISHED' })).toEqual(input);
    for (const type of [CreatePostDto, UpdatePostDto]) {
      for (const draftStatus of [null, 'DRAFT', 'READY', 'PUBLISHED']) {
        expect(
          await pipe.transform(
            { ...complete, draftStatus },
            { type: 'body', metatype: type },
          ),
        ).toMatchObject({ draftStatus });
      }
      await expect(
        pipe.transform(
          { ...complete, draftStatus: 'UNKNOWN' },
          { type: 'body', metatype: type },
        ),
      ).rejects.toMatchObject({ status: 400 });
    }
    for (const change of [{ authorId: undefined }, { version: -1 }])
      await expect(save({ ...input, ...change })).rejects.toMatchObject({
        status: 400,
      });
    expect(
      await pipe.transform(
        { version: 1, document: complete },
        { type: 'body', metatype: PublishDraftDto },
      ),
    ).toEqual({ version: 1 });
  });
});

// 다른 PostgreSQL 시험과 같은 일회용 소켓에서만 실행한다.
const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;

pgTest(
  '원고 소유권, 동시 편집, 발행 원자성과 재시도를 검증한다',
  async () => {
    const schema = 'draft_' + randomUUID().replaceAll('-', '');
    const db = await new DataSource({
      type: 'postgres',
      host: socket,
      port: 57986,
      username: 'postgres',
      database: 'postgres',
      entities: [__dirname + '/../*/entities/*.entity.ts'],
      schema,
      extra: { options: `-c search_path=${schema}` },
    }).initialize();
    const runner = db.createQueryRunner();
    const posts = db.getRepository(PostEntity);
    const revisions = db.getRepository(PostRevisionEntity);
    const users = db.getRepository(UserEntity);
    const groups = db.getRepository(GroupEntity);
    const categories = db.getRepository(CategoryEntity);
    const postService = new PostsService(
      posts,
      groups,
      users,
      db.getRepository(TagsEntity),
      categories,
      { logPost: jest.fn() } as never,
      { getViewerGroupIds: async () => new Set() } as never,
    );
    const service = new PostDraftsService(db, postService);
    await runner.createSchema(schema);
    try {
      await db.synchronize();
      const legacy = await posts.save({
        title: '기존 글',
        content,
        postAccess: defaultPostAccess(null),
        deletedAt: new Date(),
      });
      const migration = new PostDrafts1798900000000();
      await runner.startTransaction();
      await migration.down(runner);
      await migration.up(runner);
      await runner.commitTransaction();
      expect(
        await posts.findOne({ where: { id: legacy.id }, withDeleted: true }),
      ).toMatchObject({
        draftStatus: null,
        editVersion: 1,
        postAccess: defaultPostAccess(null),
      });
      const account = async (nickname: string) => {
        const row = await users.save({
          nickname,
          email: nickname + '@example.invalid',
          password: 'test',
          role: RolesEnum.HOST,
        });
        return { userId: row.id, role: row.role, email: row.email };
      };
      const actor = await account('writer');
      const other = await account('other');
      const group = await groups.save({ label: 'Dev', slug: 'dev', order: 1 });
      const category = await categories.save({
        label: 'Code',
        slug: 'code',
        order: 1,
        group,
      });
      const id = randomUUID();
      const save: SaveDraftDto = {
        authorId: actor.userId,
        version: 0,
        schemaVersion: 1,
        document: draftSchema(actor.userId, actor.role).defaults,
      };
      const create = () => service.save(actor, id, save);
      const [created, retried] = await Promise.all([create(), create()]);
      expect(created).toEqual(retried);
      expect(await service.list(actor)).toEqual([created]);
      await expect(
        service.save(actor, id, {
          ...save,
          document: { ...save.document, title: '다른 제목' },
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.save(other, id, { ...save, authorId: other.userId }),
      ).rejects.toMatchObject({ status: 409 });
      const [row] = await service.list(actor);
      expect(row).toMatchObject({
        id,
        version: 1,
        draftStatus: null,
        publishedPostId: null,
        postId: null,
      });
      expect(row).not.toHaveProperty('document');
      expect(await service.save(actor, id, { ...save, version: 1 })).toEqual(
        row,
      );
      await expect(
        service.publish(actor, id, { version: 1 }),
      ).rejects.toMatchObject({ status: 400 });
      expect(await posts.count()).toBe(0);
      expect(await service.list(other)).toEqual([]);
      await expect(service.get(other, id)).rejects.toMatchObject({
        status: 404,
      });
      // 발행 대상이 없는 새 글들은 서로 다른 원고로 보존한다.
      const another = await service.save(actor, randomUUID(), save);
      expect(await service.list(actor)).toHaveLength(2);
      const discarded = await service.createCheckpoint(actor, another.id, {
        version: 1,
        checkpointId: randomUUID(),
      });
      expect(discarded.label).toBeNull();
      await expect(
        service.checkpoint(actor, id, discarded.id),
      ).rejects.toMatchObject({ status: 404 });
      await service.remove(actor, another.id, another.version);
      expect(await db.getRepository(PostDraftCheckpointEntity).count()).toBe(0);
      await expect(
        service.save(other, randomUUID(), save),
      ).rejects.toMatchObject({ status: 403 });
      await expect(service.remove(other, id, 1)).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        service.publish(other, id, { version: 1 }),
      ).rejects.toMatchObject({ status: 404 });

      const document = {
        ...save.document,
        categoryId: category.id,
        title: '초고',
        draftStatus: 'DRAFT' as const,
        content,
      };
      const ready = {
        ...save,
        document: { ...document, draftStatus: 'READY' as const },
        version: 1,
      };
      const savedReady = await service.save(actor, id, ready);
      expect(savedReady).toMatchObject({
        draftStatus: 'READY',
        version: 2,
      });
      expect(await service.save(actor, id, ready)).toEqual(savedReady);
      await expect(
        service.save(actor, id, { ...ready, document }),
      ).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        service.save(actor, id, { ...ready, version: 0 }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(service.remove(actor, id, 1)).rejects.toMatchObject({
        status: 409,
      });
      // 체크포인트는 직접 저장한 시점만 남기며 본문·원고 버전·수정 시각을 바꾸지 않는다.
      expect(await service.checkpoints(actor, id)).toEqual([]);
      const mark = {
        version: 2,
        checkpointId: randomUUID(),
        label: ' 첫 퇴고 ',
      };
      const point = () => service.createCheckpoint(actor, id, mark);
      const [checkpoint, retriedCheckpoint] = await Promise.all([
        point(),
        point(),
      ]);
      expect(checkpoint).toEqual(retriedCheckpoint);
      expect(checkpoint).toMatchObject({
        id: mark.checkpointId,
        label: '첫 퇴고',
        title: '초고',
        version: 2,
        schemaVersion: 1,
      });
      expect(checkpoint).not.toHaveProperty('document');
      expect(await service.checkpoints(actor, id)).toEqual([checkpoint]);
      expect(await service.list(actor)).toEqual([savedReady]);
      await expect(
        service.createCheckpoint(actor, id, { ...mark, label: '덮어쓰기' }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.createCheckpoint(other, id, mark),
      ).rejects.toMatchObject({ status: 404 });
      await expect(service.checkpoints(other, id)).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        service.checkpoint(other, id, mark.checkpointId),
      ).rejects.toMatchObject({ status: 404 });
      // 다른 탭에서 배지만 바꿔도 이전 버전으로 발행할 수 없다.
      expect(
        await service.save(actor, id, {
          ...ready,
          version: 2,
          document: { ...document, draftStatus: 'PUBLISHED' },
        }),
      ).toMatchObject({
        version: 3,
        draftStatus: 'PUBLISHED',
        publishedPostId: null,
      });
      expect(await posts.count()).toBe(0);
      expect(await service.list(actor)).toMatchObject([
        { id, draftStatus: 'PUBLISHED', publishedPostId: null },
      ]);
      await expect(
        service.publish(actor, id, { version: 2 }),
      ).rejects.toMatchObject({ status: 409 });
      document.title = '교정';
      expect(
        await service.save(actor, id, {
          ...ready,
          version: 3,
          document: {
            ...ready.document,
            title: document.title,
            draftStatus: 'PUBLISHED',
          },
        }),
      ).toMatchObject({ version: 4, draftStatus: 'PUBLISHED' });
      expect(
        await service.save(actor, id, { ...ready, version: 4, document }),
      ).toMatchObject({ draftStatus: 'DRAFT', version: 5 });
      expect(await revisions.count()).toBe(0);
      expect(await service.checkpoint(actor, id, checkpoint.id)).toEqual({
        ...checkpoint,
        document: ready.document,
      });
      await expect(
        service.createCheckpoint(actor, id, {
          ...mark,
          checkpointId: randomUUID(),
        }),
      ).rejects.toMatchObject({ status: 409 });
      const latest = await service.createCheckpoint(actor, id, {
        version: 5,
        checkpointId: randomUUID(),
      });
      expect(await service.checkpoints(actor, id)).toEqual([
        latest,
        checkpoint,
      ]);

      // 최종 상태 기록이 실패하면 글과 판본까지 롤백한다.
      await db.query(
        `ALTER TABLE post_draft ADD CONSTRAINT simulated_failure CHECK ("publishedPostId" IS NULL)`,
      );
      const publish = () => service.publish(actor, id, { version: 5 });
      await expect(publish()).rejects.toThrow('simulated_failure');
      expect(await posts.count()).toBe(0);
      expect(await revisions.count()).toBe(0);
      expect(await service.get(actor, id)).toMatchObject({
        document,
        version: 5,
      });
      await db.query(
        'ALTER TABLE post_draft DROP CONSTRAINT simulated_failure',
      );
      const [first, retry] = await Promise.all([publish(), publish()]);
      expect(retry).toEqual(first);
      expect(await point()).toEqual(checkpoint);
      expect(await service.checkpoint(actor, id, checkpoint.id)).toEqual({
        ...checkpoint,
        document: ready.document,
      });
      expect(await service.checkpoints(actor, id)).toEqual([
        latest,
        checkpoint,
      ]);
      await expect(
        service.createCheckpoint(actor, id, {
          version: 6,
          checkpointId: randomUUID(),
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(await service.list(actor)).toEqual([]);
      expect(await service.get(actor, id)).toMatchObject({
        draftStatus: 'DRAFT',
        postId: null,
        publishedPostId: first.postId,
      });
      expect(await posts.count()).toBe(1);
      expect(await revisions.count()).toBe(1);
      const publicItem = {
        id: first.postId,
        draftStatus: 'DRAFT',
        bodyLevel: 'public',
      };
      expect((await postService.findPosts(1, 10, {})).data).toMatchObject([
        publicItem,
      ]);
      expect(
        await postService.findPostDetail(first.postId, null),
      ).toMatchObject(publicItem);
      await expect(
        service.save(actor, id, { ...save, version: 6 }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(service.remove(actor, id, 6)).rejects.toMatchObject({
        status: 409,
      });

      const updateId = randomUUID();
      const edit = {
        ...save,
        document: {
          ...document,
          postId: first.postId,
          editVersion: 1,
          title: '개정',
          newEdition: true,
          changeNote: '추가',
        },
      };
      await expect(
        service.save(other, updateId, { ...edit, authorId: other.userId }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        service.current(actor, first.postId, 0),
      ).rejects.toMatchObject({ status: 400 });
      expect(await service.current(actor, first.postId, 1)).toEqual({
        draft: null,
      });
      // 다른 탭은 서로 다른 UUID로 첫 저장에 진입한다. 한 건만 기록한다.
      const concurrent = await Promise.allSettled(
        [randomUUID(), randomUUID()].map((draftId) =>
          service.save(actor, draftId, edit),
        ),
      );
      expect(concurrent.filter((r) => r.status === 'fulfilled')).toHaveLength(
        1,
      );
      expect(concurrent).toContainEqual(
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({ status: 409 }),
        }),
      );
      const drafts = await service.list(actor);
      expect(drafts).toHaveLength(1);
      const staleId = drafts[0].id;
      expect(await service.save(actor, staleId, edit)).toEqual(drafts[0]);
      expect(await service.current(actor, first.postId, 1)).toEqual({
        draft: await service.get(actor, staleId),
      });
      expect(await service.current(other, first.postId, 1)).toEqual({
        draft: null,
      });
      expect(await service.current(actor, first.postId, 2)).toEqual({
        draft: null,
      });
      await expect(service.save(actor, updateId, edit)).rejects.toMatchObject({
        status: 409,
      });
      await service.save(actor, updateId, { ...edit, asCopy: true });
      expect(await service.list(actor)).toHaveLength(2);
      expect(await service.current(actor, first.postId, 1)).toMatchObject({
        draft: { id: updateId, version: 1, document: edit.document },
      });
      expect(await posts.findOneBy({ id: first.postId })).toMatchObject({
        title: '교정',
        editVersion: 1,
      });
      expect(await service.publish(actor, updateId, { version: 1 })).toEqual(
        first,
      );
      await expect(
        service.publish(actor, staleId, { version: 1 }),
      ).rejects.toMatchObject({ status: 409 });
      expect(await service.current(actor, first.postId, 1)).toMatchObject({
        draft: { id: staleId },
      });
      const next = await service.save(actor, randomUUID(), {
        ...edit,
        document: { ...edit.document, editVersion: 2 },
      });
      expect(await service.current(actor, first.postId, 2)).toMatchObject({
        draft: { id: next.id },
      });
      await service.remove(actor, next.id, next.version);
      expect(await revisions.count()).toBe(2);
      expect(await posts.findOneBy({ id: first.postId })).toMatchObject({
        title: '개정',
        draftStatus: 'DRAFT',
        currentEdition: 2,
        editVersion: 2,
      });
      await service.remove(actor, staleId, 1);
      expect(await service.current(actor, first.postId, 1)).toEqual({
        draft: null,
      });

      // 배지만 바꾸면 편집 버전만 증가한다. 구버전 요청의 생략과 명시적 해제는 구분한다.
      expect(
        await postService.updatePost(
          first.postId,
          { editVersion: 2, draftStatus: 'READY' },
          actor,
        ),
      ).toMatchObject({
        draftStatus: 'READY',
        editVersion: 3,
        currentRevision: 2,
        currentEdition: 2,
      });
      expect(
        await postService.updatePost(first.postId, { editVersion: 3 }, actor),
      ).toMatchObject({ draftStatus: 'READY', editVersion: 4 });
      expect(
        await postService.updatePost(
          first.postId,
          { editVersion: 4, draftStatus: null },
          actor,
        ),
      ).toMatchObject({ draftStatus: null, editVersion: 5 });
      expect(await revisions.count()).toBe(2);
      const hidden = await postService.updatePost(
        first.postId,
        {
          editVersion: 5,
          draftStatus: 'PUBLISHED',
          postAccess: defaultPostAccess(RolesEnum.HOST),
        },
        actor,
      );
      expect(hidden.draftStatus).toBe('PUBLISHED');
      expect((await postService.findPosts(1, 10, {})).data).toEqual([]);
      await expect(
        postService.findPostDetail(first.postId, null),
      ).rejects.toMatchObject({ status: 404 });

      const blocked = randomUUID();
      const restricted = {
        ...document,
        postAccess: defaultPostAccess(RolesEnum.HOST),
        blockAudienceMap: { a: [999] },
      };
      await service.save(actor, blocked, { ...save, document: restricted });
      await expect(
        service.publish(actor, blocked, { version: 1 }),
      ).rejects.toThrow('삭제된 그룹');
      await users.update(actor.userId, { role: RolesEnum.GUEST });
      await expect(
        service.publish(actor, blocked, { version: 1 }),
      ).rejects.toMatchObject({ status: 403 });
      expect(await posts.count()).toBe(1);
      expect(await service.get(actor, blocked)).toMatchObject({
        document: restricted,
      });
      await runner.startTransaction();
      await expect(migration.down(runner)).rejects.toThrow('원고');
      await runner.rollbackTransaction();
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.dropSchema(schema, false, true);
      await runner.release();
      await db.destroy();
    }
  },
  20000,
);
