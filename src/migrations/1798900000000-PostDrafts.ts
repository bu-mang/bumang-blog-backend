import { MigrationInterface, QueryRunner } from 'typeorm';

export class PostDrafts1798900000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    // 기존 글은 배지 없이 유지한다. 판본과 열람 권한은 건드리지 않는다.
    await runner.query(`
      ALTER TABLE post_entity ADD COLUMN "draftStatus" varchar
        CONSTRAINT "CHK_post_draft_status" CHECK ("draftStatus" IN ('DRAFT','READY','PUBLISHED'))
    `);
    await runner.query(`
      CREATE TABLE post_draft (
        id uuid CONSTRAINT "PK_post_draft" PRIMARY KEY,
        "authorId" integer NOT NULL CONSTRAINT "FK_draft_author"
          REFERENCES user_entity(id) ON DELETE CASCADE,
        "schemaVersion" integer NOT NULL,
        document jsonb NOT NULL,
        version integer NOT NULL,
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        "publishedPostId" integer CONSTRAINT "FK_draft_published_post"
          REFERENCES post_entity(id) ON DELETE CASCADE,
        CONSTRAINT "CHK_draft_version" CHECK (version > 0 AND "schemaVersion" > 0),
        CONSTRAINT "CHK_draft_document" CHECK (jsonb_typeof(document) = 'object')
      )
    `);
    await runner.query(`
      CREATE INDEX "IDX_draft_author_updated" ON post_draft ("authorId", "updatedAt", id)
        WHERE "publishedPostId" IS NULL
    `);
    await runner.query(`
      CREATE TABLE post_draft_checkpoint (
        "draftId" uuid NOT NULL CONSTRAINT "FK_checkpoint_draft"
          REFERENCES post_draft(id) ON DELETE CASCADE,
        id uuid NOT NULL,
        label varchar(100),
        version integer NOT NULL,
        "schemaVersion" integer NOT NULL,
        document jsonb NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_draft_checkpoint" PRIMARY KEY ("draftId", id),
        CONSTRAINT "CHK_checkpoint_version" CHECK (version > 0 AND "schemaVersion" > 0),
        CONSTRAINT "CHK_checkpoint_document" CHECK (jsonb_typeof(document) = 'object')
      )
    `);
    await runner.query(`
      CREATE INDEX "IDX_checkpoint_draft_created"
        ON post_draft_checkpoint ("draftId", "createdAt", id)
    `);
  }

  async down(runner: QueryRunner) {
    // 구버전 서버는 이 표를 사용하지 않는다. 원고가 있으면 표를 유지한다.
    await runner.query(
      'LOCK TABLE post_entity, post_draft IN ACCESS EXCLUSIVE MODE',
    );
    if ((await runner.query('SELECT 1 FROM post_draft LIMIT 1')).length)
      throw new Error('저장된 원고가 있어 post_draft를 삭제할 수 없습니다.');
    if (
      (
        await runner.query(
          'SELECT 1 FROM post_entity WHERE "draftStatus" IS NOT NULL LIMIT 1',
        )
      ).length
    )
      throw new Error(
        '표시 중인 배지가 있어 draftStatus를 삭제할 수 없습니다.',
      );
    await runner.query('DROP TABLE post_draft_checkpoint');
    await runner.query('DROP TABLE post_draft');
    await runner.query('ALTER TABLE post_entity DROP COLUMN "draftStatus"');
  }
}
