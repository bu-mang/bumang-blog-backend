import { ApiProperty } from '@nestjs/swagger';
import { DRAFT_STATUSES, DraftStatus } from '../const/draft-status.const';
import { PostEntity } from '../entities/post.entity';
import { legacyReadPermission } from '../util/postAccessInput';
import { RolesEnum } from 'src/users/const/roles.const';
import { PostTypeEnum } from '../const/type.const';
import {
  ACCESS_LEVELS,
  AccessLevel,
  bodyLevel,
  effectiveVisibility,
  Visibility,
} from '../util/postVisibility';
import { LOCKED_POST_TITLE, visiblePreview } from '../util/postReference';

export class PostListItemResponseDto {
  @ApiProperty({ example: 0 })
  id: number;

  @ApiProperty({
    enum: DRAFT_STATUSES,
    nullable: true,
    description: '작성자가 선택한 글 배지',
  })
  draftStatus: DraftStatus | null;

  @ApiProperty({
    example: '프로젝트 후기',
    description: '제목을 가리는 글은 “잠긴 글”로 표시합니다.',
  })
  title: string;

  @ApiProperty({ type: String, nullable: true, example: 'c-study' })
  seriesSlug: string | null;

  @ApiProperty({ type: Number, nullable: true })
  seriesId: number | null;

  @ApiProperty({ type: String, nullable: true })
  seriesTitle: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '독자에게 표시되는 시리즈 편수',
  })
  seriesCount: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1 })
  episode: number | null;

  @ApiProperty({
    description: '미리보기를 가리는 글은 전체를 안내 문구로 대체합니다.',
  })
  previewText: string;

  @ApiProperty({ type: Object, description: '현재 독자에게 공개하는 항목' })
  visibility: Visibility;

  @ApiProperty({ type: Date, nullable: true })
  createdAt: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  contentUpdatedAt: Date | null;

  @ApiProperty({ type: String, example: 'React', nullable: true })
  categoryLabel: string | null;

  @ApiProperty({ example: 1, nullable: true, description: '카테고리 id' })
  categoryId: number | null;

  @ApiProperty({
    example: 'architecture',
    nullable: true,
    description: '필터 링크용 카테고리 slug',
  })
  categorySlug: string | null;

  @ApiProperty({ type: String, example: 'Frontend', nullable: true })
  groupLabel: string | null;

  @ApiProperty({ example: 1, nullable: true, description: '그룹 id' })
  groupId: number | null;

  @ApiProperty({
    example: 'backend',
    nullable: true,
    description: '필터 링크·기본 썸네일용 그룹 slug',
  })
  groupSlug: string | null;

  @ApiProperty({
    example: [{ title: 'Kubernetes', id: 1, slug: 'kubernetes' }],
  })
  tags: { title: string; id: number; slug: string }[];

  @ApiProperty({ example: 'Bumang' })
  author: string;

  @ApiProperty({
    example: 'guest',
    enum: RolesEnum,
    nullable: true,
  })
  authorRole: RolesEnum;

  @ApiProperty({
    example: 'guest',
    enum: RolesEnum,
    nullable: true,
    deprecated: true,
  })
  readPermisson: RolesEnum | null;

  @ApiProperty({
    enum: [...ACCESS_LEVELS],
    description: '글 접근 등급을 반영한 본문 읽기 권한',
  })
  bodyLevel: AccessLevel;

  @ApiProperty({ required: false, example: '0' })
  score?: number;

  @ApiProperty({ type: String, nullable: true })
  thumbnailUrl: string | null;

  @ApiProperty({
    example: 'life',
    enum: PostTypeEnum,
    nullable: true,
  })
  type: PostTypeEnum | null;

  @ApiProperty({
    type: Number,
    example: 0,
    description: '조회수',
    nullable: true,
  })
  view: number | null;

  static fromEntity(
    post: PostEntity & { score?: number },
    viewerRole: RolesEnum | null = null,
  ): PostListItemResponseDto {
    const dto = new PostListItemResponseDto();
    const visible = effectiveVisibility(post, viewerRole);
    const category = visible.category ? post.category : null;
    dto.visibility = visible;
    dto.id = post.id;
    dto.draftStatus = visible.listed ? (post.draftStatus ?? null) : null;
    dto.title = visible.title ? post.title : LOCKED_POST_TITLE;
    dto.previewText = visiblePreview(post, visible);
    dto.seriesSlug = post.series?.slug ?? null;
    dto.seriesTitle = post.series?.title ?? null;
    dto.seriesId = post.seriesId ?? null;
    dto.seriesCount = null;
    dto.episode = post.episode ?? null;
    dto.createdAt = visible.date ? post.createdAt : null;
    dto.contentUpdatedAt = visible.date
      ? (post.contentUpdatedAt ?? null)
      : null;
    dto.categoryLabel = category?.label ?? null;
    dto.categoryId = category?.id ?? null;
    dto.categorySlug = category?.slug ?? null;
    dto.groupLabel = category?.group?.label ?? null;
    dto.groupId = category?.group?.id ?? null;
    dto.groupSlug = category?.group?.slug ?? null;
    dto.tags =
      (visible.tags ? post.tags : [])?.map((tag) => ({
        title: tag.title,
        id: tag.id,
        slug: tag.slug,
      })) ?? [];
    dto.author = post.author?.nickname ?? 'unknown';
    dto.authorRole = post.author?.role ?? null;
    dto.bodyLevel = bodyLevel(post);
    dto.readPermisson = legacyReadPermission(dto.bodyLevel);
    dto.thumbnailUrl = visible.thumbnail ? post.thumbnailUrl : null;
    dto.type = visible.category ? post.type : null;
    dto.view = visible.views ? (post.view ?? 0) : null;

    return dto;
  }
}
