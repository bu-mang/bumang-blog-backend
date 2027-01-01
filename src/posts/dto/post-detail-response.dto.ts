import { ApiProperty } from '@nestjs/swagger';
import { DRAFT_STATUSES, DraftStatus } from '../const/draft-status.const';
import { PostEntity } from '../entities/post.entity';
import { legacyReadPermission } from '../util/postAccessInput';
import { RolesEnum } from 'src/users/const/roles.const';
import {
  effectiveVisibility,
  Visibility,
  PostAccess,
  ACCESS_LEVELS,
  AccessLevel,
  bodyLevel,
} from '../util/postVisibility';
import { LOCKED_POST_TITLE, visiblePreview } from '../util/postReference';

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
  @ApiProperty({
    enum: DRAFT_STATUSES,
    nullable: true,
    description: '작성자가 선택한 글 배지',
  })
  draftStatus: DraftStatus | null;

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

  @ApiProperty({ type: Date, nullable: true })
  createdAt: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  contentUpdatedAt: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  updatedAt: Date | null;

  @ApiProperty()
  authorNickname: string;

  @ApiProperty({ enum: RolesEnum, nullable: true, deprecated: true })
  readPermission: RolesEnum | null;

  @ApiProperty({
    enum: [...ACCESS_LEVELS],
    description: '글 접근 등급을 반영한 본문 읽기 권한',
  })
  bodyLevel: AccessLevel;

  @ApiProperty({ type: Object, description: '현재 독자에게 공개하는 항목' })
  visibility: Visibility;

  @ApiProperty({
    type: Object,
    description: '검색 및 공유 정보에 사용할 익명 공개 항목',
  })
  publicVisibility: Visibility;

  @ApiProperty({
    type: Object,
    required: false,
    description: '작성자와 주인에게만 제공하는 편집용 노출 설정',
  })
  postAccess?: PostAccess;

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

  @ApiProperty({ type: Number, nullable: true })
  views: number | null;

  @ApiProperty()
  likes: number;

  // @ApiProperty()
  // isLiked: boolean; // ← 선택적으로 포함

  @ApiProperty({
    type: () => CategorySimplifiedResponse,
    nullable: true,
  })
  category: CategorySimplifiedResponse | null;

  @ApiProperty({
    type: () => GroupSimplifiedResponse,
    nullable: true,
  })
  group: GroupSimplifiedResponse | null;

  @ApiProperty({
    type: () => [TagSimplifiedResponse],
  })
  tags: TagSimplifiedResponse[];

  @ApiProperty({ type: String, nullable: true })
  thumbnailUrl: string | null;

  static fromEntity(
    post: PostEntity,
    overrides?: {
      viewerRole?: RolesEnum | null;
      content?: string;
      includeBlockAudienceMap?: boolean;
      maskedBlockIds?: string[];
      blockAudienceLabels?: Record<string, string[]>;
    },
  ): PostDetailResponseDto {
    const dto = new PostDetailResponseDto();
    const visible = effectiveVisibility(post, overrides?.viewerRole);
    dto.visibility = visible;
    dto.publicVisibility = effectiveVisibility(post);
    dto.id = post.id;
    dto.draftStatus = visible.listed ? (post.draftStatus ?? null) : null;
    dto.currentEdition = post.currentEdition;
    dto.title = visible.title ? post.title : LOCKED_POST_TITLE;
    dto.seriesSlug = post.series?.slug ?? null;
    dto.seriesTitle = post.series?.title ?? null;
    dto.seriesId = post.seriesId ?? null;
    dto.episode = post.episode ?? null;
    dto.content = overrides?.content ?? post.content;
    dto.previewText = visiblePreview(post, visible);

    dto.createdAt = visible.date ? post.createdAt : null;
    dto.contentUpdatedAt = visible.date
      ? (post.contentUpdatedAt ?? null)
      : null;
    dto.updatedAt = visible.date ? post.updatedAt : null;

    dto.authorNickname = post.author?.nickname ?? 'unknown';
    dto.bodyLevel = bodyLevel(post);
    dto.readPermission = legacyReadPermission(dto.bodyLevel);
    if (overrides?.includeBlockAudienceMap) {
      dto.currentRevision = post.currentRevision;
      dto.editVersion = post.editVersion;
      dto.blockAudienceMap = post.blockAudienceMap ?? {};
      dto.postAccess = { ...post.postAccess };
    }
    if (overrides?.blockAudienceLabels) {
      dto.blockAudienceLabels = overrides.blockAudienceLabels;
    }
    dto.maskedBlockIds = overrides?.maskedBlockIds ?? [];
    dto.thumbnailUrl = visible.thumbnail ? post.thumbnailUrl : null;

    dto.views = visible.views ? post.view : null;
    dto.likes = post.likes;

    dto.category =
      visible.category && post.category
        ? {
            id: post.category.id,
            label: post.category.label,
            slug: post.category.slug,
          }
        : null;

    // category 자체가 없으면 group도 없다. 실제로 카테고리 없는 글은 만들 수 없지만,
    // 윗줄과 달리 여기만 옵셔널 체이닝이 빠져 있어 그런 데이터가 생기면 상세 조회가 500이 났다.
    dto.group =
      visible.category && post.category?.group
        ? {
            id: post.category.group.id,
            label: post.category.group.label,
            slug: post.category.group.slug,
          }
        : null;

    dto.tags = (visible.tags ? (post.tags ?? []) : []).map((tag) => ({
      id: tag.id,
      label: tag.title,
      slug: tag.slug,
    }));

    return dto;
  }
}
