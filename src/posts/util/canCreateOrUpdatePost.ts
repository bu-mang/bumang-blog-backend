import { RolesEnum } from 'src/users/const/roles.const';
import type { PostEntity } from '../entities/post.entity';
import { canReadFullPost } from './postVisibility';

// 소유권은 IsOwnerGuard에서 확인한다. 작성자라도 편집 원본 전체를 볼 수 있어야 한다.
export function canCreateOrUpdatePost(
  post: Pick<PostEntity, 'postAccess'>,
  userRole?: RolesEnum,
): boolean {
  return !!userRole && canReadFullPost(post, userRole);
}
