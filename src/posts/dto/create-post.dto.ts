import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  IsArray,
  ArrayUnique,
  Matches,
  IsInt,
  Min,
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
import { RolesEnum } from 'src/users/const/roles.const';
import { isPostVisibility, PostVisibility } from '../util/postVisibility';

export class CreatePostDto {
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

  @ApiProperty()
  @IsOptional()
  @IsString()
  thumbnailUrl: string;

  @ApiProperty()
  @IsNumber()
  categoryId: number;

  @ApiProperty({ type: [Number], required: false })
  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  tagIds: number[];

  @ApiProperty({ enum: RolesEnum, required: false, nullable: true })
  @IsOptional()
  @IsEnum(RolesEnum)
  readPermission: RolesEnum | null;

  @ApiProperty({
    type: Object,
    required: false,
    description:
      '본문 열람 권한이 없는 독자에게 제공할 목록 항목. 전체 공개는 모든 항목을 표시합니다.',
    example: {
      preset: 'masked',
      listed: true,
      thumbnail: true,
      title: false,
      preview: false,
      tags: true,
      category: true,
      date: true,
      views: true,
    },
  })
  @ValidateIf((_, value) => value !== undefined)
  @ValidateBy({
    name: 'postVisibility',
    validator: {
      validate: isPostVisibility,
      defaultMessage: () => '글 노출 설정을 확인하세요.',
    },
  })
  postVisibility?: PostVisibility;

  @ApiProperty({
    required: false,
    description:
      'BlockNote block.id → groupId[] 매핑. 키 없거나 빈 배열이면 공개.',
  })
  @IsOptional()
  @IsObject()
  blockAudienceMap?: Record<string, number[]>;
}
