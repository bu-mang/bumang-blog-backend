import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { Appearance1799000000000 } from 'src/migrations/1799000000000-Appearance';
import { AppearanceSeriesLayout1799100000000 } from 'src/migrations/1799100000000-AppearanceSeriesLayout';
import { AppearanceService } from './appearance.service';
import { AppearanceDto } from './dto/appearance.dto';
import { AppearanceEntity } from './entities/appearance.entity';

// 기존 PostgreSQL 통합 시험과 같은 일회용 소켓에서만 실행한다.
const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;

pgTest('외관 초기화, 단일 행 제약, 동시 변경과 되돌리기', async () => {
  const schema = 'appearance_' + randomUUID().replaceAll('-', '');
  const db = await new DataSource({
    type: 'postgres',
    host: socket,
    port: 57986,
    username: 'postgres',
    database: 'postgres',
    schema,
    extra: { options: `-c search_path=${schema}` },
    entities: [AppearanceEntity],
  }).initialize();
  const runner = db.createQueryRunner();
  const migration = new Appearance1799000000000();
  const series = new AppearanceSeriesLayout1799100000000();
  const repo = db.getRepository(AppearanceEntity);
  const service = new AppearanceService(repo);
  const legacy = {
    blog: {
      postCard: { badgeStyle: 'NOTCH', badgePosition: 'TOP_RIGHT' },
    },
  } as const;
  const defaults: AppearanceDto = {
    blog: { postCard: { ...legacy.blog.postCard, seriesLayout: 'inline' } },
  };
  const changed: AppearanceDto = {
    blog: {
      postCard: {
        badgeStyle: 'COMBINED',
        badgePosition: 'BOTTOM_LEFT',
        seriesLayout: 'accordion',
      },
    },
  };
  try {
    await runner.createSchema(schema);
    await migration.up(runner);
    await runner.query(`UPDATE appearance SET "badgeStyle" = 'COMBINED'`);
    await series.up(runner);
    expect((await service.get()).blog.postCard).toEqual({
      ...defaults.blog.postCard,
      badgeStyle: 'COMBINED',
    });
    expect(await service.update(legacy)).toEqual(defaults);
    expect(await repo.find()).toEqual([{ id: 1, ...defaults.blog.postCard }]);
    await expect(
      runner.query('INSERT INTO appearance (id) VALUES (2)'),
    ).rejects.toThrow('CHK_appearance_singleton');
    for (const [field, constraint] of [
      ['badgeStyle', 'CHK_appearance_style'],
      ['badgePosition', 'CHK_appearance_position'],
      ['seriesLayout', 'CHK_appearance_series_layout'],
    ]) {
      await expect(
        runner.query(`UPDATE appearance SET "${field}" = 'INVALID'`),
      ).rejects.toThrow(constraint);
    }
    expect(await service.get()).toEqual(defaults);
    const writes = [changed, defaults, changed];
    expect(
      await Promise.all(writes.map((input) => service.update(input))),
    ).toEqual(writes);
    expect(await repo.count()).toBe(1);
    expect(writes).toContainEqual(await service.get());
    // 구버전 요청과 경합해도 마지막 배지 변경이 펼침 방식을 되돌리지 않는다.
    await Promise.all([service.update(changed), service.update(legacy)]);
    expect((await service.get()).blog.postCard.seriesLayout).toBe('accordion');
    expect((await service.update(legacy)).blog.postCard).toEqual({
      ...legacy.blog.postCard,
      seriesLayout: 'accordion',
    });
    await runner.startTransaction();
    await expect(series.down(runner)).rejects.toThrow(
      '변경된 시리즈 펼침 설정',
    );
    await runner.rollbackTransaction();
    expect((await service.get()).blog.postCard.seriesLayout).toBe('accordion');
    await service.update({
      blog: { postCard: { ...changed.blog.postCard, seriesLayout: 'inline' } },
    });
    await runner.startTransaction();
    await series.down(runner);
    await runner.commitTransaction();
    expect(await runner.hasColumn(`${schema}.appearance`, 'seriesLayout')).toBe(
      false,
    );
    await runner.startTransaction();
    await expect(migration.down(runner)).rejects.toThrow('변경된 외관 설정');
    await runner.rollbackTransaction();
    expect(
      await runner.query(
        'SELECT "badgeStyle", "badgePosition" FROM appearance',
      ),
    ).toEqual([{ badgeStyle: 'COMBINED', badgePosition: 'BOTTOM_LEFT' }]);
    await runner.query(
      `UPDATE appearance SET "badgeStyle" = DEFAULT, "badgePosition" = DEFAULT`,
    );
    await runner.startTransaction();
    await migration.down(runner);
    await runner.commitTransaction();
    expect(await runner.hasTable(`${schema}.appearance`)).toBe(false);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.dropSchema(schema, true, true);
    await runner.release();
    await db.destroy();
  }
});
