import { MigrationInterface, QueryRunner } from 'typeorm';

export class AppearanceSeriesLayout1799100000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE appearance
        ADD COLUMN "seriesLayout" varchar NOT NULL DEFAULT 'inline',
        ADD CONSTRAINT "CHK_appearance_series_layout"
          CHECK ("seriesLayout" IN ('inline', 'accordion'))
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query('LOCK TABLE appearance IN ACCESS EXCLUSIVE MODE');
    const changed = await runner.query(`
      SELECT 1 FROM appearance WHERE "seriesLayout" <> 'inline'
    `);
    if (changed.length)
      throw new Error(
        '변경된 시리즈 펼침 설정이 있어 seriesLayout을 삭제할 수 없습니다.',
      );
    await runner.query('ALTER TABLE appearance DROP COLUMN "seriesLayout"');
  }
}
