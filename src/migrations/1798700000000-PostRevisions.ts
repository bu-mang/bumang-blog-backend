import { MigrationInterface, QueryRunner } from 'typeorm';

export class PostRevisions1798700000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    // 각 마이그레이션은 별도 트랜잭션으로 실행된다. ALTER부터 기준본 복사까지 글 변경을 막는다.
    await runner.query(`
      ALTER TABLE post_entity
        ADD COLUMN "currentRevision" integer NOT NULL DEFAULT 1,
        ADD COLUMN "currentEdition" integer NOT NULL DEFAULT 1,
        ADD COLUMN "editVersion" integer NOT NULL DEFAULT 1,
        ADD CONSTRAINT "CHK_post_revision_numbers" CHECK
          ("currentRevision" >= "currentEdition" AND "currentEdition" > 0 AND "editVersion" > 0);

      CREATE TABLE post_revision (
        id serial PRIMARY KEY,
        "postId" integer NOT NULL,
        "revisionNo" integer NOT NULL,
        "editionNo" integer NOT NULL,
        title varchar NOT NULL,
        content text NOT NULL,
        "previewText" text,
        "thumbnailUrl" varchar,
        "blockAudienceMap" jsonb NOT NULL,
        "readPermission" varchar,
        "postVisibility" jsonb NOT NULL,
        "categoryId" integer,
        "tagIds" integer[] NOT NULL DEFAULT '{}',
        "changeNote" varchar(500),
        "editSource" varchar NOT NULL DEFAULT 'unknown',
        agents text[] NOT NULL DEFAULT '{}',
        "restoredFromId" integer,
        "createdBy" integer,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "isPublic" boolean NOT NULL DEFAULT false,
        "isBaseline" boolean NOT NULL DEFAULT false,
        CONSTRAINT "FK_revision_post" FOREIGN KEY ("postId") REFERENCES post_entity(id) ON DELETE CASCADE,
        CONSTRAINT "FK_revision_restored_from" FOREIGN KEY ("restoredFromId") REFERENCES post_revision(id),
        CONSTRAINT "UQ_revision_post_no" UNIQUE ("postId","revisionNo"),
        CONSTRAINT "CHK_revision_numbers" CHECK ("revisionNo" >= "editionNo" AND "editionNo" > 0),
        CONSTRAINT "CHK_revision_source" CHECK ("editSource" IN ('unknown','manual','ai_assisted','ai_generated'))
      );
      CREATE UNIQUE INDEX "UQ_revision_public_edition" ON post_revision ("postId","editionNo") WHERE "isPublic";

      -- 마지막 편집 시각을 추정하지 않는다. 현재 시각은 기준본이 보관된 시각이다.
      INSERT INTO post_revision
        ("postId","revisionNo","editionNo",title,content,"previewText","thumbnailUrl",
         "blockAudienceMap","readPermission","postVisibility","categoryId","tagIds","isBaseline")
      SELECT p.id, 1, 1, p.title, p.content, p."previewText", p."thumbnailUrl",
        p."blockAudienceMap", p."readPermission"::text, p."postVisibility", p."categoryId",
        ARRAY(SELECT t."tagsEntityId" FROM post_entity_tags_tags_entity t
          WHERE t."postEntityId"=p.id ORDER BY t."tagsEntityId"), true
      FROM post_entity p WHERE p."deletedAt" IS NULL;

      -- 배포 중 구버전 서버가 수정 이력 없이 글을 저장하는 경우도 거부한다.
      -- ORM은 글을 먼저 쓰고 이력을 추가하므로 커밋 시점에 정합성을 검사한다.
      CREATE FUNCTION check_post_revision() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        needs_snapshot boolean := true;
        access_changed boolean := false;
      BEGIN
        IF NEW."deletedAt" IS NOT NULL THEN RETURN NULL; END IF;
        IF TG_OP = 'UPDATE' THEN
          needs_snapshot := (NEW.title, NEW.content, NEW."previewText", NEW."thumbnailUrl",
            NEW."blockAudienceMap", NEW."currentRevision", NEW."currentEdition")
            IS DISTINCT FROM
            (OLD.title, OLD.content, OLD."previewText", OLD."thumbnailUrl",
            OLD."blockAudienceMap", OLD."currentRevision", OLD."currentEdition");
          access_changed := (NEW."readPermission", NEW."postVisibility", NEW."blockAudienceMap")
            IS DISTINCT FROM (OLD."readPermission", OLD."postVisibility", OLD."blockAudienceMap");
          IF NOT needs_snapshot AND NOT access_changed AND NEW."editVersion" = OLD."editVersion"
            THEN RETURN NULL; END IF;
          IF NEW."editVersion" <> OLD."editVersion"+1 OR
             (needs_snapshot AND (NEW."currentRevision" <> OLD."currentRevision"+1 OR
              NEW."currentEdition" NOT IN (OLD."currentEdition",OLD."currentEdition"+1))) THEN
            RAISE EXCEPTION '편집 버전 또는 수정 이력 번호가 일치하지 않습니다.' USING ERRCODE = '23514';
          END IF;
          IF access_changed AND EXISTS (
            SELECT 1 FROM post_revision WHERE "postId"=NEW.id AND "isPublic"
          ) THEN
            RAISE EXCEPTION '권한 변경 전 공개한 판본을 철회하세요.' USING ERRCODE = '23514';
          END IF;
        END IF;
        IF needs_snapshot AND NOT EXISTS (
          SELECT 1 FROM post_revision r WHERE r."postId"=NEW.id
            AND r."revisionNo"=NEW."currentRevision" AND r."editionNo"=NEW."currentEdition"
            AND (r.title,r.content,r."previewText",r."thumbnailUrl",r."blockAudienceMap",
                 r."readPermission",r."postVisibility") IS NOT DISTINCT FROM
                (NEW.title,NEW.content,NEW."previewText",NEW."thumbnailUrl",NEW."blockAudienceMap",
                 NEW."readPermission"::varchar,NEW."postVisibility")
        ) THEN
          RAISE EXCEPTION '발행한 원고와 일치하는 수정 이력이 없습니다.' USING ERRCODE = '23514';
        END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER require_post_revision
        AFTER INSERT OR UPDATE OF title, content, "previewText", "thumbnailUrl", "blockAudienceMap",
          "readPermission", "postVisibility", "currentRevision", "currentEdition", "editVersion"
        ON post_entity DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION check_post_revision();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    // 새 이력이 생긴 후에는 덮어쓰는 구버전으로 자동 복귀하지 않는다.
    await runner.query(`
      LOCK TABLE post_entity, post_revision IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM post_revision WHERE NOT "isBaseline" OR "isPublic" OR "revisionNo" > 1) THEN
          RAISE EXCEPTION '발행 이력이 있습니다. 별도 보관 및 복구 절차를 확인하세요.';
        END IF;
      END $$;
      DROP TRIGGER IF EXISTS require_post_revision ON post_entity;
      DROP FUNCTION IF EXISTS check_post_revision();
      DROP TABLE post_revision;
      ALTER TABLE post_entity DROP COLUMN "currentRevision", DROP COLUMN "currentEdition", DROP COLUMN "editVersion";
    `);
  }
}
