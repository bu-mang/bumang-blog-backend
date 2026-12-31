import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CategoriesService } from './categories.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { CreateGroupDto } from './dto/create-group.dto';
import { UpdateGroupDto } from './dto/update-group.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from 'src/auth/guards/optional-jwt.guard';
import { CurrentUser } from 'src/common/decorator/current-user.decorator';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { RolesEnum } from 'src/users/const/roles.const';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

@ApiBearerAuth() // SWAGGER: 토큰 입력 가능
@ApiTags('Category') // Swagger UI에서 그룹 이름
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  /**
   * @GROUPS
   */
  @Get('groups')
  @ApiOperation({
    summary: '모든 그룹 조회',
    description: '모든 그룹 데이터를 조회합니다.',
  })
  async findAllGroups() {
    return await this.categoriesService.findAllGroupRaw();
  }

  @Get('groups/menu')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({
    summary: '메뉴 구조 반환',
    description: '그룹과 카테고리의 트리구조를 반환합니다.',
  })
  async findGroupedCategoryTree(@CurrentUser() user?: CurrentUserDto) {
    return this.categoriesService.findGroupedCategoryTree(user?.role);
  }

  @Get('groups/:id')
  @ApiOperation({
    summary: '특정 그룹 조회',
    description: '특정 그룹 데이터를 조회합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async findOneGroups(@Param('id', ParseIntPipe) id: number) {
    return await this.categoriesService.findOneGroup(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 분류 체계 변경은 host만 (member가 지우면 글의 카테고리가 비게 된다)
  @Post('groups')
  @ApiOperation({
    summary: '새로운 그룹 생성 [ADMIN]',
    description: '특정 그룹 데이터를 조회합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async createOneGroup(@Body() { label, slug, order = null }: CreateGroupDto) {
    return await this.categoriesService.createOneGroup({ label, slug, order });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 분류 체계 변경은 host만 (member가 지우면 글의 카테고리가 비게 된다)
  @Patch('groups/:id')
  @ApiOperation({
    summary: '특정 그룹 업데이트 [ADMIN]',
    description: '특정 그룹 데이터를 업데이트합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async updateOneGroup(
    @Param('id', ParseIntPipe) id: number,
    @Body() { label, slug, order = null }: UpdateGroupDto,
  ) {
    return await this.categoriesService.updateOneGroup(id, {
      label,
      slug,
      order,
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 분류 체계 변경은 host만 (member가 지우면 글의 카테고리가 비게 된다)
  @Delete('groups/:id')
  @HttpCode(204)
  @ApiOperation({
    summary: '특정 그룹 삭제 [ADMIN]',
    description: '특정 그룹 데이터를 삭제합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async deleteOneGroup(@Param('id', ParseIntPipe) id: number) {
    return this.categoriesService.deleteOneGroup(id);
  }

  /**
   * @CATEGORIES
   */
  @Get() // 200 OK
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({
    summary: '모든 카테고리 조회',
    description: '모든 카테고리 데이터를 조회합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async findAllCategories(@CurrentUser() user?: CurrentUserDto) {
    return this.categoriesService.findAllCategoryRaw(user?.role);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 분류 체계 변경은 host만 (member가 지우면 글의 카테고리가 비게 된다)
  @Post() // 201 created
  @ApiOperation({
    summary: '새로운 카테고리 생성 [ADMIN]',
    description: '새로운 카테고리 데이터를 생성합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async createOneCategory(
    @Body() { label, slug, order = null, groupId = null }: CreateCategoryDto,
  ) {
    return await this.categoriesService.createOneCategory({
      label,
      slug,
      order,
      groupId,
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 분류 체계 변경은 host만 (member가 지우면 글의 카테고리가 비게 된다)
  @Patch(':id')
  @ApiOperation({
    summary: '특정 카테고리 수정 [ADMIN]',
    description: '특정 카테고리 데이터를 수정합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async updateOneCategory(
    @Param('id', ParseIntPipe) id: number,
    @Body() { label, slug, order, groupId }: UpdateCategoryDto,
  ) {
    return await this.categoriesService.updateOneCategory(id, {
      label,
      slug,
      order,
      groupId,
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 분류 체계 변경은 host만 (member가 지우면 글의 카테고리가 비게 된다)
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: '특정 카테고리 삭제 [ADMIN]',
    description: '특정 카테고리 데이터를 삭제합니다.',
  })
  @ApiExcludeEndpoint() // 스웨거에 제외
  async deleteOneCategory(@Param('id', ParseIntPipe) id: number) {
    return this.categoriesService.deleteOneCategory(id);
  }
}
