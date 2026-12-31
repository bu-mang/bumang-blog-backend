import { ApiProperty } from '@nestjs/swagger';
import { PostEntity } from '../entities/post.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import {
  normalizePostVisibility,
  PostVisibility,
} from '../util/postVisibility';

export class CategorySimplifiedResponse {
  @ApiProperty()
  id: number;

  @ApiProperty()
  label: string;

  @ApiProperty({ example: 'architecture', description: '주소용 고정 키' })
  slug: string;
}

export class GroupSimplifiedResponse {
  @ApiProperty()
  id: number;

  @ApiProperty()
  label: string;

  @ApiProperty({ example: 'backend', description: '주소용 고정 키' })
  slug: string;
}

export class TagSimplifiedResponse {
  @ApiProperty()
  id: number;

  @ApiProperty()
  label: string;

  @ApiProperty({ example: 'kubernetes', description: '주소용 고정 키' })
  slug: string;
}

export class PostDetailResponseDto {
  @ApiProperty({ description: '현재 발행된 판 번호', example: 1 })
  currentEdition: number;

  @ApiProperty({
    description: '현재 수정 이력 번호',
    example: 1,
    required: false,
  })
  currentRevision?: number;

  @ApiProperty({
    description: '편집 충돌 확인용 버전',
    example: 1,
    required: false,
  })
  editVersion?: number;

  @ApiProperty()
  id: number;

  @ApiProperty()
  title: string;

  @ApiProperty({ type: String, nullable: true, example: 'c-study' })
  seriesSlug: string | null;

  @ApiProperty({ type: Number, nullable: true })
  seriesId: number | null;

  @ApiProperty({ type: String, nullable: true })
  seriesTitle: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 1 })
  episode: number | null;

  @ApiProperty()
  content: string;

  @ApiProperty()
  previewText: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: Date, nullable: true })
  contentUpdatedAt: Date | null;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty()
  authorNickname: string;

  @ApiProperty({ enum: RolesEnum, nullable: true })
  readPermission: RolesEnum | null;

  @ApiProperty({
    type: Object,
    required: false,
    description: '작성자와 주인에게만 제공하는 편집용 노출 설정',
  })
  postVisibility?: PostVisibility;

  @ApiProperty({
    description:
      'block.id → groupId[]. 작성자/owner에게만 노출 (편집 페이지에서 필요).',
    required: false,
  })
  blockAudienceMap?: Record<string, number[]>;

  @ApiProperty({
    description:
      'block.id → group name[]. 모든 viewer에게 노출 (블러 옆 자물쇠 라벨용). ' +
      'owner는 전체 블록, 비-owner는 본인이 마스킹당한 블록만 포함된다.',
    required: false,
  })
  blockAudienceLabels?: Record<string, string[]>;

  @ApiProperty({
    type: [String],
    description: '마스킹된 블록의 BlockNote id 목록 (프론트에서 블러 적용용)',
  })
  maskedBlockIds: string[];

  @ApiProperty()
  views: number;

  @ApiProperty()
  likes: number;

  // @ApiProperty()
  // isLiked: boolean; // ← 선택적으로 포함

  @ApiProperty({
    type: () => CategorySimplifiedResponse,
    nullable: true,
  })
  category: CategorySimplifiedResponse;

  @ApiProperty({
    type: () => GroupSimplifiedResponse,
    nullable: true,
  })
  group: GroupSimplifiedResponse;

  @ApiProperty({
    type: () => [TagSimplifiedResponse],
  })
  tags: TagSimplifiedResponse[];

  @ApiProperty()
  thumbnailUrl: string;

  static fromEntity(
    post: PostEntity,
    overrides?: {
      content?: string;
      includeBlockAudienceMap?: boolean;
      maskedBlockIds?: string[];
      blockAudienceLabels?: Record<string, string[]>;
    },
  ): PostDetailResponseDto {
    const dto = new PostDetailResponseDto();
    dto.id = post.id;
    dto.currentEdition = post.currentEdition;
    dto.title = post.title;
    dto.seriesSlug = post.series?.slug ?? null;
    dto.seriesTitle = post.series?.title ?? null;
    dto.seriesId = post.seriesId ?? null;
    dto.episode = post.episode ?? null;
    dto.content = overrides?.content ?? post.content;
    dto.previewText = post.previewText;

    dto.createdAt = post.createdAt;
    dto.contentUpdatedAt = post.contentUpdatedAt ?? null;
    dto.updatedAt = post.updatedAt;

    dto.authorNickname = post.author?.nickname ?? 'unknown';
    dto.readPermission = post.readPermission;
    if (overrides?.includeBlockAudienceMap) {
      dto.currentRevision = post.currentRevision;
      dto.editVersion = post.editVersion;
      dto.blockAudienceMap = post.blockAudienceMap ?? {};
      dto.postVisibility = normalizePostVisibility(
        post.readPermission,
        undefined,
        post,
      );
    }
    if (overrides?.blockAudienceLabels) {
      dto.blockAudienceLabels = overrides.blockAudienceLabels;
    }
    dto.maskedBlockIds = overrides?.maskedBlockIds ?? [];
    dto.thumbnailUrl = post.thumbnailUrl;

    dto.views = post.view;
    dto.likes = post.likes;

    dto.category = post.category
      ? {
          id: post.category.id,
          label: post.category.label,
          slug: post.category.slug,
        }
      : null;

    // category 자체가 없으면 group도 없다. 실제로 카테고리 없는 글은 만들 수 없지만,
    // 윗줄과 달리 여기만 옵셔널 체이닝이 빠져 있어 그런 데이터가 생기면 상세 조회가 500이 났다.
    dto.group = post.category?.group
      ? {
          id: post.category.group.id,
          label: post.category.group.label,
          slug: post.category.group.slug,
        }
      : null;

    dto.tags = [
      ...post.tags.map((tag) => ({
        id: tag.id,
        label: tag.title,
        slug: tag.slug,
      })),
    ];

    return dto;
  }
}
