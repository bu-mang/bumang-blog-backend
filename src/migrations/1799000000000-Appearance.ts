import { MigrationInterface, QueryRunner } from 'typeorm';

export class Appearance1799000000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE appearance (
        id smallint CONSTRAINT "PK_appearance" PRIMARY KEY,
        "badgeStyle" varchar NOT NULL DEFAULT 'NOTCH',
        "badgePosition" varchar NOT NULL DEFAULT 'TOP_RIGHT',
        CONSTRAINT "CHK_appearance_singleton" CHECK (id = 1),
        CONSTRAINT "CHK_appearance_style" CHECK ("badgeStyle" IN ('COMBINED','NOTCH')),
        CONSTRAINT "CHK_appearance_position" CHECK ("badgePosition" IN (
          'TOP_LEFT','TOP_CENTER','TOP_RIGHT','BOTTOM_LEFT','BOTTOM_CENTER','BOTTOM_RIGHT'
        ))
      )
    `);
    await runner.query('INSERT INTO appearance (id) VALUES (1)');
  }

  async down(runner: QueryRunner) {
    await runner.query('LOCK TABLE appearance IN ACCESS EXCLUSIVE MODE');
    const changed = await runner.query(`
      SELECT 1 FROM appearance
      WHERE "badgeStyle" <> 'NOTCH' OR "badgePosition" <> 'TOP_RIGHT'
    `);
    if (changed.length)
      throw new Error(
        '변경된 외관 설정이 있어 appearance를 삭제할 수 없습니다.',
      );
    await runner.query('DROP TABLE appearance');
  }
}
