import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExtractSeries1797800100000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE series_entity (
        id serial PRIMARY KEY,
        slug varchar(80) NOT NULL CONSTRAINT "UQ_series_slug" UNIQUE,
        title varchar(120) NOT NULL,
        CONSTRAINT "CHK_series_slug" CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
        CONSTRAINT "CHK_series_title" CHECK (title ~ '[^[:space:]]')
      );
      ALTER TABLE post_entity ADD COLUMN "seriesId" integer;
      INSERT INTO series_entity (slug, title)
        SELECT DISTINCT "seriesSlug", "seriesSlug" FROM post_entity WHERE "seriesSlug" IS NOT NULL;
      UPDATE post_entity p SET "seriesId" = s.id FROM series_entity s WHERE p."seriesSlug" = s.slug;
      ALTER TABLE post_entity DROP COLUMN "seriesSlug";
      ALTER TABLE post_entity
        ADD CONSTRAINT "FK_post_series" FOREIGN KEY ("seriesId") REFERENCES series_entity(id) ON DELETE RESTRICT,
        ADD CONSTRAINT "CHK_post_series_pair" CHECK (
          ("seriesId" IS NULL AND "episode" IS NULL) OR
          ("seriesId" IS NOT NULL AND "episode" IS NOT NULL AND "episode" > 0)
        ),
        ADD CONSTRAINT "UQ_post_series_episode" UNIQUE ("seriesId", "episode") DEFERRABLE INITIALLY DEFERRED;
    `);
  }

  // 이전 모델에서는 표시 제목과 소속 글이 없는 시리즈를 표현할 수 없다.
  async down(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE post_entity ADD COLUMN "seriesSlug" varchar(80);
      UPDATE post_entity p SET "seriesSlug" = s.slug FROM series_entity s WHERE p."seriesId" = s.id;
      ALTER TABLE post_entity DROP COLUMN "seriesId";
      ALTER TABLE post_entity
        ADD CONSTRAINT "CHK_post_series_pair" CHECK (
          ("seriesSlug" IS NULL AND "episode" IS NULL) OR
          ("seriesSlug" IS NOT NULL AND "seriesSlug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND "episode" IS NOT NULL AND "episode" > 0)
        ),
        ADD CONSTRAINT "UQ_post_series_episode" UNIQUE ("seriesSlug", "episode") DEFERRABLE INITIALLY DEFERRED;
      DROP TABLE series_entity;
    `);
  }
}
