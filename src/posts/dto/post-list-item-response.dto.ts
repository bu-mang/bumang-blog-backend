import { ApiProperty } from '@nestjs/swagger';
import { PostEntity } from '../entities/post.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { PostTypeEnum } from '../const/type.const';
import { postReference } from '../util/postReference';

export class PostListItemResponseDto {
  @ApiProperty({ example: 0 })
  id: number;

  @ApiProperty({
    example: '프로젝트 후기',
    description: '본문 열람 권한이 없으면 “잠긴 글”로 표시합니다.',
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
    description: '시리즈 전체 활성 편수',
  })
  seriesCount: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1 })
  episode: number | null;

  @ApiProperty()
  previewText: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: Date, nullable: true })
  contentUpdatedAt: Date | null;

  @ApiProperty({ example: 'React' })
  categoryLabel: string;

  @ApiProperty({ example: 1, nullable: true, description: '카테고리 id' })
  categoryId: number | null;

  @ApiProperty({
    example: 'architecture',
    nullable: true,
    description: '필터 링크용 카테고리 slug',
  })
  categorySlug: string | null;

  @ApiProperty({ example: 'Frontend' })
  groupLabel: string;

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
  })
  readPermisson: RolesEnum;

  @ApiProperty({ required: false, example: '0' })
  score?: number;

  @ApiProperty()
  thumbnailUrl: string;

  @ApiProperty({
    example: 'life',
    enum: PostTypeEnum,
  })
  type: PostTypeEnum;

  @ApiProperty({ example: 0, description: '조회수' })
  view: number;

  static fromEntity(
    post: PostEntity & { score?: number },
    viewerRole: RolesEnum | null = null,
  ): PostListItemResponseDto {
    const dto = new PostListItemResponseDto();
    dto.id = post.id;
    dto.title = postReference(post, viewerRole).title;
    dto.seriesSlug = post.series?.slug ?? null;
    dto.seriesTitle = post.series?.title ?? null;
    dto.seriesId = post.seriesId ?? null;
    dto.seriesCount = post.series?.episodeCount ?? null;
    dto.episode = post.episode ?? null;
    // 미리보기에 제목이 그대로 반복된 경우도 원제목을 보내지 않는다.
    dto.previewText =
      post.title && post.title !== dto.title && post.previewText
        ? post.previewText.replaceAll(post.title, dto.title)
        : post.previewText;
    dto.createdAt = post.createdAt;
    dto.contentUpdatedAt = post.contentUpdatedAt ?? null;
    dto.categoryLabel = post.category?.label ?? null;
    dto.categoryId = post.category?.id ?? null;
    dto.categorySlug = post.category?.slug ?? null;
    dto.groupLabel = post.category?.group?.label ?? null;
    dto.groupId = post.category?.group?.id ?? null;
    dto.groupSlug = post.category?.group?.slug ?? null;
    dto.tags =
      post.tags?.map((tag) => ({
        title: tag.title,
        id: tag.id,
        slug: tag.slug,
      })) ?? [];
    dto.author = post.author?.nickname ?? 'unknown';
    dto.authorRole = post.author?.role ?? null;
    dto.readPermisson = post.readPermission;
    dto.thumbnailUrl = post.thumbnailUrl;
    dto.type = post.type;
    dto.view = post.view ?? 0;

    return dto;
  }
}
