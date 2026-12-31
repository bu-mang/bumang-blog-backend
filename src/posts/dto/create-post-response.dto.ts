import { ApiProperty } from '@nestjs/swagger';
import { PostEntity } from '../entities/post.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { postReference } from '../util/postReference';
import { NotFoundException } from '@nestjs/common';
import { effectiveVisibility } from '../util/postVisibility';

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

  static fromEntity(
    post: PostEntity,
    viewerRole: RolesEnum | null,
  ): CreatePostResponseDto {
    const dto = new CreatePostResponseDto();
    // 멱등 키로 반환한 기존 글은 최초 생성 이후 공개 범위가 바뀌었을 수 있다.
    const ref = postReference(post, viewerRole);
    if (!ref) throw new NotFoundException('Post not found');
    dto.id = post.id;
    dto.categoryId = effectiveVisibility(post, viewerRole).category
      ? (post.category?.id ?? null)
      : null;
    dto.title = ref.title;
    dto.seriesSlug = post.series?.slug ?? null;
    dto.seriesTitle = post.series?.title ?? null;
    dto.seriesId = post.seriesId ?? null;
    dto.episode = post.episode ?? null;
    dto.readPermission = post.readPermission;

    return dto;
  }
}
