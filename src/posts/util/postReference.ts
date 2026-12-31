import type { RolesEnum } from 'src/users/const/roles.const';
import type { PostEntity } from '../entities/post.entity';
import { legacyReadPermission } from './postAccessInput';
import {
  AccessLevel,
  bodyLevel,
  effectiveVisibility,
  postAccessSelect,
  Visibility,
} from './postVisibility';

type PostReference = Pick<PostEntity, 'id' | 'title'> & {
  bodyLevel: AccessLevel;
  readPermission: RolesEnum | null;
};

export const LOCKED_POST_TITLE = '잠긴 글';

// 제목을 가린 글은 공개한 미리보기에 들어 있는 원제목도 같은 방식으로 가린다.
export function visiblePreview(
  post: Pick<PostEntity, 'title' | 'previewText'>,
  visible: Visibility,
): string {
  if (!visible.preview) return '열람 권한이 필요한 글입니다';
  return !visible.title && post.title && post.previewText
    ? post.previewText.replaceAll(post.title, LOCKED_POST_TITLE)
    : post.previewText;
}

export const postReferenceSelect = {
  id: true,
  title: true,
  postAccess: postAccessSelect,
};

// 다른 리소스에 글을 포함할 때 엔티티를 그대로 보내면 원문도 함께 노출된다.
export function postReference(
  post: Pick<PostEntity, 'id' | 'title' | 'postAccess'>,
  viewerRole: RolesEnum | null,
): PostReference | null {
  const visibility = effectiveVisibility(post, viewerRole);
  if (!visibility.listed) return null;
  const level = bodyLevel(post);
  return {
    id: post.id,
    title: visibility.title ? post.title : LOCKED_POST_TITLE,
    bodyLevel: level,
    readPermission: legacyReadPermission(level),
  };
}
