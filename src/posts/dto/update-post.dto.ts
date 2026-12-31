import { IsInt, IsOptional, Min } from 'class-validator';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { CreatePostDto } from './create-post.dto';

export class UpdatePostDto extends PartialType(CreatePostDto, {
  skipNullProperties: false,
}) {
  // 누락된 구버전 요청은 검증 단계의 400 대신 저장 단계의 409로 안내한다.
  @ApiProperty({
    description: '편집을 시작할 때 읽은 버전. 누락되거나 현재 값과 다르면 409',
    example: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  editVersion?: number;
}
