import type { RolesEnum } from 'src/users/const/roles.const';
import type { PostEntity } from '../entities/post.entity';
import { effectiveVisibility } from './postVisibility';

type PostReference = Pick<PostEntity, 'id' | 'title' | 'readPermission'>;

export const LOCKED_POST_TITLE = '잠긴 글';

export const postReferenceSelect = {
  id: true,
  title: true,
  readPermission: true,
  postVisibility: true,
};

// 다른 리소스에 글을 포함할 때 엔티티를 그대로 보내면 원문도 함께 노출된다.
export function postReference(
  post: PostReference & Pick<PostEntity, 'postVisibility'>,
  viewerRole: RolesEnum | null,
): PostReference | null {
  const visibility = effectiveVisibility(post, viewerRole);
  if (!visibility.listed) return null;
  return {
    id: post.id,
    title: visibility.title ? post.title : LOCKED_POST_TITLE,
    readPermission: post.readPermission,
  };
}
