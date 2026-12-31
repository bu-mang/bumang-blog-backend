import { PostsService } from './posts.service';
import { randomUUID } from 'node:crypto';
import { ExtractSeries1797800100000 } from '../migrations/1797800100000-ExtractSeries';
import { DataSource } from 'typeorm';
import { validate } from 'class-validator';
import {
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { RolesEnum } from '../users/const/roles.const';
import { AddPostSeries1797800000000 } from '../migrations/1797800000000-AddPostSeries';
import { PostEntity } from './entities/post.entity';
import { checkOrder, saveWithSeries } from './post-series';
import { UpdatePostDto } from './dto/update-post.dto';
import { defaultPostAccess, POST_ACCESS_KEYS } from './util/postVisibility';
import { PostVisibility1798600000000 } from '../migrations/1798600000000-PostVisibility';

const host = RolesEnum.HOST;
describe('시리즈 순서', () => {
  it('생성 표식과 기존 글의 위치를 1부터 계산한다', () => {
    expect(checkOrder({ seriesOrder: [2, 0, 1] }, [1, 2], 0)).toBe(2);
    expect(checkOrder({ seriesOrder: [2, 1] }, [1, 2], 2)).toBe(1);
  });
  it('누락, 중복, 다른 시리즈 글과 동시 편집을 거부한다', () => {
    for (const seriesOrder of [[2], [1, 1, 2]])
      expect(() => checkOrder({ seriesOrder }, [1, 2], 1)).toThrow(
        BadRequestException,
      );
    for (const seriesOrder of [[1], [1, 3]])
      expect(() => checkOrder({ seriesOrder }, [1, 2], 1)).toThrow(
        ConflictException,
      );
    expect(() =>
      checkOrder({ seriesOrder: [2, 1], seriesBaseOrder: [1, 2] }, [2, 1], 2),
    ).toThrow(ConflictException);
  });
  it('slug 및 배열 검증과 HOST 권한 확인', async () => {
    expect(
      await validate(
        Object.assign(new UpdatePostDto(), {
          seriesSlug: 'a--b',
          seriesTitle: '  ',
          seriesOrder: [1, 1],
        }),
      ),
    ).toHaveLength(3);
    await expect(
      saveWithSeries(
        null,
        new PostEntity(),
        { seriesSlug: 'test', seriesOrder: [0] },
        RolesEnum.GUEST,
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});

// 운영 연결 설정을 읽지 않는다. 별도 initdb로 생성한 임시 유닉스 소켓에서만 실행한다.
const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;
pgTest(
  'PostgreSQL 마이그레이션, 삽입·교환·이동·해제·삭제, 원자적 경합',
  async () => {
    // 동시 편집은 여러 연결을 사용한다. 단일 트랜잭션 대신 테스트별로 스키마를 격리한다.
    const schema = 'post_order_' + randomUUID().replaceAll('-', '');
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
    const repo = db.getRepository(PostEntity);
    const runner = db.createQueryRunner();
    const post = (title: string) =>
      repo.create({
        title,
        content: 'sample',
        postAccess: defaultPostAccess(null),
      });
    const rows = async () =>
      (
        await repo.find({ relations: ['series'], order: { episode: 'ASC' } })
      ).map((p) => [p.title, p.series?.slug ?? null, p.episode]);
    const write = (p: PostEntity, seriesSlug: string, seriesOrder: number[]) =>
      saveWithSeries(repo, p, { seriesSlug, seriesOrder }, host);
    await runner.createSchema(schema);
    try {
      await db.synchronize();
      // 시리즈 도입 전 SQL만 시험하는 동안에는 새 컬럼을 직접 지정하지 않아도 되게 한다.
      const levelDefaults = (expr: string) =>
        runner.query(
          'ALTER TABLE post_entity ' +
            POST_ACCESS_KEYS.map(
              (key) => 'ALTER COLUMN "' + key + 'Level" ' + expr,
            ).join(', '),
        );
      await levelDefaults("SET DEFAULT 'public'");
      const migration = new AddPostSeries1797800000000();
      const extract = new ExtractSeries1797800100000();
      await extract.down(runner);
      await migration.down(runner);
      await migration.up(runner);
      await runner.query(
        `INSERT INTO post_entity (title,content,"seriesSlug",episode) VALUES ('legacy','x','old',1)`,
      );
      await extract.up(runner);
      expect(await rows()).toEqual([['legacy', 'old', 1]]);
      await extract.down(runner);
      expect(
        await runner.query('SELECT "seriesSlug", episode FROM post_entity'),
      ).toEqual([{ seriesSlug: 'old', episode: 1 }]);
      await extract.up(runner);
      // 기존 글은 새 등급별 기본값을 적용하지 않고, 전환 이전의 마스킹을 유지한다.
      const visibility = new PostVisibility1798600000000();
      await runner.query(
        'ALTER TABLE post_entity ADD COLUMN "readPermission" varchar',
      );
      await runner.query(`INSERT INTO post_entity (title, content, "readPermission") VALUES
        ('legacy','x','guest'), ('legacy','x','member'), ('legacy','x','host')`);
      await visibility.up(runner);
      const migrated = await runner.query(
        'SELECT "postVisibility" FROM post_entity ORDER BY id ASC',
      );
      const info = {
        preset: 'info',
        listed: true,
        thumbnail: true,
        title: true,
        preview: true,
        tags: true,
        category: true,
        date: true,
        views: true,
      };
      expect(migrated.map((p) => p.postVisibility)).toEqual([
        info,
        ...Array(3).fill({
          ...info,
          preset: 'masked',
          title: false,
          preview: false,
        }),
      ]);
      await visibility.down(runner);
      await runner.query(
        'ALTER TABLE post_entity DROP COLUMN "readPermission"',
      );
      await levelDefaults('DROP DEFAULT');
      await repo.delete({ title: 'legacy' });
      const a = post('A'),
        b = post('B');
      await write(a, 's', [0]);
      await write(b, 's', [0, a.id]);
      expect(await rows()).toEqual([
        ['B', 's', 1],
        ['A', 's', 2],
      ]);
      await saveWithSeries(
        repo,
        a,
        {
          seriesSlug: 's',
          seriesTitle: '  한글 제목  ',
          seriesOrder: [a.id, b.id],
        },
        host,
      );
      expect(
        (await repo.findOne({ where: { id: b.id }, relations: ['series'] }))
          .series.title,
      ).toBe('한글 제목');
      expect(await rows()).toEqual([
        ['A', 's', 1],
        ['B', 's', 2],
      ]);
      const service = new PostsService(
        repo,
        null,
        null,
        null,
        null,
        null,
        null,
      );
      expect((await service.findPosts(1, 1, {})).data).toEqual([
        expect.objectContaining({ seriesCount: 2 }),
      ]);
      const episodes = await service.findSeriesEpisodes(a.seriesId);
      expect(episodes.map((e) => [e.title, e.episode, e.seriesCount])).toEqual([
        ['A', 1, 2],
        ['B', 2, 2],
      ]);
      expect(episodes[0]).not.toHaveProperty('content');
      expect(await service.findSeriesEpisodes(-1)).toEqual([]);
      expect(await service.findSeries()).toEqual([
        {
          id: null,
          title: null,
          episode: null,
          seriesId: expect.any(Number),
          seriesTitle: 'old',
          seriesSlug: 'old',
        },
        {
          id: a.id,
          title: 'A',
          episode: 1,
          seriesId: a.seriesId,
          seriesTitle: '한글 제목',
          seriesSlug: 's',
        },
        {
          id: b.id,
          title: 'B',
          episode: 2,
          seriesId: a.seriesId,
          seriesTitle: '한글 제목',
          seriesSlug: 's',
        },
      ]);
      // 1화가 숨겨져도 2화가 첫 페이지에 나오며, 원본 회차 번호는 그대로다.
      await repo.update(a.id, {
        postAccess: defaultPostAccess(host),
      });
      expect(await service.findPosts(1, 1, {})).toMatchObject({
        totalCount: 1,
        totalPages: 1,
        data: [{ id: b.id, episode: 1, seriesCount: 1 }],
      });
      expect(await service.findSeriesEpisodes(a.seriesId)).toMatchObject([
        { id: b.id, episode: 1, seriesCount: 1 },
      ]);
      expect(await service.findSeriesEpisodes(a.seriesId, host)).toMatchObject([
        { id: a.id, episode: 1, seriesCount: 2 },
        { id: b.id, episode: 2, seriesCount: 2 },
      ]);
      await expect(service.addView(a.id)).rejects.toMatchObject({
        status: 404,
      });
      await expect(service.addLikes(a.id)).rejects.toMatchObject({
        status: 404,
      });
      expect(await service.addView(a.id, host)).toEqual({ id: a.id, view: 1 });
      await repo.update(a.id, {
        postAccess: {
          ...defaultPostAccess(RolesEnum.MEMBER),
          category: 'host',
          views: 'host',
        },
      });
      expect(await service.addView(a.id)).toEqual({ id: a.id, view: null });
      expect(await service.findPosts(1, 1, {})).toMatchObject({
        totalCount: 2,
      });
      expect(await service.findPosts(1, 1, { type: 'dev' })).toMatchObject({
        totalCount: 1,
        data: [{ id: b.id }],
      });
      await repo.update(a.id, {
        postAccess: defaultPostAccess(null),
      });
      await write(a, 't', [a.id]);
      expect(b.id).toBeDefined();
      await saveWithSeries(repo, a, { seriesSlug: null }, host);
      expect(await rows()).toEqual([
        ['B', 's', 1],
        ['A', null, null],
      ]);
      await write(a, 's', [a.id, b.id]);
      await saveWithSeries(repo, a, {}, host, true);
      expect(await rows()).toEqual([['B', 's', 1]]);
      expect(await service.findSeriesEpisodes(b.seriesId)).toEqual([
        expect.objectContaining({ id: b.id, seriesCount: 1 }),
      ]);
      const results = await Promise.allSettled(
        ['C', 'D'].map((title) => write(post(title), 's', [b.id, 0])),
      );
      expect(results.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(await repo.count()).toBe(2);
      await expect(repo.update(b.id, { episode: 2 })).rejects.toMatchObject({
        code: '23505',
      });
    } finally {
      await runner.dropSchema(schema, false, true);
      await runner.release();
      await db.destroy();
    }
  },
  20000,
);
