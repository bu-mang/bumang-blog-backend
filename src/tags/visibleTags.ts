import type { Repository } from 'typeorm';
import { visiblePostWhere } from 'src/posts/util/postVisibility';
import { RolesEnum } from 'src/users/const/roles.const';
import type { TagsEntity } from './entities/tag.entity';

/** 태그 목록, 단건 조회, 필터 이름에 동일한 노출 기준을 적용한다. */
export function visibleTags(
  repo: Repository<TagsEntity>,
  viewerRole: RolesEnum | null,
) {
  const query = repo
    .createQueryBuilder('tag')
    .leftJoinAndSelect('tag.group', 'parent');
  if (viewerRole !== RolesEnum.HOST) {
    query
      .innerJoin(
        'tag.posts',
        'post',
        visiblePostWhere('post', viewerRole, 'tags'),
      )
      .distinct(true);
  }
  return query;
}
