import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppearanceDto } from './dto/appearance.dto';
import { AppearanceEntity } from './entities/appearance.entity';

const APPEARANCE_ID = 1;

function publicAppearance({
  badgeStyle,
  badgePosition,
  seriesLayout,
}: Required<AppearanceDto['blog']['postCard']>): AppearanceDto {
  return { blog: { postCard: { badgeStyle, badgePosition, seriesLayout } } };
}

@Injectable()
export class AppearanceService {
  constructor(
    @InjectRepository(AppearanceEntity)
    private readonly repository: Repository<AppearanceEntity>,
  ) {}

  async get(): Promise<AppearanceDto> {
    const row = await this.repository.findOneBy({ id: APPEARANCE_ID });
    return publicAppearance(
      row ?? {
        badgeStyle: 'NOTCH',
        badgePosition: 'TOP_RIGHT',
        seriesLayout: 'inline',
      },
    );
  }

  async update(input: AppearanceDto): Promise<AppearanceDto> {
    // 구버전이 생략한 열은 ON CONFLICT의 갱신 대상에서 빠진다.
    // 기본값이 있는 세 열은 PostgreSQL RETURNING으로 받아 재조회 경합을 피한다.
    const result = await this.repository.upsert(
      { id: APPEARANCE_ID, ...input.blog.postCard },
      ['id'],
    );
    return publicAppearance(result.raw[0]);
  }
}
