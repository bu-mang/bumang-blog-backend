import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { PostRevisions1798700000000 } from 'src/migrations/1798700000000-PostRevisions';
import { PostAccessLevels1798800000000 } from 'src/migrations/1798800000000-PostAccessLevels';
import { maskContent, referencesInlineGroup } from 'src/posts/util/maskContent';
import { UserGroupsService } from 'src/user-groups/user-groups.service';
import { UserGroupEntity } from 'src/user-groups/entities/user-group.entity';
import { UserGroupMembershipEntity } from 'src/user-groups/entities/user-group-membership.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { UserEntity } from 'src/users/entities/user.entity';
import { PostEntity } from 'src/posts/entities/post.entity';
import { PostRevisionEntity } from 'src/posts/entities/post-revision.entity';
import { defaultPostAccess } from 'src/posts/util/postVisibility';
import {
  insertRevisionAudience,
  loadCurrentAudience,
} from 'src/posts/revision-audience';

const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;
const options = {
  type: 'postgres' as const,
  host: socket,
  port: 57986,
  username: 'postgres',
  database: 'postgres',
};

it('제한 원고가 깨져도 읽을 수 없는 문장과 블록의 원문을 그대로 반환하지 않는다', () => {
  expect(maskContent('broken', new Set(), { b: [1] }).maskedJson).toBe('[]');
  expect(maskContent('[{"\\u006dasked":"2"', new Set()).maskedJson).toBe('[]');
  expect(maskContent('old text', new Set()).maskedJson).toBe('old text');
  expect(
    referencesInlineGroup('[{"children":[{"styles":{"masked":"2,4"}}]}]', 4),
  ).toBe(true);
  expect(referencesInlineGroup('[{"styles":{"masked":"24"}}]', 4)).toBe(false);
});

pgTest(
  '이전 판본과 v1/v2 등급을 이관하고 오류 시 기존 구조를 유지한다',
  async () => {
    const db = await new DataSource(options).initialize();
    const runner = db.createQueryRunner();
    const schema = 'legacy_' + randomUUID().replaceAll('-', '');
    const migration = new PostAccessLevels1798800000000();
    try {
      await runner.startTransaction();
      await runner.createSchema(schema);
      await runner.query(`SET LOCAL search_path TO "${schema}";
      CREATE TYPE post_entity_readpermission_enum AS ENUM ('host','member','guest');
      CREATE TABLE user_group_entity(id integer PRIMARY KEY);
      CREATE TABLE post_entity(
        id serial PRIMARY KEY, title varchar NOT NULL, content text NOT NULL DEFAULT '[{"id":"p"}]',
        "thumbnailUrl" varchar, "previewText" text, "blockAudienceMap" jsonb NOT NULL DEFAULT '{}',
        "readPermission" post_entity_readpermission_enum, "postVisibility" jsonb NOT NULL,
        "deletedAt" timestamp, "categoryId" int
      );
      CREATE TABLE post_entity_tags_tags_entity("postEntityId" int,"tagsEntityId" int);
      INSERT INTO user_group_entity VALUES (1), (2);
      INSERT INTO post_entity(title,"readPermission","postVisibility")
      SELECT i::text, (ARRAY[NULL, 'guest','member','host'])[i/256+1]::post_entity_readpermission_enum,
        jsonb_build_object('preset','custom','listed',i & 1>0,'title',i & 2>0,
          'preview',i & 4>0,'thumbnail',i & 8>0,'tags',i & 16>0,'category',i & 32>0,
          'date',i & 64>0,'views',i & 128>0)
        FROM generate_series(0,1023) i;
      UPDATE post_entity SET "deletedAt"=now(),"blockAudienceMap"='{"p":[2,1,2]}' WHERE id=2;
      UPDATE post_entity SET "blockAudienceMap"='{"p":[1],"empty":[]}' WHERE id=3;
      INSERT INTO post_entity(title,"postVisibility") VALUES ('v2',
       '{"version":2,"listed":"guest","title":"host","preview":"guest","thumbnail":"public","tags":"member","category":"host","date":"guest","views":"member"}');
    `);
      await new PostRevisions1798700000000().up(runner);
      // 글 등급만 바뀐 최신 상태와 이전 스냅샷은 서로 다르다.
      await runner.query(`UPDATE post_entity SET "readPermission"='member',"editVersion"=2 WHERE title='v2';
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;`);
      for (const [sql, error] of [
        [
          `UPDATE post_revision SET "postVisibility"='{}' WHERE "postId"=4`,
          /열람 설정/,
        ],
        [
          `UPDATE post_revision SET "blockAudienceMap"='{}' WHERE "postId"=3`,
          /현재 원고/,
        ],
        [`DELETE FROM user_group_entity WHERE id=1`, /FK_revision_block_group/],
      ] as const) {
        await runner.startTransaction();
        await runner.query(sql);
        await expect(migration.up(runner)).rejects.toThrow(error);
        await runner.rollbackTransaction();
        expect(
          (
            await runner.query(
              `SELECT "blockAudienceMap" FROM post_entity WHERE id=3`,
            )
          )[0].blockAudienceMap,
        ).toEqual({ p: [1], empty: [] });
      }
      await migration.up(runner);
      const rows = await runner.query('SELECT * FROM post_entity ORDER BY id');
      expect(rows).toHaveLength(1025);
      expect(rows[0]).not.toHaveProperty('readPermission');
      expect(rows[0]).not.toHaveProperty('postVisibility');
      expect(rows[0]).not.toHaveProperty('blockAudienceMap');
      const columnTypes = await runner.query(
        "SELECT table_name, column_name, udt_name, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name IN ('post_entity', 'post_revision') AND column_name LIKE '%Level'",
        [schema],
      );
      expect(columnTypes).toHaveLength(18);
      for (const column of columnTypes)
        expect(column).toMatchObject({
          udt_name: 'access_level',
          is_nullable: 'NO',
        });
      const fields = [
        'listed',
        'title',
        'preview',
        'thumbnail',
        'tags',
        'category',
        'date',
        'views',
      ];
      for (const [i, row] of rows.slice(0, 1024).entries()) {
        const body = ['public', 'guest', 'member', 'host'][Math.floor(i / 256)];
        expect(row.bodyLevel).toBe(body);
        expect(fields.map((f) => row[f + 'Level'])).toEqual(
          fields.map((_, bit) => (i & 1 && i & (1 << bit) ? 'public' : body)),
        );
      }
      expect(rows[1024]).toMatchObject({
        bodyLevel: 'member',
        listedLevel: 'guest',
        titleLevel: 'host',
        tagsLevel: 'member',
        viewsLevel: 'member',
        editVersion: 2,
      });
      const [snapshot] = await runner.query(
        "SELECT * FROM post_revision WHERE title='v2'",
      );
      expect(snapshot.bodyLevel).toBe('public');
      expect(snapshot).not.toHaveProperty('blockAudienceMap');
      expect(
        await runner.query(`SELECT "postId","blockId","groupId" FROM post_revision_block_audience a
      JOIN post_revision r ON r.id=a."revisionId" ORDER BY "postId","groupId"`),
      ).toEqual([
        { postId: 2, blockId: 'p', groupId: 1 },
        { postId: 2, blockId: 'p', groupId: 2 },
        { postId: 3, blockId: 'p', groupId: 1 },
      ]);
      for (const [sql, code] of [
        [
          'DELETE FROM user_group_entity WHERE id=1',
          expect.stringMatching(/^(23001|23503)$/),
        ],
        ['DELETE FROM post_revision_block_audience', '23514'],
        ['UPDATE post_entity SET "titleLevel"=NULL WHERE id=3', '23502'],
        [
          `UPDATE post_entity SET "titleLevel"='host' WHERE id=3; SET CONSTRAINTS ALL IMMEDIATE`,
          '23514',
        ],
      ]) {
        await runner.startTransaction();
        await expect(runner.query(sql)).rejects.toMatchObject({ code });
        await runner.rollbackTransaction();
      }
      await runner.query('DELETE FROM post_entity WHERE id=3');
      expect(
        await runner.query('SELECT * FROM post_revision_block_audience'),
      ).toHaveLength(2);
      await expect(migration.down()).rejects.toThrow(/백업/);
    } finally {
      while (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
      await db.destroy();
    }
  },
  30000,
);

pgTest(
  '그룹 중지·재활성화는 판본의 연결을 유지하고 과거 블록·문장의 그룹 삭제를 막는다',
  async () => {
    const schema = 'audience_' + randomUUID().replaceAll('-', '');
    const db = await new DataSource({
      ...options,
      schema,
      extra: { options: '-c search_path=' + schema },
      entities: [__dirname + '/../*/entities/*.entity.ts'],
    }).initialize();
    const runner = db.createQueryRunner();
    await runner.createSchema(schema);
    try {
      await db.synchronize();
      await runner.startTransaction();
      const m = runner.manager;
      const svc = new UserGroupsService(
        m.getRepository(UserGroupEntity),
        m.getRepository(UserGroupMembershipEntity),
      );
      const author = await m.save(UserEntity, {
        nickname: 'viewer',
        role: RolesEnum.MEMBER,
        email: 'viewer@example.invalid',
        password: 'fixture',
      });
      const g = await svc.create({ name: 'group', slug: 'group' });
      const inline = await svc.create({ name: 'inline', slug: 'inline' });
      const other = await svc.create({ name: 'spare', slug: 'spare' });
      const content = JSON.stringify([
        {
          type: 'paragraph',
          id: 'p',
          content: [{ type: 'text', text: 'secret', styles: {} }],
        },
      ]);
      const post = await m.save(PostEntity, {
        title: 'test',
        content,
        postAccess: defaultPostAccess(null),
        currentRevision: 2,
        author,
      });
      const old = await m.save(PostRevisionEntity, {
        postId: post.id,
        revisionNo: 1,
        editionNo: 1,
        title: 'test',
        postAccess: post.postAccess,
        content: content.replace(
          '"styles":{}',
          '"styles":{"\\u006dasked":"' + inline.id + '"}',
        ),
      });
      await insertRevisionAudience(m, old.id, { p: [g.id, g.id] });
      await expect(loadCurrentAudience(m, post)).rejects.toMatchObject({
        status: 404,
      });
      const current = await m.save(PostRevisionEntity, {
        postId: post.id,
        revisionNo: 2,
        editionNo: 1,
        title: 'test',
        postAccess: post.postAccess,
        content,
      });
      await insertRevisionAudience(m, current.id, { p: [g.id] });
      const map = await loadCurrentAudience(m, post);
      expect(map).toEqual({ p: [g.id] });
      await svc.addMember(g.id, author.id);
      const read = async () =>
        maskContent(content, await svc.getViewerGroupIds(author.id), map);
      expect((await read()).maskedJson).toContain('secret');
      await svc.update(g.id, { isActive: false });
      expect((await svc.update(g.id, { name: 'renamed' })).isActive).toBe(
        false,
      );
      expect((await read()).maskedJson).not.toContain('secret');
      await expect(svc.addMember(g.id, author.id)).rejects.toMatchObject({
        status: 409,
      });
      await expect(svc.remove(g.id)).rejects.toMatchObject({ status: 409 });
      await expect(svc.remove(inline.id)).rejects.toMatchObject({
        status: 409,
      });
      await svc.update(g.id, { isActive: true });
      expect((await read()).maskedJson).toContain('secret');
      await svc.remove(other.id);
      await expect(svc.findOne(other.id)).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.dropSchema(schema, true, true);
      await runner.release();
      await db.destroy();
    }
  },
  20000,
);
