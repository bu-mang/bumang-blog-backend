import type { RolesEnum } from 'src/users/const/roles.const';
import {
  allowedLevels,
  bodyLevel,
  isPostAccess,
  PostAccess,
} from './postVisibility';

export function canReadPost(
  post: { postAccess: PostAccess },
  userRole: RolesEnum | null = null,
): boolean {
  return (
    isPostAccess(post.postAccess) &&
    allowedLevels(userRole).includes(bodyLevel(post))
  );
}
