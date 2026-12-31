import { ApiProperty } from '@nestjs/swagger';
import { PostEntity } from '../entities/post.entity';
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
  })
  readPermission: RolesEnum;

  static fromEntity(post: PostEntity): UpdatePostResponseDto {
    const dto = new UpdatePostResponseDto();
    dto.id = post.id;
    dto.currentEdition = post.currentEdition;
    dto.currentRevision = post.currentRevision;
    dto.editVersion = post.editVersion;
    dto.categoryId = post.category?.id ?? null;
    dto.title = post.title;
    dto.seriesSlug = post.series?.slug ?? null;
    dto.seriesTitle = post.series?.title ?? null;
    dto.seriesId = post.seriesId ?? null;
    dto.episode = post.episode ?? null;
    dto.readPermission = post.readPermission;

    return dto;
  }
}
