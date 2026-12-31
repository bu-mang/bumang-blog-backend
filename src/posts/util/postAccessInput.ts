import { BadRequestException, ConflictException } from '@nestjs/common';
import { RolesEnum } from 'src/users/const/roles.const';
import {
  ACCESS_LEVELS,
  AccessLevel,
  defaultPostAccess,
  isPostAccess,
  POST_ACCESS_KEYS,
  PostAccess,
  VISIBILITY_KEYS,
  Visibility,
} from './postVisibility';

// 이전 API 표현은 요청을 해석하는 시점에만 사용하고 엔티티에는 저장하지 않는다.
type Flags = Visibility & { preset: 'info' | 'masked' | 'hidden' | 'custom' };
export type LegacyVisibility =
  | Flags
  | ({ version: 2 } & Omit<PostAccess, 'body'>);
type AccessInput = {
  postAccess?: PostAccess;
  readPermission?: RolesEnum | null;
  postVisibility?: LegacyVisibility;
};

export function legacyReadPermission(level: AccessLevel): RolesEnum | null {
  return level === 'public' ? null : (level as RolesEnum);
}

export function isLegacyVisibility(input: unknown): input is LegacyVisibility {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const value = input as LegacyVisibility;
  if (Object.keys(value).length !== VISIBILITY_KEYS.length + 1) return false;
  if ('version' in value) {
    return (
      value.version === 2 &&
      VISIBILITY_KEYS.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(value, key) &&
          ACCESS_LEVELS.includes(value[key]),
      )
    );
  }
  const { preset } = value;
  if (!['info', 'masked', 'hidden', 'custom'].includes(preset)) return false;
  return VISIBILITY_KEYS.every((key) => {
    if (
      !Object.prototype.hasOwnProperty.call(value, key) ||
      typeof value[key] !== 'boolean'
    )
      return false;
    if (preset === 'custom') return true;
    const visible =
      preset !== 'hidden' &&
      !(preset === 'masked' && (key === 'title' || key === 'preview'));
    return value[key] === visible;
  });
}

function supportsBooleanVisibility(access: PostAccess): boolean {
  // 구형 편집기는 본문과 전체 공개 사이만 표현하고 목록을 숨기면 모든 항목이 본문을 따른다.
  return VISIBILITY_KEYS.every(
    (key) =>
      access[key] === access.body ||
      (access.listed === 'public' && access[key] === 'public'),
  );
}

export function resolvePostAccess(
  input: AccessInput,
  existing?: PostAccess,
): PostAccess {
  const { postAccess, readPermission, postVisibility } = input;
  if (postAccess !== undefined) {
    if (
      readPermission !== undefined ||
      postVisibility !== undefined ||
      !isPostAccess(postAccess)
    ) {
      throw new BadRequestException(
        '권한 9개를 postAccess 한 곳에만 지정하세요.',
      );
    }
    return { ...postAccess };
  }
  if (
    readPermission != null &&
    !Object.values(RolesEnum).includes(readPermission)
  ) {
    throw new BadRequestException('본문 읽기 권한을 확인하세요.');
  }
  const body =
    readPermission === undefined
      ? (existing?.body ?? 'public')
      : (readPermission ?? 'public');
  if (postVisibility === undefined) {
    return existing
      ? { ...existing, body }
      : defaultPostAccess(readPermission ?? null);
  }
  if (!isLegacyVisibility(postVisibility))
    throw new BadRequestException('글 노출 설정을 확인하세요.');
  const result = defaultPostAccess(null);
  result.body = body;
  for (const key of VISIBILITY_KEYS) {
    if ('version' in postVisibility) result[key] = postVisibility[key];
    else if (!postVisibility.listed || !postVisibility[key]) result[key] = body;
  }

  // 새 응답을 모르는 편집기가 기본값으로 덮어 써서 제한을 풀지 못하게 한다.
  if (
    existing &&
    ((!('version' in postVisibility) && !supportsBooleanVisibility(existing)) ||
      POST_ACCESS_KEYS.some(
        (key) =>
          ACCESS_LEVELS.indexOf(result[key]) <
          ACCESS_LEVELS.indexOf(existing[key]),
      ))
  ) {
    throw new ConflictException(
      '구형 편집기로 변경할 수 없는 권한이 있습니다. 편집기를 새로 불러오세요.',
    );
  }
  return result;
}
