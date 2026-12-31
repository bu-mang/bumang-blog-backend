import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from 'src/auth/guards/optional-jwt.guard';
import { CategoriesController } from 'src/categories/categories.controller';
import { CategoriesService } from 'src/categories/categories.service';
import { CategoryEntity } from 'src/categories/entities/category.entity';
import { CommentsController } from 'src/comments/comments.controller';
import { CommentsService } from 'src/comments/comments.service';
import { CommentEntity } from 'src/comments/entities/comment.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { PostListItemResponseDto } from './dto/post-list-item-response.dto';
import { PostEntity } from './entities/post.entity';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { defaultPostAccess } from './util/postVisibility';

describe('독자 등급별 글 제목과 미리보기', () => {
  let app: INestApplication;
  let role: RolesEnum | null;
  const { GUEST, MEMBER, HOST } = RolesEnum;
  const levels = [null, GUEST, MEMBER, HOST];
  const lockedPreview = '열람 권한이 필요한 글입니다';
  const posts = levels.map((readPermission, id) => ({
    id,
    postAccess: {
      ...defaultPostAccess(null),
      body: readPermission ?? 'public',
      title: readPermission ?? 'public',
      preview: readPermission ?? 'public',
    },
    title: '제목-' + id,
    previewText: '미리보기-' + id,
    content: '원본 본문',
    tags: [],
    category: { id: 1, group: { id: 1 } },
  }));
  const guard = {
    canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest().user = role && { userId: 1, role };
      return true;
    },
  };

  beforeAll(async () => {
    // 모든 요청에서 같은 엔티티를 반환해 이전 조회가 원제목을 변경하는지도 확인한다.
    const builder = {
      getManyAndCount: async () => [posts, posts.length],
      getMany: async () => posts,
      getOne: async () => posts[3],
      getRawMany: async () => [{ id: 3, score: '5' }],
    };
    for (const key of [
      'leftJoinAndSelect',
      'leftJoin',
      'where',
      'andWhere',
      'orderBy',
      'skip',
      'take',
      'select',
      'addSelect',
      'groupBy',
      'addGroupBy',
      'limit',
      'setParameters',
    ])
      builder[key] = () => builder;
    const postRepo = {
      createQueryBuilder: () => builder,
      findOne: async ({ where }) =>
        where.id === 99
          ? {
              ...posts[3],
              id: 99,
              postAccess: defaultPostAccess(HOST),
            }
          : posts[3],
      find: async () => [posts[3]],
    };
    const commentRepo = {
      find: async () => [{ id: 4, post: posts[3] }],
      create: (value) => value,
      save: async (value) => value,
    };
    const module = await Test.createTestingModule({
      controllers: [PostsController, CategoriesController, CommentsController],
      providers: [
        PostsService,
        CategoriesService,
        CommentsService,
        { provide: getRepositoryToken(PostEntity), useValue: postRepo },
        { provide: getRepositoryToken(CommentEntity), useValue: commentRepo },
        {
          provide: getRepositoryToken(CategoryEntity),
          useValue: { find: async () => [{ id: 5, posts }] },
        },
      ],
    })
      .overrideGuard(OptionalJwtAuthGuard)
      .useValue(guard)
      .overrideGuard(JwtAuthGuard)
      .useValue(guard)
      .useMocker(() => ({}))
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
  });
  afterAll(() => app.close());

  it.each(['', '/related', '/adjacent'])(
    '숨긴 글의 직접 주소 /posts/99%s에서도 원본을 반환하지 않는다',
    async (suffix) => {
      role = MEMBER;
      const res = await request(app.getHttpServer())
        .get('/posts/99' + suffix)
        .expect(404);
      expect(res.text).not.toMatch(/제목-3|원본 본문|미리보기-3/);
    },
  );

  it('게시 요청을 재시도할 때도 현재 등급으로 기존 글의 제목을 판정한다', async () => {
    role = MEMBER;
    const response = await request(app.getHttpServer())
      .post('/posts')
      .send({ clientRequestId: '00000000-0000-4000-8000-000000000001' })
      .expect(201);
    expect(response.body).toMatchObject({ id: 3, title: '잠긴 글' });
    expect(response.text).not.toContain('제목-3');
  });

  it('원제목과 잠금 문구가 같아도 미리보기는 열람 권한으로만 판정한다', () => {
    const post = Object.assign(new PostEntity(), {
      title: '잠긴 글',
      previewText: '잠긴 글의 원본 요약',
      postAccess: defaultPostAccess(MEMBER),
    });
    expect(PostListItemResponseDto.fromEntity(post, GUEST).previewText).toBe(
      lockedPreview,
    );
    expect(PostListItemResponseDto.fromEntity(post, MEMBER).previewText).toBe(
      '잠긴 글의 원본 요약',
    );
  });

  it.each(levels)(
    '전체·필터·시리즈 목록은 %s의 권한만큼 제목과 미리보기를 반환한다',
    async (viewer) => {
      role = viewer;
      for (const path of [
        '/posts',
        '/posts?type=dev',
        '/posts/series/1/episodes',
      ]) {
        const res = await request(app.getHttpServer())
          .get(path)
          .expect('Cache-Control', 'private, no-store')
          .expect(200);
        const items = res.body.data ?? res.body;
        expect(items).toHaveLength(4);
        levels.forEach((permission, index) => {
          const visible = index <= levels.indexOf(viewer);
          const title = visible ? '제목-' + index : '잠긴 글';
          expect(items[index]).toMatchObject({
            id: index,
            title,
            readPermisson: permission,
            bodyLevel: permission ?? 'public',
            previewText: visible ? '미리보기-' + index : lockedPreview,
          });
          if (!visible) {
            expect(res.text).not.toContain('제목-' + index);
            expect(res.text).not.toContain('미리보기-' + index);
          }
        });
      }
    },
  );

  it.each([null, GUEST, HOST, MEMBER])(
    '연관·인접 글과 중첩 응답도 %s의 권한을 적용한다',
    async (viewer) => {
      role = viewer;
      const server = request(app.getHttpServer());
      const title = viewer === HOST ? '제목-3' : '잠긴 글';
      const previewText = viewer === HOST ? '미리보기-3' : lockedPreview;
      const ref = { id: 3, title, bodyLevel: HOST, readPermission: HOST };
      const related = await server.get('/posts/1/related').expect(200);
      expect(related.body).toEqual([
        expect.objectContaining({ title, previewText, score: 5 }),
      ]);
      // 인접 글 쿼리에서 권한을 거르더라도 DTO에서 한 번 더 검사한다.
      const adjacent = await server.get('/posts/1/adjacent').expect(200);
      expect(adjacent.body.previous).toMatchObject({ title, previewText });
      expect(adjacent.body.next).toMatchObject({ title, previewText });
      const categories = await server.get('/categories').expect(200);
      expect(categories.body[0].posts[3]).toEqual(ref);
      const comments = await server.get('/comments/post/3').expect(200);
      expect(comments.body[0].post).toEqual(ref);
      for (const res of [related, adjacent, categories, comments]) {
        expect(res.headers['cache-control']).toBe('private, no-store');
        expect(res.text).not.toContain('원본 본문');
        if (viewer !== HOST) {
          expect(res.text).not.toContain('제목-3');
          expect(res.text).not.toContain('미리보기-3');
        }
      }
      if (viewer) {
        const created = await server
          .post('/comments/post/3')
          .send({ content: '댓글' })
          .expect(201);
        expect(created.body.post).toEqual(ref);
      }
    },
  );
});
