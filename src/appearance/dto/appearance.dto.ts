import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BADGE_POSITIONS,
  BADGE_STYLES,
  BadgePosition,
  BadgeStyle,
  SERIES_LAYOUTS,
  SeriesLayout,
} from '../const/badge.const';

class PostCardAppearanceDto {
  @ApiProperty({
    description: '글 카드 배지 모양',
    enum: [...BADGE_STYLES],
    example: 'NOTCH',
  })
  badgeStyle: BadgeStyle;

  @ApiProperty({
    description: '글 카드 안의 배지 위치',
    enum: [...BADGE_POSITIONS],
    example: 'TOP_RIGHT',
  })
  badgePosition: BadgePosition;

  @ApiPropertyOptional({
    description:
      '시리즈 펼침 방식. PATCH에서 생략하면 저장된 값을 유지하며 응답에는 항상 포함됩니다.',
    enum: [...SERIES_LAYOUTS],
    example: 'inline',
  })
  seriesLayout?: SeriesLayout;
}

class BlogAppearanceDto {
  @ApiProperty({ description: '글 카드 설정', type: PostCardAppearanceDto })
  postCard: PostCardAppearanceDto;
}

export class AppearanceDto {
  @ApiProperty({ description: '블로그 외관', type: BlogAppearanceDto })
  blog: BlogAppearanceDto;
}

function hasExactKeys<K extends string>(
  value: unknown,
  ...keys: K[]
): value is Record<K, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

export function isAppearance(value: unknown): value is AppearanceDto {
  if (!hasExactKeys(value, 'blog') || !hasExactKeys(value.blog, 'postCard'))
    return false;
  const card = value.blog.postCard;
  return (
    (hasExactKeys(card, 'badgeStyle', 'badgePosition') ||
      (hasExactKeys(card, 'badgeStyle', 'badgePosition', 'seriesLayout') &&
        SERIES_LAYOUTS.some((layout) => layout === card.seriesLayout))) &&
    BADGE_STYLES.some((style) => style === card.badgeStyle) &&
    BADGE_POSITIONS.some((position) => position === card.badgePosition)
  );
}
