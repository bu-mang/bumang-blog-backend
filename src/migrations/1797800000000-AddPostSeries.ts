import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPostSeries1797800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE "post_entity"
        ADD COLUMN "seriesSlug" varchar(80),
        ADD COLUMN "episode" integer,
        ADD CONSTRAINT "CHK_post_series_pair" CHECK (
          ("seriesSlug" IS NULL AND "episode" IS NULL) OR
          ("seriesSlug" IS NOT NULL AND "seriesSlug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND "episode" IS NOT NULL AND "episode" > 0)
        ),
        ADD CONSTRAINT "UQ_post_series_episode" UNIQUE ("seriesSlug", "episode") DEFERRABLE INITIALLY DEFERRED
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(
      'ALTER TABLE "post_entity" DROP COLUMN "episode", DROP COLUMN "seriesSlug"',
    );
  }
}
