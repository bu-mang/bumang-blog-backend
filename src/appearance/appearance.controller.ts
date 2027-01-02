import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { RolesEnum } from 'src/users/const/roles.const';
import { AppearanceService } from './appearance.service';
import { AppearanceDto, isAppearance } from './dto/appearance.dto';

@ApiTags('Appearance')
@Controller('appearance')
export class AppearanceController {
  constructor(private readonly service: AppearanceService) {}

  @Get()
  @ApiOperation({ summary: '공개 외관 설정 조회' })
  @ApiOkResponse({ type: AppearanceDto })
  get() {
    return this.service.get();
  }

  @Patch()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolesEnum.HOST)
  @ApiOperation({ summary: '외관 설정 변경 [HOST]' })
  @ApiBody({ type: AppearanceDto })
  @ApiOkResponse({ type: AppearanceDto })
  update(@Body() body: unknown) {
    // 전역 파이프가 DTO에 없는 키를 지우기 전에 원본의 중첩 키까지 검사한다.
    if (!isAppearance(body))
      throw new BadRequestException(
        '글 카드 배지와 시리즈 펼침 설정을 확인하세요.',
      );
    return this.service.update(body);
  }
}
