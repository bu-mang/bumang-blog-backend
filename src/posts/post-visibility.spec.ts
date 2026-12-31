import { BadRequestException, ConflictException } from '@nestjs/common';
import { validate } from 'class-validator';
import { RolesEnum } from 'src/users/const/roles.const';
import { PostListItemResponseDto } from './dto/post-list-item-response.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostEntity } from './entities/post.entity';
import { PostsService } from './posts.service';
import { openManuscript } from './revisions.service';
import { postReference } from './util/postReference';
import {
  bodyLevel,
  defaultPostAccess,
  effectiveVisibility,
  POST_ACCESS_KEYS,
  VISIBILITY_KEYS,
} from './util/postVisibility';
import { LegacyVisibility, resolvePostAccess } from './util/postAccessInput';
import { canReadPost } from './util/canReadPost';

jest.mock('./revision-audience', () => ({
  ...jest.requireActual('./revision-audience'),
  loadCurrentAudience: async () => ({}),
}));

const { GUEST, MEMBER, HOST } = RolesEnum;
const info: LegacyVisibility = {
  preset: 'info',
  listed: true,
  title: true,
  preview: true,
  thumbnail: true,
  tags: true,
  category: true,
  date: true,
  views: true,
};
const hidden: LegacyVisibility = {
  preset: 'hidden',
  listed: false,
  title: false,
  preview: false,
  thumbnail: false,
  tags: false,
  category: false,
  date: false,
  views: false,
};
const custom: LegacyVisibility = {
  ...hidden,
  preset: 'custom',
  listed: true,
  preview: true,
};
const legacyAccess = resolvePostAccess({
  readPermission: MEMBER,
  postVisibility: custom,
});
const fixture = () =>
  Object.assign(new PostEntity(), {
    id: 5,
    currentRevision: 1,
    currentEdition: 1,
    editVersion: 1,
    blockAudienceMap: {},
    postAccess: legacyAccess,
    title: '원제목',
    content: '[]',
    previewText: '원제목 안내, 원제목',
    createdAt: new Date(),
    contentUpdatedAt: new Date(),
    type: 'dev',
    category: {
      id: 9,
      slug: 'category-only',
      label: '가린 분류',
      group: { id: 7, slug: 'group-only', label: '가린 그룹' },
    },
    tags: [{ id: 3, title: '가린 태그', slug: 'tag-only' }],
    thumbnailUrl: '/hidden-cover.png',
    view: 42,
    author: { id: 5 },
  });

describe('글별 노출 설정', () => {
  it.each([
    [null, info],
    [GUEST, info],
    [MEMBER, { ...info, preset: 'masked', title: false, preview: false }],
    [HOST, hidden],
  ] as const)(
    '%s 글의 발행 기본값과 기존 프리셋이 동일하다',
    (permission, preset) => {
      expect(resolvePostAccess({ readPermission: permission })).toEqual(
        resolvePostAccess({
          readPermission: permission,
          postVisibility: preset,
        }),
      );
    },
  );

  it('불리언 글의 전체 공개, 글 숨김과 본문 등급을 보존한다', () => {
    expect(
      resolvePostAccess({ readPermission: null, postVisibility: hidden }),
    ).toEqual(defaultPostAccess(null));
    const post = {
      ...fixture(),
      postAccess: resolvePostAccess({
        readPermission: MEMBER,
        postVisibility: { ...custom, listed: false },
      }),
    };
    expect(
      Object.values(post.postAccess).every((level) => level === MEMBER),
    ).toBe(true);
    expect(postReference(post, GUEST)).toBeNull();
    expect(postReference(post, MEMBER)?.title).toBe('원제목');
  });

  it('설정 누락·잘못된 형식·프리셋과의 불일치를 수정 요청에서 거부한다', async () => {
    for (const postVisibility of [
      null,
      {},
      [],
      { ...custom, preview: 'false' },
      { ...custom, extra: true },
      { ...custom, preset: 'other' },
      { ...hidden, listed: true },
    ]) {
      const dto = Object.assign(new UpdatePostDto(), { postVisibility });
      expect(await validate(dto)).toHaveLength(1);
      expect(() => resolvePostAccess(dto)).toThrow(BadRequestException);
    }
    expect(await validate(new UpdatePostDto())).toHaveLength(0);
  });

  it('공개 미리보기 속 제목을 모두 가리고, 원본과 열람 가능 독자의 값을 유지한다', () => {
    const post = fixture();
    const item = PostListItemResponseDto.fromEntity(post, GUEST);
    expect(item).toMatchObject({
      title: '잠긴 글',
      previewText: '잠긴 글 안내, 잠긴 글',
      type: null,
      categoryId: null,
      categoryLabel: null,
      categorySlug: null,
      groupId: null,
      groupLabel: null,
      groupSlug: null,
      tags: [],
      thumbnailUrl: null,
      createdAt: null,
      contentUpdatedAt: null,
      view: null,
      visibility: { title: false, preview: true, listed: true },
    });
    expect(JSON.stringify(item)).not.toMatch(
      /원제목|가린 |hidden-cover|postAccess|postVisibility|preset/,
    );
    expect(postReference(post, GUEST)?.title).toBe(item.title);
    for (const role of [MEMBER, HOST]) {
      expect(PostListItemResponseDto.fromEntity(post, role)).toMatchObject({
        title: '원제목',
        previewText: '원제목 안내, 원제목',
        view: 42,
        categoryId: 9,
        groupId: 7,
        thumbnailUrl: post.thumbnailUrl,
        visibility: { title: true, preview: true, tags: true, category: true },
      });
    }
    post.postAccess = { ...legacyAccess, title: 'public', preview: MEMBER };
    post.previewText = '제';
    expect(PostListItemResponseDto.fromEntity(post).title).toBe('원제목');
  });

  it('편집용 설정은 작성자와 주인에게만 반환한다', async () => {
    const post = fixture();
    const service = new PostsService(
      { findOne: async () => post } as never,
      null,
      null,
      null,
      null,
      { logPost: jest.fn() } as never,
      { getViewerGroupIds: async () => [] } as never,
    );
    for (const [userId, role] of [
      [5, MEMBER],
      [1, HOST],
    ] as const) {
      expect(
        (await service.findPostDetail(5, { userId, role, email: '' }))
          .postAccess,
      ).toEqual(legacyAccess);
    }
    expect(
      (await service.findPostDetail(5, { userId: 8, role: MEMBER, email: '' }))
        .postAccess,
    ).toBeUndefined();
    await expect(service.findPostDetail(5, null)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('부분 수정은 나머지 등급과 본문을 보존하고, 읽은 시점과 다른 권한을 덮어쓰지 않는다', async () => {
    const post = fixture();
    const locked = { ...post };
    const repo = {
      findOne: async () => post,
      manager: {
        transaction: async (run) =>
          run({
            query: jest.fn(),
            getRepository: () => ({
              findOne: async () => locked,
              insert: jest.fn().mockResolvedValue({ identifiers: [{ id: 2 }] }),
              update: jest.fn(),
              save: async (updated) => Object.assign(locked, updated),
            }),
          }),
      },
    };
    const service = new PostsService(
      repo as never,
      null,
      null,
      null,
      null,
      null,
      null,
    );
    const patch = (dto: UpdatePostDto) =>
      service.updatePost(
        post.id,
        { ...dto, editVersion: post.editVersion },
        {
          role: HOST,
          userId: 1,
          email: '',
        },
      );
    await patch({ readPermission: MEMBER });
    expect(post.postAccess).toEqual(legacyAccess);
    await patch({ postVisibility: hidden });
    const previous = resolvePostAccess({
      readPermission: MEMBER,
      postVisibility: hidden,
    });
    await patch({ title: '수정' });
    expect(post).toMatchObject({
      postAccess: previous,
      content: '[]',
      previewText: '원제목 안내, 원제목',
      tags: [{ id: 3 }],
      category: { id: 9 },
    });
    await patch({ readPermission: GUEST });
    expect(post.postAccess).toEqual({ ...previous, body: GUEST });
    await patch({ readPermission: HOST });
    expect(post.postAccess).toEqual({ ...previous, body: HOST });
    await patch({ postAccess: defaultPostAccess(null) });
    expect(post.postAccess).toEqual(defaultPostAccess(null));
    locked.postAccess = defaultPostAccess(HOST);
    await expect(patch({ title: '늦게 도착한 편집' })).rejects.toMatchObject({
      status: 409,
    });
    expect(locked.title).toBe('수정');
  });
});

describe('항목별 열람 등급', () => {
  const all = defaultPostAccess(null);
  const levels = ['public', GUEST, MEMBER, HOST] as const;
  const readers = [null, GUEST, MEMBER, HOST];
  const keys = POST_ACCESS_KEYS;

  it.each(readers)(
    '%s 독자는 글 접근과 항목 등급을 모두 충족해야 한다',
    (role) => {
      const rank = readers.indexOf(role);
      for (const [min, listed] of levels.entries()) {
        for (const [required, grade] of levels.entries()) {
          const postAccess = {
            ...all,
            listed,
            body: grade,
            title: grade,
            preview: grade,
            thumbnail: grade,
            tags: grade,
            category: grade,
            date: grade,
            views: grade,
          };
          const post = { postAccess };
          expect(bodyLevel(post)).toBe(levels[Math.max(min, required)]);
          expect(canReadPost(post, role)).toBe(rank >= Math.max(min, required));
          const access = effectiveVisibility(post, role);
          expect(access.listed).toBe(rank >= min);
          for (const key of VISIBILITY_KEYS) {
            if (key !== 'listed')
              expect(access[key]).toBe(rank >= Math.max(min, required));
          }
          expect(resolvePostAccess({ postAccess })).toEqual(postAccess);
        }
      }
    },
  );

  it('새 형식은 9개의 유효한 등급만 받으며 형식이 틀리면 공개 본문도 숨긴다', async () => {
    expect(
      await validate(Object.assign(new UpdatePostDto(), { postAccess: all })),
    ).toEqual([]);
    for (const invalid of [
      { ...all, version: '2' },
      { ...all, version: 3 },
      { ...all, preset: 'info' },
      { ...all, listed: true },
      { ...all, views: 'owner' },
      { ...all, date: null },
      ...keys.map((key) => {
        const copy = { ...all };
        delete copy[key];
        return copy;
      }),
    ]) {
      const dto = Object.assign(new UpdatePostDto(), {
        postAccess: invalid,
      });
      expect(await validate(dto)).toHaveLength(1);
      expect(() => resolvePostAccess(dto)).toThrow(BadRequestException);
      for (const role of readers) {
        const access = effectiveVisibility(
          { postAccess: dto.postAccess },
          role,
        );
        expect(Object.values(access).some(Boolean)).toBe(false);
      }
    }
  });

  it('구형 요청은 경계에서만 변환하고 두 종류의 권한을 함께 보낼 수 없다', async () => {
    const old = {
      version: 2,
      listed: 'public',
      title: 'host',
      preview: 'guest',
      thumbnail: 'public',
      tags: 'member',
      category: 'public',
      date: 'public',
      views: 'member',
    } as const;
    const current = resolvePostAccess({
      readPermission: null,
      postVisibility: old,
    });
    expect(current).toEqual({
      ...all,
      title: HOST,
      preview: GUEST,
      tags: MEMBER,
      views: MEMBER,
    });
    expect(resolvePostAccess({ readPermission: GUEST }, current)).toEqual({
      ...current,
      body: GUEST,
    });
    expect(resolvePostAccess({}, current)).toEqual(current);
    expect(() => resolvePostAccess({ postVisibility: info }, current)).toThrow(
      ConflictException,
    );
    expect(resolvePostAccess({ postVisibility: old }, current)).toEqual(
      current,
    );
    expect(() =>
      resolvePostAccess(
        { postVisibility: { ...old, title: 'public' } },
        current,
      ),
    ).toThrow(ConflictException);
    expect(() =>
      resolvePostAccess({ postVisibility: info }, defaultPostAccess(MEMBER)),
    ).toThrow(ConflictException);
    for (const invalid of [
      { postAccess: all, readPermission: null },
      { postAccess: all, postVisibility: old },
      { postAccess: all, postVisibility: info },
      { postAccess: null },
      { postVisibility: { ...old, version: 3 } },
      { postVisibility: { ...old, body: 'guest' } },
    ]) {
      const dto = Object.assign(new UpdatePostDto(), invalid);
      expect(await validate(dto)).toHaveLength(1);
      expect(() => resolvePostAccess(dto)).toThrow(BadRequestException);
    }
  });

  function serviceFor(post: PostEntity) {
    return new PostsService(
      { findOne: async () => post } as never,
      null,
      { findOne: async () => post.author } as never,
      null,
      null,
      { logPost: jest.fn() } as never,
      { getViewerGroupIds: async () => [] } as never,
    );
  }

  it('본문을 읽는 독자도 숨긴 항목의 원값을 받지 않고, 주인은 익명 공개 범위를 함께 받는다', async () => {
    const postAccess = {
      ...all,
      title: MEMBER,
      preview: GUEST,
      thumbnail: HOST,
      tags: MEMBER,
      category: HOST,
      date: HOST,
      views: MEMBER,
    };
    const post = {
      ...fixture(),
      postAccess,
      updatedAt: new Date(),
    };
    const service = serviceFor(post);
    const guest = await service.findPostDetail(5, {
      userId: 8,
      role: GUEST,
      email: '',
    });
    expect(guest).toMatchObject({
      title: '잠긴 글',
      previewText: '잠긴 글 안내, 잠긴 글',
      content: post.content,
      thumbnailUrl: null,
      createdAt: null,
      updatedAt: null,
      contentUpdatedAt: null,
      category: null,
      group: null,
      tags: [],
      views: null,
      visibility: { listed: true, title: false, preview: true },
      publicVisibility: { listed: true, title: false, preview: false },
    });
    expect(JSON.stringify(guest)).not.toMatch(
      /원제목|가린 |hidden-cover|postAccess|postVisibility|editVersion/,
    );
    expect((await service.findPostDetail(5, null)).previewText).toBe(
      '열람 권한이 필요한 글입니다',
    );
    const owner = await service.findPostDetail(5, {
      userId: 1,
      role: HOST,
      email: '',
    });
    expect(owner).toMatchObject({
      postAccess,
      visibility: { title: true, preview: true },
      publicVisibility: guest.publicVisibility,
      title: post.title,
      previewText: post.previewText,
      views: 42,
    });
    post.postAccess = { ...postAccess, listed: MEMBER };
    await expect(service.findPostDetail(5, null)).rejects.toMatchObject({
      status: 404,
    });
    expect(postReference(post, GUEST)).toBeNull();
    post.postAccess = { ...postAccess, listed: 'public' };
    post.postAccess.body = MEMBER;
    await expect(service.findPostDetail(5, null)).rejects.toMatchObject({
      status: 403,
    });
  });

  it.each([
    [GUEST, MEMBER],
    [MEMBER, HOST],
  ])('작성자 %s는 %s 항목을 생성·수정할 수 없다', async (role, higher) => {
    const post = { ...fixture(), postAccess: all };
    const user = { role, userId: post.author.id, email: '' };
    const service = serviceFor(post);
    for (const key of keys) {
      const postAccess = { ...all, [key]: higher };
      const request = {
        ...post,
        categoryId: post.category.id,
        tagIds: [],
        postAccess,
      };
      await expect(service.createPost(request, user)).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        service.updatePost(post.id, { postAccess, editVersion: 1 }, user),
      ).rejects.toMatchObject({ status: 403 });
    }
  });

  it('이전 판 공개는 본문뿐 아니라 8개 항목도 전체 공개여야 한다', () => {
    const post = {
      ...fixture(),
      content: '[{"type":"paragraph"}]',
      postAccess: all,
    };
    expect(openManuscript(post)).toBe(true);
    for (const key of keys) {
      expect(
        openManuscript({ ...post, postAccess: { ...all, [key]: GUEST } }),
      ).toBe(false);
    }
  });
});
