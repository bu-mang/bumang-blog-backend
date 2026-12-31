import type { RolesEnum } from 'src/users/const/roles.const';
import type { PostEntity } from '../entities/post.entity';
import { canReadPost } from './canReadPost';

type PostReference = Pick<PostEntity, 'id' | 'title' | 'readPermission'>;

export const LOCKED_POST_TITLE = '잠긴 글';

export const postReferenceSelect = {
  id: true,
  title: true,
  readPermission: true,
};

// 다른 리소스에 글을 포함할 때 엔티티를 그대로 보내면 원문도 함께 노출된다.
export function postReference(
  post: PostReference,
  viewerRole: RolesEnum | null,
): PostReference {
  return {
    id: post.id,
    title: canReadPost(post.readPermission, viewerRole)
      ? post.title
      : LOCKED_POST_TITLE,
    readPermission: post.readPermission,
  };
}
