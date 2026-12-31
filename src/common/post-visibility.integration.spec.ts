import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CategoriesService } from 'src/categories/categories.service';
import { CategoryEntity } from 'src/categories/entities/category.entity';
import { GroupEntity } from 'src/categories/entities/group.entity';
import { CommentsService } from 'src/comments/comments.service';
import { CommentEntity } from 'src/comments/entities/comment.entity';
import { AppLoggerService } from 'src/logger/app-logger.service';
import { PostEntity } from 'src/posts/entities/post.entity';
import { SeriesEntity } from 'src/posts/entities/series.entity';
import { PostsService } from 'src/posts/posts.service';
import { normalizePostVisibility } from 'src/posts/util/postVisibility';
import { TagsEntity } from 'src/tags/entities/tag.entity';
import { TagsService } from 'src/tags/tags.service';
import { UserGroupsService } from 'src/user-groups/user-groups.service';
import { RolesEnum } from 'src/users/const/roles.const';
import { UserEntity } from 'src/users/entities/user.entity';
import { UsersService } from 'src/users/users.service';

// 운영 환경변수 대신 이 프로젝트의 임시 테스트용 Unix 소켓만 허용한다.
const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;

pgTest(
  '목록·분류·태그·시리즈·댓글·회원 통계가 같은 독자 기준으로 동작한다',
  async () => {
    const db = await new DataSource({
      type: 'postgres',
      host: socket,
      port: 57986,
      username: 'postgres',
      database: 'postgres',
      entities: [__dirname + '/../*/entities/*.entity.ts'],
      synchronize: true,
    }).initialize();
    const runner = db.createQueryRunner();
    const { HOST, MEMBER, GUEST } = RolesEnum;
    try {
      await runner.startTransaction();
      const manager = runner.manager;
      const posts = manager.getRepository(PostEntity);
      const groups = manager.getRepository(GroupEntity);
      const categories = manager.getRepository(CategoryEntity);
      const tags = manager.getRepository(TagsEntity);
      const users = manager.getRepository(UserEntity);
      const comments = manager.getRepository(CommentEntity);
      const log = { logPost: jest.fn() } as unknown as AppLoggerService;
      const memberships = {
        getViewerGroupIds: async () => new Set(),
      } as unknown as UserGroupsService;
      const feed = new PostsService(
        posts,
        groups,
        users,
        tags,
        categories,
        log,
        memberships,
      );
      const menu = new CategoriesService(categories, groups, posts);
      const tagService = new TagsService(tags, groups);
      const commentService = new CommentsService(comments, posts);
      const profiles = new UsersService(users, posts, comments, log);
      const author = await users.save({
        nickname: 'fixture',
        email: 'writer@example.invalid',
        password: 'fixture',
        role: HOST,
      });
      const group = await groups.save({
        label: 'Fixture',
        slug: 'fixture',
        order: 1,
      });
      const category = await categories.save({
        label: 'Cases',
        slug: 'cases',
        order: 1,
        group,
      });
      const tag = await tags.save({
        title: 'Private tag',
        slug: 'private-tag',
        group,
      });
      const series = await manager
        .getRepository(SeriesEntity)
        .save({ title: 'Series', slug: 'fixture' });
      const base = {
        author,
        category,
        content: '[]',
        series,
        seriesId: series.id,
        thumbnailUrl: 'private-img',
        previewText: 'private-preview',
      };
      const hidden = await posts.save({
        ...base,
        title: 'Hidden',
        episode: 1,
        readPermission: HOST,
        postVisibility: normalizePostVisibility(HOST),
        tags: [tag],
      });
      const custom = await posts.save({
        ...base,
        title: 'Listed',
        episode: 2,
        readPermission: MEMBER,
        tags: [tag],
        postVisibility: {
          ...normalizePostVisibility(HOST),
          preset: 'custom',
          listed: true,
          title: true,
        },
      });
      const info = await posts.save({
        ...base,
        title: 'Notice',
        episode: 3,
        readPermission: GUEST,
        postVisibility: normalizePostVisibility(GUEST),
      });
      await comments.save({ author, post: hidden, content: 'private-comment' });

      for (const role of [null, GUEST, MEMBER, HOST]) {
        const canReadCustom = role === MEMBER || role === HOST;
        const visible =
          role === HOST
            ? [hidden.id, custom.id, info.id]
            : [custom.id, info.id];
        const categorized = canReadCustom ? visible : [info.id];
        const episodes = await feed.findSeriesEpisodes(series.id, role);
        expect(episodes.map((x) => x.id)).toEqual(visible);
        expect(episodes.map((x) => x.seriesCount)).toEqual(
          visible.map(() => visible.length),
        );
        const card = episodes.find((x) => x.id === custom.id);
        expect(card.title).toBe('Listed');
        if (!canReadCustom) {
          expect(card).toMatchObject({
            thumbnailUrl: null,
            categoryId: null,
            groupLabel: null,
            tags: [],
            createdAt: null,
            contentUpdatedAt: null,
            view: null,
          });
          expect(JSON.stringify(card)).not.toMatch(/private-/);
        }
        const firstPage = await feed.findPosts(
          1,
          1,
          { groupSlug: group.slug },
          role,
        );
        expect(firstPage.totalCount).toBe(categorized.length);
        expect(firstPage.data).toHaveLength(1);
        expect(
          (await menu.findGroupedCategoryTree(role)).find(
            (g) => g.id === group.id,
          ).totalPostsCount,
        ).toBe(categorized.length);
        const raw = await menu.findAllCategoryRaw(role);
        expect(
          raw
            .find((c) => c.id === category.id)
            .posts.map((x) => x.id)
            .sort(),
        ).toEqual([...categorized].sort());
        const filtered = await feed.findPosts(
          1,
          12,
          { tagSlugs: [tag.slug] },
          role,
        );
        expect(filtered.totalCount).toBe(categorized.length - 1);
        expect(
          (await tagService.findAllTag(role)).some((t) => t.id === tag.id),
        ).toBe(canReadCustom);
        const profile = await profiles.findOneUserById(author.id, role);
        expect(profile.postsCount).toBe(visible.length);
        expect(profile.commentsCount).toBe(role === HOST ? 1 : 0);
        expect(await profiles.findOneUserByEmail(author.email, role)).toEqual(
          profile,
        );
        expect(
          await profiles.findOneUserByNickname(author.nickname, role),
        ).toEqual(profile);
        expect(
          await commentService.findCommentsInPostDetail(hidden.id, role),
        ).toHaveLength(role === HOST ? 1 : 0);
        const related = await feed.findRelatedPosts(info.id, role);
        expect(related.some((p) => p.id === hidden.id)).toBe(role === HOST);
        expect(related.some((p) => p.id === custom.id)).toBe(canReadCustom);
        if (!canReadCustom) {
          expect(filtered.subject).not.toContain(tag.title);
          await expect(tagService.findOneTag(tag.id, role)).rejects.toThrow(
            NotFoundException,
          );
        }
      }
      await expect(feed.findPostDetail(info.id, null)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(feed.findPostDetail(hidden.id, null)).rejects.toThrow(
        NotFoundException,
      );
      await expect(feed.findRelatedPosts(hidden.id)).rejects.toThrow(
        NotFoundException,
      );
      await expect(feed.addLikes(hidden.id)).rejects.toThrow(NotFoundException);
      await expect(feed.addView(hidden.id)).rejects.toThrow(NotFoundException);
      expect((await feed.addView(custom.id)).view).toBeNull();
      expect((await feed.addView(custom.id, MEMBER)).view).toBe(2);
      await expect(
        commentService.createOneComment(
          hidden.id,
          { content: 'hidden' },
          MEMBER,
        ),
      ).rejects.toThrow(NotFoundException);

      // 노출 설정만 바꿔도 글의 나머지 값과 기존 독자 권한은 유지된다.
      const writer = { userId: author.id, role: HOST, email: author.email };
      expect((await feed.findPostDetail(custom.id, writer)).episode).toBe(2);
      expect(
        (await feed.findPostDetail(custom.id, { ...writer, role: MEMBER }))
          .episode,
      ).toBe(1);
      await feed.updatePost(
        custom.id,
        {
          editVersion: custom.editVersion,
          postVisibility: normalizePostVisibility(HOST),
        },
        writer,
      );
      expect(
        (await feed.findSeriesEpisodes(series.id, null)).map((p) => p.id),
      ).toEqual([info.id]);
      const saved = await posts.findOneOrFail({
        where: { id: custom.id },
        relations: ['tags', 'category'],
      });
      expect(saved).toMatchObject({
        title: custom.title,
        content: custom.content,
        previewText: custom.previewText,
        readPermission: MEMBER,
        category: { id: category.id },
        tags: [{ id: tag.id }],
        seriesId: series.id,
        episode: 2,
        postVisibility: normalizePostVisibility(HOST),
      });
      expect(
        (await feed.findSeriesEpisodes(series.id, MEMBER)).map((p) => p.id),
      ).toEqual([custom.id, info.id]);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
      await db.destroy();
    }
  },
  20000,
);
