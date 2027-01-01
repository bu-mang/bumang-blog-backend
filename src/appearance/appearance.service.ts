import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppearanceDto } from './dto/appearance.dto';
import { AppearanceEntity } from './entities/appearance.entity';

const APPEARANCE_ID = 1;

function publicAppearance({
  badgeStyle,
  badgePosition,
}: AppearanceDto['blog']['postCard']): AppearanceDto {
  return { blog: { postCard: { badgeStyle, badgePosition } } };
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
      row ?? { badgeStyle: 'NOTCH', badgePosition: 'TOP_RIGHT' },
    );
  }

  async update(input: AppearanceDto): Promise<AppearanceDto> {
    const { badgeStyle, badgePosition } = input.blog.postCard;
    const row = { id: APPEARANCE_ID, badgeStyle, badgePosition };
    // 한 문장으로 두 값을 함께 바꾸고, 뒤따른 요청의 값이 섞이지 않게 재조회하지 않는다.
    await this.repository.upsert(row, ['id']);
    return publicAppearance(row);
  }
}
