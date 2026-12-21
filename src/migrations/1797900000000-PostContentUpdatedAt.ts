import { MigrationInterface, QueryRunner } from 'typeorm';

export class PostContentUpdatedAt1797900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE post_entity ADD COLUMN "contentUpdatedAt" timestamp;
      CREATE FUNCTION stamp_post_content() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          NEW."contentUpdatedAt" := NEW."createdAt";
        ELSIF (OLD.title, OLD.content, OLD."previewText", OLD."thumbnailUrl")
          IS DISTINCT FROM
              (NEW.title, NEW.content, NEW."previewText", NEW."thumbnailUrl") THEN
          NEW."contentUpdatedAt" := statement_timestamp();
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER stamp_post_content
      BEFORE INSERT OR UPDATE OF title, content, "previewText", "thumbnailUrl"
      ON post_entity FOR EACH ROW EXECUTE FUNCTION stamp_post_content();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER stamp_post_content ON post_entity;
      DROP FUNCTION stamp_post_content();
      ALTER TABLE post_entity DROP COLUMN "contentUpdatedAt";
    `);
  }
}
