import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  IsArray,
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  ArrayUnique,
  Matches,
  IsInt,
  Min,
  Max,
  MaxLength,
  IsEnum,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
  ValidateBy,
} from 'class-validator';
import { EDIT_SOURCES, EditSource } from '../entities/post-revision.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import {
  defaultPostAccess,
  isPostAccess,
  PostAccess,
} from '../util/postVisibility';
import { isLegacyVisibility, LegacyVisibility } from '../util/postAccessInput';
import { DRAFT_STATUSES, DraftStatus } from '../const/draft-status.const';

export class CreatePostDto {
  @ApiProperty({
    required: false,
    nullable: true,
    enum: DRAFT_STATUSES,
    description:
      '글에 표시할 배지. 생략 시 유지하고 null로 지웁니다. 발행이나 읽기 권한과 무관합니다.',
  })
  @IsOptional()
  @IsIn(DRAFT_STATUSES)
  draftStatus?: DraftStatus | null;

  @ApiProperty({
    required: false,
    enum: [...EDIT_SOURCES],
    description: '원고 작성 방식. 직접 작성한 경우에만 manual을 지정한다.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(EDIT_SOURCES)
  editSource?: EditSource;

  @ApiProperty({
    required: false,
    type: [String],
    description: '글 작성이나 퇴고에 참여한 에이전트 이름',
  })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((item) => (typeof item === 'string' ? item.trim() : item))
      : value,
  )
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/\S/, { each: true })
  @MaxLength(50, { each: true })
  agents?: string[];

  @ApiProperty({
    required: false,
    maxLength: 500,
    description: '비공개 변경 사유. 새 판본에는 필수',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(500)
  changeNote?: string;

  @ApiProperty({
    required: false,
    description: '새 판으로 개정. 기존 글에서만 허용',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  newEdition?: boolean;

  @ApiProperty({
    required: false,
    description: '현재 글에서 복원해 편집한 수정 이력 ID',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  restoredFromId?: number;

  @ApiProperty({
    required: false,
    description: '복원할 원고의 본문과 공개 범위 확인 여부',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  restoreReviewed?: boolean;

  @ApiProperty({
    type: String,
    required: false,
    nullable: true,
    example: 'c-study',
    description: '연재 slug. 생략 시 유지, null은 해제',
  })
  @IsOptional()
  @MaxLength(80)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  seriesSlug?: string | null;

  @ApiProperty({
    required: false,
    example: 'C언어 공부기록',
    description: '지정 시 시리즈 전체의 표시명을 변경한다.',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(/\S/)
  @MaxLength(120)
  seriesTitle?: string;

  @ApiProperty({
    type: [Number],
    required: false,
    description: '선택한 시리즈 전체 글 ID를 회차 순으로 나열. 신규 글은 0',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  seriesOrder?: number[];

  @ApiProperty({
    type: [Number],
    required: false,
    description: '편집을 시작할 때의 대상 시리즈 순서. 충돌 감지용',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  seriesBaseOrder?: number[];

  @ApiProperty({
    required: false,
    description:
      '생성 요청 멱등 키(UUID). 같은 키로 재요청 시 중복 생성 없이 기존 글을 반환합니다.',
  })
  @IsOptional()
  @IsUUID()
  clientRequestId?: string;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty()
  @IsString()
  content: string;

  @ApiProperty()
  @IsString()
  previewText: string;

  @ApiProperty({ type: String, required: false, nullable: true })
  @IsOptional()
  @IsString()
  thumbnailUrl?: string | null;

  @ApiProperty()
  @IsNumber()
  categoryId: number;

  @ApiProperty({ type: [Number], required: false })
  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  tagIds: number[];

  @ApiProperty({
    type: Object,
    required: false,
    description:
      '9개 항목의 최소 등급(public/guest/member/host). listed는 목록·직접 주소와 나머지 8개 항목 모두에 적용합니다.',
    example: { ...defaultPostAccess(null), body: 'member', preview: 'guest' },
  })
  @ValidateIf((_, value) => value !== undefined)
  @ValidateBy({
    name: 'postAccess',
    validator: {
      validate: (value, args) => {
        const dto = args.object as CreatePostDto;
        return (
          isPostAccess(value) &&
          dto.readPermission === undefined &&
          dto.postVisibility === undefined
        );
      },
      defaultMessage: () => '권한 9개를 postAccess 한 곳에만 지정하세요.',
    },
  })
  postAccess?: PostAccess;

  @ApiProperty({
    enum: RolesEnum,
    required: false,
    nullable: true,
    deprecated: true,
  })
  @IsOptional()
  @IsEnum(RolesEnum)
  readPermission?: RolesEnum | null;

  @ApiProperty({ type: Object, required: false, deprecated: true })
  @ValidateIf((_, value) => value !== undefined)
  @ValidateBy({
    name: 'postVisibility',
    validator: {
      validate: isLegacyVisibility,
      defaultMessage: () => '글 노출 설정을 확인하세요.',
    },
  })
  postVisibility?: LegacyVisibility;

  @ApiProperty({
    required: false,
    description:
      'BlockNote block.id → groupId[] 매핑. 키 없거나 빈 배열이면 공개.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateBy({
    name: 'blockAudienceMap',
    validator: {
      validate: (value) =>
        !!value &&
        typeof value === 'object' &&
        Object.entries(value).every(
          ([blockId, ids]) =>
            blockId.length > 0 &&
            Array.isArray(ids) &&
            ids.every(
              (id) => Number.isInteger(id) && id > 0 && id <= 2147483647,
            ),
        ),
      defaultMessage: () => '블록별 공개 그룹 ID를 확인하세요.',
    },
  })
  blockAudienceMap?: Record<string, number[]>;
}
