import { randomUUID } from 'node:crypto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { DataSource, EntityManager } from 'typeorm';
import { CategoryEntity } from 'src/categories/entities/category.entity';
import { GroupEntity } from 'src/categories/entities/group.entity';
import { AppLoggerService } from 'src/logger/app-logger.service';
import { PostRevisions1798700000000 } from 'src/migrations/1798700000000-PostRevisions';
import { TagsEntity } from 'src/tags/entities/tag.entity';
import { UserGroupEntity } from 'src/user-groups/entities/user-group.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { UserEntity } from 'src/users/entities/user.entity';
import { CreatePostDto } from './dto/create-post.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostEntity } from './entities/post.entity';
import { PostRevisionEntity } from './entities/post-revision.entity';
import { PostsService } from './posts.service';
import { extractInlineAudience, maskContent } from './util/maskContent';
import { PostAccessLevels1798800000000 } from 'src/migrations/1798800000000-PostAccessLevels';
import { PostVisibility1798600000000 } from 'src/migrations/1798600000000-PostVisibility';
import { canonicalAudience, loadRevisionAudiences } from './revision-audience';
import { POST_ACCESS_KEYS, defaultPostAccess } from './util/postVisibility';
import { assertEditVersion, preparePublication } from './post-publication';

describe('원고 발행 입력', () => {
  it('표 안의 인라인 마스크도 복원용 그룹 검사와 독자 열람에 적용한다', () => {
    const content = JSON.stringify([
      {
        id: 'table',
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            {
              cells: [
                {
                  type: 'tableCell',
                  content: [
                    {
                      type: 'text',
                      text: 'PRIVATE',
                      styles: { masked: '3,9' },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);
    expect(extractInlineAudience(content)).toEqual({ table: [3, 9] });
    expect(maskContent(content, new Set()).maskedJson).not.toContain('PRIVATE');
    expect(maskContent(content, new Set([9])).maskedJson).toContain('PRIVATE');
  });
  it('블록별 그룹은 순서·중복을 제거하고 빈 목록은 공개로 처리한다', () => {
    expect(canonicalAudience({ a: [9, 3, 3], b: [] })).toEqual({ a: [3, 9] });
    expect(() => canonicalAudience({ a: [2147483648] })).toThrow();
    expect(() => canonicalAudience({ '': [1] })).toThrow();
  });
  it('없는 블록·중복 ID·식별할 수 없는 제한 문장은 저장하지 않는다', async () => {
    const masked = {
      type: 'paragraph',
      content: [{ type: 'text', text: '구간', styles: { masked: '2' } }],
    };
    for (const blocks of [
      [masked],
      [
        { id: 'x', ...masked },
        { id: 'x', ...masked },
      ],
      [{ type: 'paragraph', id: 'z' }],
    ]) {
      const post = Object.assign(new PostEntity(), {
        postAccess: defaultPostAccess(null),
        content: JSON.stringify(blocks),
        blockAudienceMap: { x: [2] },
      });
      await expect(
        preparePublication(null, null, post, {}, RolesEnum.HOST),
      ).rejects.toMatchObject({ status: 400 });
    }
  });
  it('비활성 그룹으로 새 블록이나 문장을 제한할 수 없다', async () => {
    const find = jest.fn().mockResolvedValue([{ id: 2, isActive: false }]);
    const manager = {
      getRepository: () => ({ find }),
    } as unknown as EntityManager;
    const masked = { type: 'text', text: '보호', styles: { masked: '2' } };
    for (const isInline of [true, false]) {
      const post = Object.assign(new PostEntity(), {
        postAccess: defaultPostAccess(null),
        content: JSON.stringify([
          { type: 'paragraph', id: 'x', content: isInline ? [masked] : [] },
        ]),
        blockAudienceMap: isInline ? {} : { x: [2] },
      });
      await expect(
        preparePublication(manager, null, post, {}, RolesEnum.HOST),
      ).rejects.toThrow('비활성 그룹');
    }
  });
  it('수정 버전 누락 및 불일치는 409', () => {
    for (const version of [undefined, null, 1]) {
      expect(() => assertEditVersion(version, 2)).toThrow(
        expect.objectContaining({ status: 409 }),
      );
    }
  });
  it('출처·에이전트와 권한 매핑에 정해진 형식만 허용한다', async () => {
    const input = plainToInstance(UpdatePostDto, {
      editVersion: 2,
      editSource: 'ai_assisted',
      agents: [' editor '],
      changeNote: ' 수정 ',
      newEdition: true,
      thumbnailUrl: null,
      restoredFromId: 1,
      restoreReviewed: true,
      blockAudienceMap: { a: [1] },
    });
    expect(await validate(input)).toEqual([]);
    expect(input).toMatchObject({ agents: ['editor'], changeNote: '수정' });
    for (const invalid of [
      { agents: ['a', ' a '] },
      { agents: [' '] },
      { agents: ['x'.repeat(51)] },
      { changeNote: 'a'.repeat(501) },
      { editSource: 'generated' },
      { blockAudienceMap: null },
      { blockAudienceMap: { a: [-1] } },
      { blockAudienceMap: { a: '1' } },
      { restoredFromId: 0 },
      { restoreReviewed: 'true' },
    ])
      expect(
        (await validate(plainToInstance(UpdatePostDto, invalid))).length,
      ).toBeGreaterThan(0);
  });
});

const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;

pgTest(
  '기준본 이관부터 동시 편집, 공개 철회와 복원 실패까지 전체 저장 경로를 검증한다',
  async () => {
    const schema = 'revision_' + randomUUID().replaceAll('-', '');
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
    const repo = db.getRepository(PostEntity);
    const history = db.getRepository(PostRevisionEntity);
    const groups = db.getRepository(GroupEntity);
    const categories = db.getRepository(CategoryEntity);
    const users = db.getRepository(UserEntity);
    const tags = db.getRepository(TagsEntity);
    const audiences = db.getRepository(UserGroupEntity);
    const service = new PostsService(
      repo,
      groups,
      users,
      tags,
      categories,
      { logPost: jest.fn() } as unknown as AppLoggerService,
      { getViewerGroupIds: async () => new Set() } as never,
    );
    const migration = new PostRevisions1798700000000();
    await runner.createSchema(schema);
    try {
      await db.synchronize();
      const role = RolesEnum.HOST;
      const author = await users.save({
        nickname: 'writer',
        email: 'writer@example.invalid',
        role,
        password: 'test',
      });
      const actor = { userId: author.id, role, email: author.email };
      const group = await groups.save({ label: 'Dev', slug: 'dev', order: 1 });
      const category = await categories.save({
        label: 'Test',
        slug: 'test',
        order: 1,
        group,
      });
      const tag = await tags.save({ title: 'Test', slug: 'test', group });
      const content = JSON.stringify([
        {
          type: 'paragraph',
          id: 'x',
          content: [{ type: 'text', text: '단락' }],
        },
      ]);
      const base: CreatePostDto = {
        title: '제목',
        content,
        previewText: '단락',
        categoryId: category.id,
        tagIds: [tag.id],
        postAccess: defaultPostAccess(null),
        editSource: 'manual',
      };

      // 기존 행을 먼저 만들고 신규 컬럼이 없는 이전 스키마에서 이관한다.
      const legacy = await repo.save(
        repo.create({
          postAccess: defaultPostAccess(null),
          title: '기존',
          content,
          category,
          author,
          tags: [tag],
        }),
      );
      const removed = await repo.save(
        repo.create({
          postAccess: defaultPostAccess(null),
          title: '휴지통',
          content,
          deletedAt: new Date(),
        }),
      );
      await runner.startTransaction();
      // 초기 스키마는 이 테스트 전용이다. 최신 권한은 자동 하향 이관하지 않는다.
      await runner.query('DROP TABLE post_revision_block_audience');
      await migration.down(runner);
      await runner.query(`
        ALTER TABLE post_entity ${POST_ACCESS_KEYS.map((key) => 'DROP COLUMN "' + key + 'Level"').join(', ')};
        ALTER TABLE user_group_entity DROP COLUMN "isActive";
        DROP TYPE access_level;
        CREATE TYPE post_entity_readpermission_enum AS ENUM ('host','member','guest');
        ALTER TABLE post_entity ADD COLUMN "readPermission" post_entity_readpermission_enum,
          ADD COLUMN "blockAudienceMap" jsonb NOT NULL DEFAULT '{}';
      `);
      await new PostVisibility1798600000000().up(runner);
      await migration.up(runner);
      await runner.commitTransaction();
      expect(await history.countBy({ postId: removed.id })).toBe(0);
      await runner.startTransaction();
      await new PostAccessLevels1798800000000().up(runner);
      await runner.commitTransaction();
      expect(await history.countBy({ postId: removed.id })).toBe(1);
      expect(await history.findBy({ postId: legacy.id })).toMatchObject([
        {
          postId: legacy.id,
          revisionNo: 1,
          editionNo: 1,
          editSource: 'unknown',
          title: legacy.title,
          content,
          isBaseline: true,
          tagIds: [tag.id],
          categoryId: category.id,
          createdBy: null,
          isPublic: false,
        },
      ]);

      // 마이그레이션과 새 API 배포 사이에 들어오는 과거 클라이언트의 쓰기를 막는다.
      await expect(
        runner.query(
          "INSERT INTO post_entity (title,content) VALUES ('old','[]')",
        ),
      ).rejects.toMatchObject({ code: '23502' });
      await expect(
        repo.update(legacy.id, { title: '구버전 편집' }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        repo.update(legacy.id, { postAccess: defaultPostAccess(role) }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        repo.update(legacy.id, {
          content: '[]',
          currentRevision: 2,
          editVersion: 2,
        }),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await repo.findOneBy({ id: legacy.id })).toMatchObject({
        title: '기존',
        currentRevision: 1,
        editVersion: 1,
      });

      // 동일 멱등 키의 동시 생성은 한 글과 한 이력으로 끝난다.
      const create = { ...base, clientRequestId: randomUUID() };
      const [first, duplicate] = await Promise.all([
        service.createPost(create, actor),
        service.createPost(create, actor),
      ]);
      expect(duplicate.id).toBe(first.id);
      const id = first.id;
      const versions = async () => {
        const rows = await history.find({
          where: { postId: id },
          order: { revisionNo: 'ASC' },
        });
        await loadRevisionAudiences(db.manager, rows);
        return rows;
      };
      const read = () => repo.findOneByOrFail({ id });
      const patch = (input: UpdatePostDto) =>
        service.updatePost(id, input, actor);
      expect(await versions()).toMatchObject([
        {
          postId: id,
          revisionNo: 1,
          editionNo: 1,
          editSource: 'manual',
          content,
          isBaseline: false,
          tagIds: [tag.id],
          categoryId: category.id,
          createdBy: author.id,
        },
      ]);
      const original = (await versions())[0];
      expect(await service.findPostDetail(id, null)).not.toHaveProperty(
        'editVersion',
      );
      expect(await service.findPostDetail(id, actor)).toMatchObject({
        editVersion: 1,
        currentRevision: 1,
        currentEdition: 1,
      });

      await expect(patch({ title: '구버전' })).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        patch({ editVersion: 1, newEdition: true, changeNote: ' ' }),
      ).rejects.toMatchObject({ status: 400 });
      await service.addView(id);
      await service.addLikes(id);
      expect(await read()).toMatchObject({
        currentRevision: 1,
        editVersion: 1,
      });

      // 두 탭에서 동시에 저장해도 한 번호만 추가한다.
      const race = await Promise.allSettled(
        ['교정 A', '교정 B'].map((title) =>
          patch({
            editVersion: 1,
            title,
            editSource: 'ai_assisted',
            agents: ['reviewer'],
          }),
        ),
      );
      expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(race.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { status: 409 },
      });
      expect(await read()).toMatchObject({
        view: 1,
        likes: 1,
        currentRevision: 2,
        currentEdition: 1,
        editVersion: 2,
      });
      expect((await versions())[1]).toMatchObject({
        title: (await read()).title,
        agents: ['reviewer'],
      });

      // 개정과 단순 설정 변경을 구분한다.
      await patch({
        editVersion: 2,
        newEdition: true,
        changeNote: '사례 추가',
        thumbnailUrl: '/image.png',
      });
      await history.update(original.id, { isPublic: true });
      // 새 편집기가 기존 전체 공개와 같은 권한을 보내도 판본을 내리지 않는다.
      const all = defaultPostAccess(null);
      await patch({ editVersion: 3, tagIds: [], postAccess: all });
      expect((await read()).postAccess).toEqual(original.postAccess);
      expect(await read()).toMatchObject({
        editVersion: 4,
        currentRevision: 3,
        currentEdition: 2,
      });
      expect((await versions())[0].isPublic).toBe(true);
      await patch({ editVersion: 4, postAccess: defaultPostAccess(role) });
      expect((await versions())[0].isPublic).toBe(false);
      await expect(
        patch({ editVersion: 4, title: '오래된 탭' }),
      ).rejects.toMatchObject({ status: 409 });

      // 복원에 실패하거나 저장이 거절되면 본문과 이력 번호가 변하지 않는다.
      const restore = {
        editVersion: 5,
        restoredFromId: original.id,
        restoreReviewed: true,
        title: original.title,
        content,
        blockAudienceMap: {},
        thumbnailUrl: null,
      };
      await expect(
        patch({ ...restore, restoreReviewed: false }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        patch({ ...restore, postAccess: defaultPostAccess(null) }),
      ).rejects.toMatchObject({ status: 400 });
      const other = await history.findOneByOrFail({ postId: legacy.id });
      await expect(
        patch({ ...restore, restoredFromId: other.id }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        service.updatePost(id, restore, { ...actor, userId: 999 }),
      ).rejects.toMatchObject({ status: 403 });
      await runner.query(
        "ALTER TABLE post_revision ADD CONSTRAINT fail_write CHECK (title <> '실패')",
      );
      await expect(patch({ ...restore, title: '실패' })).rejects.toMatchObject({
        code: '23514',
      });
      expect(await read()).toMatchObject({
        currentRevision: 3,
        editVersion: 5,
        thumbnailUrl: '/image.png',
      });
      await patch(restore);
      expect(await read()).toMatchObject({
        postAccess: defaultPostAccess(role),
        currentRevision: 4,
        currentEdition: 2,
        editVersion: 6,
        thumbnailUrl: null,
      });
      expect((await versions())[3]).toMatchObject({
        restoredFromId: original.id,
        tagIds: [],
        title: base.title,
      });

      // 블록과 인라인 마스킹은 복원과 함께 보존한다.
      const audience = await audiences.save({ name: '그룹', slug: 'group' });
      await history.update(original.id, { isPublic: true });
      const masked = JSON.stringify([
        {
          type: 'paragraph',
          id: 'x',
          content: [
            {
              type: 'text',
              text: '제한',
              styles: { masked: String(audience.id) },
            },
          ],
        },
      ]);
      const blockAudienceMap = { x: [audience.id] };
      // 마지막 연결 삽입만 거부해도 앞서 저장한 글·판본·공개 철회가 함께 롤백된다.
      await runner.query(
        'ALTER TABLE post_revision_block_audience ADD CONSTRAINT fail_link CHECK (false)',
      );
      await expect(
        patch({ editVersion: 6, content: masked, blockAudienceMap }),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await read()).toMatchObject({
        editVersion: 6,
        currentRevision: 4,
        content,
      });
      expect(await versions()).toHaveLength(4);
      expect((await versions())[0].isPublic).toBe(true);
      await runner.query(
        'ALTER TABLE post_revision_block_audience DROP CONSTRAINT fail_link',
      );
      await patch({ editVersion: 6, content: masked, blockAudienceMap });
      expect((await versions())[0].isPublic).toBe(false);
      const restricted = (await versions())[4];
      const retry = {
        editVersion: 7,
        restoredFromId: restricted.id,
        restoreReviewed: true,
        content: masked,
        blockAudienceMap,
      };
      await expect(patch({ ...retry, content })).rejects.toMatchObject({
        status: 400,
      });
      // 같은 그룹 표식이 다른 문장에 남아 있어도 보호하던 문구가 노출되면 안 된다.
      const partial = JSON.parse(masked);
      partial[0].content[0].text = '다른 문장';
      partial[0].content.push({ type: 'text', text: '제한' });
      await expect(
        patch({ ...retry, content: JSON.stringify(partial) }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        patch({ ...retry, blockAudienceMap: {} }),
      ).rejects.toMatchObject({ status: 400 });
      // 다른 블록 ID가 부여되면 보호 대상 매핑이 남아 있어도 복원할 수 없다.
      await patch({ editVersion: 7, content });
      const blockOnly = (await versions())[5];
      const protectedRestore = {
        ...retry,
        restoredFromId: blockOnly.id,
        content,
        editVersion: 8,
      };
      await expect(
        patch({ ...protectedRestore, content: content.replace('"x"', '"y"') }),
      ).rejects.toMatchObject({ status: 400 });
      await patch(protectedRestore);
      expect((await versions())[6]).toMatchObject({
        blockAudienceMap,
        restoredFromId: blockOnly.id,
      });
      await expect(audiences.delete(audience.id)).rejects.toMatchObject({
        code: expect.stringMatching(/^(23001|23503)$/),
        constraint: 'FK_revision_block_group',
      });
      await audiences.update(audience.id, { isActive: false });
      await expect(
        patch({ editVersion: 9, content: masked }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        patch({
          editVersion: 9,
          content: content.replace('"x"', '"y"'),
          blockAudienceMap: { y: [audience.id] },
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(await versions()).toHaveLength(7);
      // 기존에 걸어 둔 제한은 그룹 비활성화 후에도 원래 원고에서 복원 가능하다.
      await patch({ ...retry, editVersion: 9 });
      await patch({ editVersion: 10, title: '권한 유지' });
      expect((await versions())[8]).toMatchObject({
        blockAudienceMap,
        content: masked,
      });
      await patch({ editVersion: 11, blockAudienceMap: {} });
      expect((await versions())[9].blockAudienceMap).toEqual({});
      expect((await versions())[8].blockAudienceMap).toEqual(blockAudienceMap);

      // 원고·이력은 같은 권한으로 발행한다. 메타데이터 권한만 좁혀도 이전 판을 내린다.
      const fresh = await service.createPost(
        { ...base, postAccess: all },
        actor,
      );
      const firstEdition = await history.findOneByOrFail({ postId: fresh.id });
      expect(firstEdition.postAccess).toEqual(all);
      await service.updatePost(
        fresh.id,
        {
          editVersion: 1,
          newEdition: true,
          changeNote: '새 판',
        },
        actor,
      );
      await history.update(firstEdition.id, { isPublic: true });
      await service.updatePost(
        fresh.id,
        {
          editVersion: 2,
          postAccess: { ...all, title: role },
        },
        actor,
      );
      expect(
        await history.findOneByOrFail({ id: firstEdition.id }),
      ).toMatchObject({
        isPublic: false,
        postAccess: all,
      });
      expect(await service.findPostDetail(fresh.id, null)).toMatchObject({
        title: '잠긴 글',
        content,
      });
      expect(await service.findPostDetail(fresh.id, actor)).toMatchObject({
        editVersion: 3,
        currentRevision: 2,
        postAccess: { ...all, title: role },
      });

      // 시리즈 생성, 실패 시 롤백, 삭제 시 판본 공개 해제
      const seriesInput = { ...base, seriesSlug: 'series', seriesOrder: [0] };
      const series = await service.createPost(seriesInput, actor);
      await expect(
        service.createPost({ ...seriesInput, seriesTitle: '새 제목' }, actor),
      ).rejects.toMatchObject({ status: 409 });
      expect(await history.countBy({ postId: series.id })).toBe(1);
      await history.update({ postId: series.id }, { isPublic: true });
      await service.deletePost(series.id, actor);
      expect(await history.findOneBy({ postId: series.id })).toMatchObject({
        isPublic: false,
      });
      expect(await repo.findOneBy({ id: series.id })).toBeNull();

      await runner.startTransaction();
      await expect(migration.down(runner)).rejects.toThrow('발행 이력');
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
