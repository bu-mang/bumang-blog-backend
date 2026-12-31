import { DataSource } from 'typeorm';
import { PostContentUpdatedAt1797900000000 } from '../migrations/1797900000000-PostContentUpdatedAt';
import { defaultPostAccess } from './util/postVisibility';
import { PostEntity } from './entities/post.entity';
import { PostDetailResponseDto } from './dto/post-detail-response.dto';
import { PostListItemResponseDto } from './dto/post-list-item-response.dto';

it('목록과 상세에서 편집 시각을 노출하고 기존 글의 미상 값은 보존한다', () => {
  for (const date of [null, new Date()]) {
    const post = Object.assign(new PostEntity(), {
      postAccess: defaultPostAccess(null),
      tags: [],
      contentUpdatedAt: date,
    });
    expect(PostListItemResponseDto.fromEntity(post).contentUpdatedAt).toBe(
      date,
    );
    expect(PostDetailResponseDto.fromEntity(post).contentUpdatedAt).toBe(date);
  }
});

const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;
pgTest('조회수와 동일 내용 저장은 수정일을 바꾸지 않는다', async () => {
  const db = await new DataSource({
    type: 'postgres',
    host: socket,
    port: 57986,
    username: 'postgres',
    database: 'postgres',
  }).initialize();
  const runner = db.createQueryRunner();
  const migration = new PostContentUpdatedAt1797900000000();
  const stamp = async (set: string) =>
    (
      await runner.query(
        `UPDATE post_entity SET ${set} RETURNING "contentUpdatedAt"`,
      )
    )[0][0].contentUpdatedAt;
  try {
    await runner.startTransaction();
    await runner.query(`CREATE TEMP TABLE post_entity (
      title text, content text, "previewText" text, "thumbnailUrl" text, view int,
      "createdAt" timestamp default '2020-01-01'
    ); INSERT INTO post_entity DEFAULT VALUES;`);
    await migration.up(runner);
    expect(await stamp('view=1')).toBeNull();
    for (const key of ['title', 'content', '"previewText"', '"thumbnailUrl"']) {
      await runner.query('UPDATE post_entity SET "contentUpdatedAt"=NULL');
      const date = await stamp(`${key}='edit'`);
      expect(date).toBeInstanceOf(Date);
      expect(await stamp(`${key}='edit', view=view+1`)).toEqual(date);
    }
    const [row] = await runner.query(
      'INSERT INTO post_entity DEFAULT VALUES RETURNING *',
    );
    expect(row.contentUpdatedAt).toEqual(row.createdAt);
    await migration.down(runner);
    expect(
      (await runner.query('SELECT * FROM post_entity'))[0],
    ).not.toHaveProperty('contentUpdatedAt');
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
    await db.destroy();
  }
});
