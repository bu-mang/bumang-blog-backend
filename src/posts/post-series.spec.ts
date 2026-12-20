import { PostsService } from './posts.service';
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
    const db = await new DataSource({
      type: 'postgres',
      host: socket,
      port: 57986,
      username: 'postgres',
      database: 'postgres',
      entities: [__dirname + '/../*/entities/*.entity.ts'],
      synchronize: true,
    }).initialize();
    const repo = db.getRepository(PostEntity);
    const runner = db.createQueryRunner();
    const post = (title: string) => repo.create({ title, content: 'sample' });
    const rows = async () =>
      (
        await repo.find({ relations: ['series'], order: { episode: 'ASC' } })
      ).map((p) => [p.title, p.series?.slug ?? null, p.episode]);
    const write = (p: PostEntity, seriesSlug: string, seriesOrder: number[]) =>
      saveWithSeries(repo, p, { seriesSlug, seriesOrder }, host);
    try {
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
      await runner.release();
      await db.destroy();
    }
  },
  20000,
);
