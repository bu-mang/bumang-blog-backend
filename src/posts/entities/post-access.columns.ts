import { Column } from 'typeorm';
import { ACCESS_LEVELS, AccessLevel, PostAccess } from '../util/postVisibility';

// 현재 글과 판본 모두 같은 DB enum과 물리 컬럼명을 사용한다.
function level(key: keyof PostAccess) {
  return Column({
    name: `${key}Level`,
    type: 'enum',
    enum: [...ACCESS_LEVELS],
    enumName: 'access_level',
    nullable: false,
  });
}

export class PostAccessColumns implements PostAccess {
  @level('listed')
  listed: AccessLevel;

  @level('body')
  body: AccessLevel;

  @level('title')
  title: AccessLevel;

  @level('preview')
  preview: AccessLevel;

  @level('thumbnail')
  thumbnail: AccessLevel;

  @level('tags')
  tags: AccessLevel;

  @level('category')
  category: AccessLevel;

  @level('date')
  date: AccessLevel;

  @level('views')
  views: AccessLevel;
}
