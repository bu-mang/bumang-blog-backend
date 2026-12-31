import { MigrationInterface, QueryRunner } from 'typeorm';

export class PostVisibility1798600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    // 기존 제한 글의 제목·미리보기 마스킹을 유지한다. 신규 글의 등급별 기본값은 API에서 정한다.
    await queryRunner.query(`
      ALTER TABLE post_entity ADD COLUMN "postVisibility" jsonb NOT NULL
        DEFAULT '{"preset":"masked","listed":true,"thumbnail":true,"title":false,"preview":false,"tags":true,"category":true,"date":true,"views":true}'::jsonb;
      UPDATE post_entity SET "postVisibility" =
        '{"preset":"info","listed":true,"thumbnail":true,"title":true,"preview":true,"tags":true,"category":true,"date":true,"views":true}'::jsonb
        WHERE "readPermission" IS NULL;
      ALTER TABLE post_entity ALTER COLUMN "postVisibility" SET DEFAULT
        '{"preset":"hidden","listed":false,"thumbnail":false,"title":false,"preview":false,"tags":false,"category":false,"date":false,"views":false}'::jsonb;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE post_entity DROP COLUMN "postVisibility"',
    );
  }
}
