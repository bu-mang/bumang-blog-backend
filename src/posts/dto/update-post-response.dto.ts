import { ApiProperty } from '@nestjs/swagger';
import { DRAFT_STATUSES, DraftStatus } from '../const/draft-status.const';
import { PostEntity } from '../entities/post.entity';
import { legacyReadPermission } from '../util/postAccessInput';
import { ACCESS_LEVELS, AccessLevel, bodyLevel } from '../util/postVisibility';
import { RolesEnum } from 'src/users/const/roles.const';

export class UpdatePostResponseDto {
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

  @ApiProperty({
    enum: DRAFT_STATUSES,
    nullable: true,
    description: '작성자가 선택한 글 배지',
  })
  draftStatus: DraftStatus | null;

  @ApiProperty()
  categoryId: number;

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

  @ApiProperty({
    example: 'guest',
    enum: RolesEnum,
    nullable: true,
    deprecated: true,
  })
  readPermission: RolesEnum | null;

  @ApiProperty({
    enum: [...ACCESS_LEVELS],
    description: '글 접근 등급을 반영한 본문 읽기 권한',
  })
  bodyLevel: AccessLevel;

  static fromEntity(post: PostEntity): UpdatePostResponseDto {
    const dto = new UpdatePostResponseDto();
    dto.id = post.id;
    dto.draftStatus = post.draftStatus ?? null;
    dto.currentEdition = post.currentEdition;
    dto.currentRevision = post.currentRevision;
    dto.editVersion = post.editVersion;
    dto.categoryId = post.category?.id ?? null;
    dto.title = post.title;
    dto.seriesSlug = post.series?.slug ?? null;
    dto.seriesTitle = post.series?.title ?? null;
    dto.seriesId = post.seriesId ?? null;
    dto.episode = post.episode ?? null;
    dto.bodyLevel = bodyLevel(post);
    dto.readPermission = legacyReadPermission(dto.bodyLevel);

    return dto;
  }
}
