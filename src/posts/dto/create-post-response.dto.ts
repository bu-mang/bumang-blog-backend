import { ApiProperty } from '@nestjs/swagger';
import { PostEntity } from '../entities/post.entity';
import { RolesEnum } from 'src/users/const/roles.const';

export class CreatePostResponseDto {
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
    nullable: true,
  })
  readPermission: RolesEnum | null;

  static fromEntity(post: PostEntity): CreatePostResponseDto {
    const dto = new CreatePostResponseDto();
    dto.id = post.id;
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
