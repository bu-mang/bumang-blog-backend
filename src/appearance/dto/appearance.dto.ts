import { ApiProperty } from '@nestjs/swagger';
import {
  BADGE_POSITIONS,
  BADGE_STYLES,
  BadgePosition,
  BadgeStyle,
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
    hasExactKeys(card, 'badgeStyle', 'badgePosition') &&
    BADGE_STYLES.some((style) => style === card.badgeStyle) &&
    BADGE_POSITIONS.some((position) => position === card.badgePosition)
  );
}
