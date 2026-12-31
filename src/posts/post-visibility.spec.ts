import { BadRequestException } from '@nestjs/common';
import { validate } from 'class-validator';
import { RolesEnum } from 'src/users/const/roles.const';
import { PostListItemResponseDto } from './dto/post-list-item-response.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostEntity } from './entities/post.entity';
import { PostsService } from './posts.service';
import { postReference } from './util/postReference';
import {
  effectiveVisibility,
  normalizePostVisibility,
  PostVisibility,
} from './util/postVisibility';

const { GUEST, MEMBER, HOST } = RolesEnum;
const info = normalizePostVisibility(null);
const hidden = normalizePostVisibility(HOST);
const custom: PostVisibility = {
  ...hidden,
  preset: 'custom',
  listed: true,
  preview: true,
};
const fixture = () =>
  Object.assign(new PostEntity(), {
    id: 5,
    currentRevision: 1,
    currentEdition: 1,
    editVersion: 1,
    blockAudienceMap: {},
    readPermission: MEMBER,
    postVisibility: custom,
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
    [null, 'info'],
    [GUEST, 'info'],
    [MEMBER, 'masked'],
    [HOST, 'hidden'],
  ] as const)('%s 글의 발행 기본값은 %s', (permission, preset) => {
    expect(normalizePostVisibility(permission).preset).toBe(preset);
  });

  it('공개 글은 전체 공개를 강제하고 숨김 글은 모든 항목을 끈다', () => {
    expect(normalizePostVisibility(null, hidden)).toEqual(info);
    expect(
      normalizePostVisibility(GUEST, { ...custom, listed: false }),
    ).toEqual({
      ...hidden,
      preset: 'custom',
    });
    const post = { ...fixture(), postVisibility: hidden };
    expect(postReference(post, GUEST)).toBeNull();
    expect(postReference(post, MEMBER)?.title).toBe('원제목');
    expect(effectiveVisibility({ ...post, readPermission: null }).listed).toBe(
      true,
    );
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
      expect(() => normalizePostVisibility(MEMBER, dto.postVisibility)).toThrow(
        BadRequestException,
      );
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
      /원제목|가린 |hidden-cover|postVisibility|preset/,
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
    post.postVisibility = { ...custom, title: true, preview: false };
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
          .postVisibility,
      ).toEqual(custom);
    }
    expect(
      (await service.findPostDetail(5, { userId: 8, role: MEMBER, email: '' }))
        .postVisibility,
    ).toBeUndefined();
    await expect(service.findPostDetail(5, null)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('부분 수정은 설정과 본문을 보존하고, 등급이 바뀔 때만 기본값을 갱신한다', async () => {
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
              insert: jest.fn(),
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
    expect(post.postVisibility).toEqual(custom);
    await patch({ postVisibility: hidden });
    await patch({ title: '수정' });
    expect(post).toMatchObject({
      postVisibility: hidden,
      content: '[]',
      previewText: '원제목 안내, 원제목',
      tags: [{ id: 3 }],
      category: { id: 9 },
    });
    await patch({ readPermission: GUEST });
    expect(post.postVisibility).toEqual(info);
    await patch({ readPermission: HOST });
    expect(post.postVisibility).toEqual(hidden);
    await patch({ readPermission: null, postVisibility: custom });
    expect(post.postVisibility).toEqual(info);
    locked.readPermission = HOST;
    locked.postVisibility = hidden;
    await expect(patch({ title: '늦게 도착한 편집' })).rejects.toMatchObject({
      status: 409,
    });
    expect(locked.title).toBe('수정');
  });
});
