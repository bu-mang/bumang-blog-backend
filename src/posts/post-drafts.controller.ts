import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { CurrentUser } from 'src/common/decorator/current-user.decorator';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { RolesEnum } from 'src/users/const/roles.const';
import { draftSchema, DraftDocument } from './post-draft.schema';
import { PostDraftsService } from './post-drafts.service';

export class SaveDraftDto {
  @ApiProperty({ example: 1, description: '편집기를 열 때 받은 작성자 ID' })
  @IsInt()
  @Min(1)
  authorId: number;

  @ApiProperty({ example: 1, description: '원고 규약 버전' })
  @IsInt()
  @Min(1)
  schemaVersion: number;

  @ApiProperty({
    example: 0,
    description: '처음 저장할 때는 0, 이후에는 마지막 저장 버전',
  })
  @IsInt()
  @Min(0)
  version: number;

  @ApiProperty({
    required: false,
    description:
      '첫 저장에서 기존 개정 원고를 보존하고 별도 사본을 만들 때만 지정',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  asCopy?: boolean;

  @ApiProperty({
    type: Object,
    example: draftSchema(1, RolesEnum.GUEST).defaults,
    description: 'GET /post-drafts/schema의 원고 전체',
  })
  @IsObject()
  document: DraftDocument;
}

export class CreateCheckpointDto {
  @ApiProperty({
    example: 1,
    description: '체크포인트로 보관할 서버 원고 버전',
  })
  @IsInt()
  @Min(1)
  version: number;

  @ApiProperty({
    format: 'uuid',
    description: '같은 저장 요청의 재시도에 사용할 UUID',
  })
  @IsUUID()
  checkpointId: string;

  @ApiProperty({
    required: false,
    maxLength: 100,
    description: '작성자에게만 보이는 체크포인트 이름',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @MaxLength(100)
  label?: string;
}

export class PublishDraftDto {
  @ApiProperty({ example: 1, description: '발행할 원고의 마지막 저장 버전' })
  @IsInt()
  @Min(1)
  version: number;

  @ApiProperty({
    required: false,
    description: '복원 시 본문과 공개 범위 확인',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  restoreReviewed?: boolean;
}

@ApiBearerAuth()
@ApiTags('Post drafts')
@Controller('post-drafts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(RolesEnum.GUEST)
export class PostDraftsController {
  constructor(private readonly drafts: PostDraftsService) {}

  @Get('schema')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '원고 필드, 초깃값과 자동 저장 주기' })
  schema(@CurrentUser() user: CurrentUserDto) {
    return draftSchema(user.userId, user.role);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '내 미발행 원고 목록' })
  list(@CurrentUser() user: CurrentUserDto) {
    return this.drafts.list(user);
  }

  @Get('current/:postId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: '같은 글과 편집 버전에서 마지막으로 저장한 내 원고',
  })
  current(
    @CurrentUser() user: CurrentUserDto,
    @Param('postId', ParseIntPipe) postId: number,
    @Query('editVersion', ParseIntPipe) editVersion: number,
  ) {
    return this.drafts.current(user, postId, editVersion);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '내 원고 불러오기' })
  get(
    @CurrentUser() user: CurrentUserDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.drafts.get(user, id);
  }

  @Put(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '내 원고 저장' })
  save(
    @CurrentUser() user: CurrentUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: SaveDraftDto,
  ) {
    return this.drafts.save(user, id, input);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '내 미발행 원고 삭제' })
  remove(
    @CurrentUser() user: CurrentUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('version', ParseIntPipe) version: number,
  ) {
    return this.drafts.remove(user, id, version);
  }

  @Post(':id/checkpoints')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '현재 서버 원고를 체크포인트로 보관' })
  createCheckpoint(
    @CurrentUser() user: CurrentUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CreateCheckpointDto,
  ) {
    return this.drafts.createCheckpoint(user, id, input);
  }

  @Get(':id/checkpoints')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '내 원고의 체크포인트 목록' })
  checkpoints(
    @CurrentUser() user: CurrentUserDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.drafts.checkpoints(user, id);
  }

  @Get(':id/checkpoints/:checkpointId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '저장 시점의 내 원고 불러오기' })
  checkpoint(
    @CurrentUser() user: CurrentUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('checkpointId', ParseUUIDPipe) checkpointId: string,
  ) {
    return this.drafts.checkpoint(user, id, checkpointId);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '서버에 저장한 원고 발행' })
  publish(
    @CurrentUser() user: CurrentUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: PublishDraftDto,
  ) {
    return this.drafts.publish(user, id, input);
  }
}
