import {
  Controller,
  Get,
  Header,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  ParseIntPipe,
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import { TagsService } from './tags.service';
import { CreateTagDto } from './dto/create-tag.dto';
import { UpdateTagDto } from './dto/update-tag.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from 'src/auth/guards/optional-jwt.guard';
import { CurrentUser } from 'src/common/decorator/current-user.decorator';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { RolesEnum } from 'src/users/const/roles.const';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

@ApiBearerAuth()
@ApiTags('tags') // Swagger UI에서 그룹 이름
@Controller('tags')
export class TagsController {
  constructor(private readonly tagsService: TagsService) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 태그 생성·수정·삭제는 host만
  @Post()
  @ApiOperation({ summary: '태그 생성', description: '태그를 생성합니다.' })
  async create(@Body() createTagDto: CreateTagDto) {
    return await this.tagsService.createTag(createTagDto);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({
    summary: '독자에게 표시되는 태그 조회',
    description: '호스트는 편집을 위해 사용하지 않는 태그도 조회합니다.',
  })
  async findAllTag(@CurrentUser() user?: CurrentUserDto) {
    return this.tagsService.findAllTag(user?.role);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({
    summary: '특정 태그 조회',
    description: '특정 태그를 조회합니다.',
  })
  async findOneTag(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user?: CurrentUserDto,
  ) {
    return this.tagsService.findOneTag(id, user?.role);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 태그 생성·수정·삭제는 host만
  @Patch(':id')
  @ApiOperation({
    summary: '특정 태그 수정',
    description: '특정 태그를 수정합니다.',
  })
  async updateOneTag(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateTagDto: UpdateTagDto,
  ) {
    return await this.tagsService.updateOneTag(id, updateTagDto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 태그 생성·수정·삭제는 host만
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: '특정 태그 삭제',
    description: '특정 태그를 삭제합니다.',
  })
  async removeOneTag(@Param('id', ParseIntPipe) id: number) {
    return await this.tagsService.removeOneTag(id);
  }
}
