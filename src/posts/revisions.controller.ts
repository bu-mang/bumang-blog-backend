import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsInt, Min, ValidateIf } from 'class-validator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { CurrentUser } from 'src/common/decorator/current-user.decorator';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { RevisionsService } from './revisions.service';

export class RevisionVisibilityDto {
  @ApiProperty({ description: '선택한 이전 판을 독자에게 공개할지 여부' })
  @IsBoolean()
  isPublic: boolean;

  @ApiProperty({ description: '글을 열었을 때의 편집 버전' })
  @IsInt()
  @Min(1)
  editVersion: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '이 판에서 지금 공개 중인 이력 ID. 없으면 null',
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  expectedPublicId: number | null;
}

@ApiTags('Posts')
@Controller('posts/:id')
export class RevisionsController {
  constructor(private readonly revisions: RevisionsService) {}

  @Get('revisions')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '작성자의 글 수정 이력' })
  list(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: CurrentUserDto,
  ) {
    return this.revisions.history(id, user);
  }

  @Get('revisions/:no')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '작성자의 특정 시점 원고' })
  detail(
    @Param('id', ParseIntPipe) id: number,
    @Param('no', ParseIntPipe) no: number,
    @CurrentUser() user: CurrentUserDto,
  ) {
    return this.revisions.revision(id, no, user);
  }

  @Patch('revisions/:no/visibility')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: '작성자가 이전 판의 대표 원고를 선택하거나 공개를 철회',
  })
  visibility(
    @Param('id', ParseIntPipe) id: number,
    @Param('no', ParseIntPipe) no: number,
    @Body() body: RevisionVisibilityDto,
    @CurrentUser() user: CurrentUserDto,
  ) {
    return this.revisions.visibility(id, no, user, body);
  }

  @Get('editions')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '독자에게 공개된 이전 판 목록' })
  editions(@Param('id', ParseIntPipe) id: number) {
    return this.revisions.editions(id);
  }

  @Get('editions/:no')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '독자에게 공개된 이전 판 읽기' })
  edition(
    @Param('id', ParseIntPipe) id: number,
    @Param('no', ParseIntPipe) no: number,
  ) {
    return this.revisions.edition(id, no);
  }
}
