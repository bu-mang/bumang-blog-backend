import {
  Controller,
  Get,
  Header,
  Param,
  Delete,
  Post,
  Body,
  Patch,
  ParseIntPipe,
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { instanceToPlain, plainToInstance } from 'class-transformer';
import { UserEntity } from './entities/user.entity';
import { UpdateUserDto } from './dto/update-user.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { RolesEnum } from './const/roles.const';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { IsOwnerGuard } from 'src/auth/guards/is-owner.guard';
import { IsOwner } from 'src/auth/decorators/is-owner.decorator';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
// import { RequestWithUser } from 'types/user-request.interface';
import { CurrentUser } from 'src/common/decorator/current-user.decorator';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';

@ApiBearerAuth()
@ApiTags('Users') // Swagger UI에서 그룹 이름
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // 전체 회원의 이메일과 비공개 글까지 딸려 온다
  @Get() // 200 OK
  @ApiOperation({
    summary: '모든 유저 조회',
    description: '모든 유저를 조회합니다.',
  })
  @ApiExcludeEndpoint()
  async findAllUser() {
    // 엔티티를 그대로 돌려주면 @Exclude()가 먹지 않아 비밀번호 해시가 나간다.
    return instanceToPlain(await this.usersService.findAllUser());
  }

  // 유저 한 명 찾기
  @UseGuards(JwtAuthGuard)
  @Get('me')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: '내 정보 조회',
    description: '로그인한 유저 자신의 정보를 조회합니다.',
  })
  async findMyProfile(@CurrentUser() user?: CurrentUserDto) {
    const userInfo = await this.usersService.findOneUserById(
      user.userId,
      user.role,
    );

    return plainToInstance(UserEntity, userInfo);
  }

  // 유저 한 명 찾기
  @UseGuards(JwtAuthGuard)
  @Get(':id') // 200 OK
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: '특정 유저 조회',
    description: '특정 유저를 조회합니다.',
  })
  async findOneUserById(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() viewer: CurrentUserDto,
  ) {
    const user = await this.usersService.findOneUserById(id, viewer.role);

    return plainToInstance(UserEntity, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST) // role을 받으므로 host만 — 아니면 member가 host 계정을 만들 수 있다
  @Post() // 201 created
  @ApiOperation({
    summary: '새로운 유저 생성',
    description: '새로운 유저를 생성합니다.',
  })
  @ApiExcludeEndpoint()
  async createUser(@Body() createUserDto: CreateUserDto) {
    const user = await this.usersService.createUser(createUserDto);
    return plainToInstance(UserEntity, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard, IsOwnerGuard)
  @IsOwner('user')
  @Roles(RolesEnum.MEMBER, RolesEnum.GUEST)
  @Patch(':id')
  @ApiOperation({
    summary: '특정 유저 수정',
    description: '특정 유저 정보를 수정합니다.',
  })
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateUserDto: UpdateUserDto,
    @CurrentUser() viewer: CurrentUserDto,
  ) {
    const user = await this.usersService.updateUser(
      id,
      updateUserDto,
      viewer.role,
    );
    return plainToInstance(UserEntity, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST)
  @HttpCode(204) // "성공했으면 됐지, 딱히 줄 건 없어" → 204. 바디는 따로 없어야 함.
  @Delete(':id')
  @ApiOperation({
    summary: '특정 유저 삭제 [HOST]',
    description:
      '유저와 종속 데이터(댓글·그룹 멤버십)를 함께 삭제합니다. 작성한 글이 있으면 콘텐츠 유실 방지를 위해 차단됩니다(409).',
  })
  async removeUser(@Param('id', ParseIntPipe) id: number) {
    return await this.usersService.removeUser(id);
  }
}
