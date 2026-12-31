import { MigrationInterface, QueryRunner } from 'typeorm';

// 이전 형식의 해석 규칙을 이관 시점에 고정한다. 앱의 권한 유틸 변경과 무관해야 한다.
const metadata = [
  'listed',
  'title',
  'preview',
  'thumbnail',
  'tags',
  'category',
  'date',
  'views',
] as const;
const keys = ['body', ...metadata] as const;
const roles = ['guest', 'member', 'host'];
const levels = ['public', ...roles];
const columns = keys.map((key) => `"${key}Level"`);
const columnList = (alias: string) =>
  columns.map((name) => `${alias}.${name}`).join(', ');
type Legacy = {
  id: number;
  readPermission: string | null;
  postVisibility: Record<string, unknown>;
};

function convert(table: string, row: Legacy) {
  const invalid = () => {
    throw Error(
      `${table} id=${row.id} 열람 설정을 확인하세요. 이관을 중단합니다.`,
    );
  };
  const policy = row.postVisibility;
  const body = row.readPermission ?? 'public';
  if (
    (row.readPermission !== null && !roles.includes(row.readPermission)) ||
    !policy ||
    typeof policy !== 'object' ||
    Array.isArray(policy) ||
    Object.keys(policy).length !== metadata.length + 1
  )
    invalid();

  const out: Record<string, string | number> = { id: row.id, body };
  if (policy.version === 2) {
    for (const key of metadata) {
      const value = policy[key];
      if (typeof value !== 'string' || !levels.includes(value))
        return invalid();
      out[key] = value;
    }
    return out;
  }
  const preset = policy.preset;
  if (
    typeof preset !== 'string' ||
    !['info', 'masked', 'hidden', 'custom'].includes(preset)
  )
    invalid();
  for (const key of metadata) {
    const expected =
      preset !== 'hidden' &&
      (preset !== 'masked' || (key !== 'title' && key !== 'preview'));
    const flag = policy[key];
    if (typeof flag !== 'boolean' || (preset !== 'custom' && flag !== expected))
      invalid();
    // 구형에서는 본문을 읽을 수 있는 독자가 나머지 항목도 전부 볼 수 있었다.
    out[key] = policy.listed && flag ? 'public' : body;
  }
  return out;
}

async function migrateLevels(
  runner: QueryRunner,
  table: 'post_entity' | 'post_revision',
) {
  await runner.query(`ALTER TABLE ${table}
    ${columns.map((name) => `ADD COLUMN ${name} access_level`).join(', ')}`);
  let after: number | null = null;
  for (;;) {
    const old: Legacy[] = await runner.query(
      `SELECT id, "readPermission", "postVisibility" FROM ${table}
       WHERE $1::int IS NULL OR id > $1 ORDER BY id LIMIT 500`,
      [after],
    );
    if (!old.length) break;
    const converted = old.map((row) => convert(table, row));
    await runner.query(
      `UPDATE ${table} t SET ${keys.map((key, i) => `${columns[i]} = x."${key}"`).join(', ')}
       FROM jsonb_to_recordset($1::jsonb) AS x(id integer, ${keys.map((key) => `"${key}" access_level`).join(', ')})
       WHERE t.id=x.id`,
      [JSON.stringify(converted)],
    );
    after = old[old.length - 1].id;
  }
  await runner.query(`ALTER TABLE ${table}
    ${columns.map((name) => `ALTER COLUMN ${name} SET NOT NULL`).join(', ')}`);
}

export class PostAccessLevels1798800000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    if (!runner.isTransactionActive)
      throw Error('권한 이관은 트랜잭션 안에서만 실행하세요.');
    await runner.query(`
      LOCK TABLE post_entity, post_revision, user_group_entity IN ACCESS EXCLUSIVE MODE;
      DROP TRIGGER require_post_revision ON post_entity;
      DROP FUNCTION check_post_revision();
      ALTER TABLE user_group_entity ADD COLUMN "isActive" boolean NOT NULL DEFAULT true;
      CREATE TYPE access_level AS ENUM ('public','guest','member','host');
      -- 첫 판본 이관에서 제외된 소프트 삭제 글도 블록 설정을 잃지 않게 보관한다.
      INSERT INTO post_revision ("postId","revisionNo","editionNo",title,content,"previewText",
         "thumbnailUrl","blockAudienceMap","readPermission","postVisibility","categoryId","tagIds","isBaseline")
        SELECT p.id,p."currentRevision",p."currentEdition",p.title,p.content,p."previewText",
          p."thumbnailUrl",p."blockAudienceMap",p."readPermission"::text,p."postVisibility",p."categoryId",
          ARRAY(SELECT t."tagsEntityId" FROM post_entity_tags_tags_entity t
            WHERE t."postEntityId"=p.id ORDER BY t."tagsEntityId"), true
        FROM post_entity p WHERE p."deletedAt" IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM post_revision r WHERE r."postId"=p.id);

      -- 접근 정책만 바꾼 글은 현재와 최신 이력이 서로 달라도 된다. 원고와 블록은 같아야 한다.
      DO $$ DECLARE bad_id int; BEGIN
        SELECT p.id INTO bad_id FROM post_entity p LEFT JOIN post_revision r
          ON r."postId"=p.id AND r."revisionNo"=p."currentRevision"
        WHERE r.id IS NULL OR (p."currentEdition",p.content,p."blockAudienceMap")
          IS DISTINCT FROM (r."editionNo",r.content,r."blockAudienceMap") LIMIT 1;
        IF FOUND THEN RAISE EXCEPTION '글 %의 현재 원고와 판본 연결을 확인하세요.', bad_id; END IF;

        SELECT id INTO bad_id FROM post_revision
          WHERE jsonb_typeof("blockAudienceMap") IS DISTINCT FROM 'object' LIMIT 1;
        IF FOUND THEN RAISE EXCEPTION '이력 %의 블록 설정 형식을 확인하세요.', bad_id; END IF;
        SELECT r.id INTO bad_id FROM post_revision r, LATERAL jsonb_each(r."blockAudienceMap") b
          WHERE length(b.key)=0 OR jsonb_typeof(b.value) <> 'array' LIMIT 1;
        IF FOUND THEN RAISE EXCEPTION '이력 %의 블록별 그룹 형식을 확인하세요.', bad_id; END IF;
        SELECT r.id INTO bad_id FROM post_revision r, LATERAL jsonb_each(r."blockAudienceMap") b,
          LATERAL jsonb_array_elements(b.value) AS g(val)
          WHERE jsonb_typeof(g.val) <> 'number' OR g.val::text !~ '^[1-9][0-9]*$' LIMIT 1;
        IF FOUND THEN RAISE EXCEPTION '이력 %의 그룹 ID를 확인하세요.', bad_id; END IF;
      END $$;

      CREATE TABLE post_revision_block_audience (
        "revisionId" integer NOT NULL,
        "blockId" text NOT NULL,
        "groupId" integer NOT NULL,
        CONSTRAINT "CHK_revision_block_id" CHECK (length("blockId") > 0),
        CONSTRAINT "PK_revision_block_audience" PRIMARY KEY ("revisionId","blockId","groupId"),
        CONSTRAINT "FK_revision_block_revision" FOREIGN KEY ("revisionId") REFERENCES post_revision(id) ON DELETE CASCADE,
        CONSTRAINT "FK_revision_block_group" FOREIGN KEY ("groupId") REFERENCES user_group_entity(id) ON DELETE RESTRICT
      );
      CREATE INDEX "IDX_revision_block_group" ON post_revision_block_audience ("groupId");
      -- 빈 배열은 기존에도 무제한이다. 없는 그룹을 임의로 빼지 않고 FK 위반으로 전체 롤백한다.
      INSERT INTO post_revision_block_audience ("revisionId","blockId","groupId")
        SELECT DISTINCT r.id, b.key, g.id::integer
        FROM post_revision r, LATERAL jsonb_each(r."blockAudienceMap") b,
          LATERAL jsonb_array_elements_text(b.value) g(id);
    `);
    await migrateLevels(runner, 'post_entity');
    await migrateLevels(runner, 'post_revision');
    await runner.query(`
      ALTER TABLE post_entity DROP COLUMN "readPermission", DROP COLUMN "postVisibility", DROP COLUMN "blockAudienceMap";
      ALTER TABLE post_revision DROP COLUMN "readPermission", DROP COLUMN "postVisibility", DROP COLUMN "blockAudienceMap";
      DROP TYPE IF EXISTS post_entity_readpermission_enum;

      -- 원고별 제한은 새 이력에 기록한다. 연결 하나만 삭제해서 과거 원고를 공개할 수 없다.
      CREATE FUNCTION protect_revision_audience() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP='DELETE' AND NOT EXISTS (SELECT 1 FROM post_revision WHERE id=OLD."revisionId")
          THEN RETURN OLD; END IF;
        RAISE EXCEPTION '블록 열람 범위는 새 수정 이력에서 변경하세요.' USING ERRCODE='23514';
      END $$;
      CREATE TRIGGER immutable_revision_audience BEFORE UPDATE OR DELETE ON post_revision_block_audience
        FOR EACH ROW EXECUTE FUNCTION protect_revision_audience();

      CREATE FUNCTION check_post_revision() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        needs_snapshot boolean := true;
        access_changed boolean := false;
      BEGIN
        IF NEW."deletedAt" IS NOT NULL THEN RETURN NULL; END IF;
        IF TG_OP='UPDATE' THEN
          needs_snapshot := (NEW.title,NEW.content,NEW."previewText",NEW."thumbnailUrl",NEW."currentRevision",NEW."currentEdition")
            IS DISTINCT FROM (OLD.title,OLD.content,OLD."previewText",OLD."thumbnailUrl",OLD."currentRevision",OLD."currentEdition");
          access_changed := (${columnList('NEW')}) IS DISTINCT FROM (${columnList('OLD')});
          IF NOT needs_snapshot AND NOT access_changed AND NEW."editVersion"=OLD."editVersion" THEN RETURN NULL; END IF;
          IF NEW."editVersion"<>OLD."editVersion"+1 OR (needs_snapshot AND
            (NEW."currentRevision"<>OLD."currentRevision"+1 OR NEW."currentEdition" NOT IN (OLD."currentEdition",OLD."currentEdition"+1))) THEN
            RAISE EXCEPTION '편집 버전 또는 수정 이력 번호가 일치하지 않습니다.' USING ERRCODE='23514';
          END IF;
          IF NOT access_changed AND needs_snapshot THEN
            -- 새 이력과 직전 이력의 블록별 그룹 집합을 비교한다.
            SELECT EXISTS (
              SELECT a."blockId",a."groupId"
              FROM post_revision r JOIN post_revision_block_audience a ON a."revisionId"=r.id
              WHERE r."postId"=NEW.id AND r."revisionNo" IN (OLD."currentRevision",NEW."currentRevision")
              GROUP BY a."blockId",a."groupId" HAVING count(*)=1
            ) INTO access_changed;
          END IF;
          IF access_changed AND EXISTS (SELECT 1 FROM post_revision WHERE "postId"=NEW.id AND "isPublic") THEN
            RAISE EXCEPTION '권한 변경 전 공개한 판본을 철회하세요.' USING ERRCODE='23514';
          END IF;
        END IF;
        IF needs_snapshot AND NOT EXISTS (
          SELECT 1 FROM post_revision r WHERE r."postId"=NEW.id
            AND r."revisionNo"=NEW."currentRevision" AND r."editionNo"=NEW."currentEdition"
            AND (r.title,r.content,r."previewText",r."thumbnailUrl",${columnList('r')})
              IS NOT DISTINCT FROM (NEW.title,NEW.content,NEW."previewText",NEW."thumbnailUrl",${columnList('NEW')})
        ) THEN RAISE EXCEPTION '발행한 원고와 일치하는 수정 이력이 없습니다.' USING ERRCODE='23514'; END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER require_post_revision
        AFTER INSERT OR UPDATE OF title, content, "previewText", "thumbnailUrl", ${columns.join(', ')},
          "currentRevision", "currentEdition", "editVersion"
        ON post_entity DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION check_post_revision();
    `);
  }

  async down(): Promise<void> {
    // 구버전 서버는 공개 본문에 독립적인 제목·접근 제한을 표현할 수 없다.
    throw Error(
      '구형 권한으로 자동 복귀할 수 없습니다. 쓰기를 중단하고 이관 전 백업과 호환 서버를 함께 복구하세요.',
    );
  }
}
