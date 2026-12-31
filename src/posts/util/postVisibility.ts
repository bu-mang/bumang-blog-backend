import { RolesEnum } from 'src/users/const/roles.const';

export const ACCESS_LEVELS = ['public', 'guest', 'member', 'host'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];
export const VISIBILITY_KEYS = [
  'listed',
  'title',
  'preview',
  'thumbnail',
  'tags',
  'category',
  'date',
  'views',
] as const;
export const POST_ACCESS_KEYS = [...VISIBILITY_KEYS, 'body'] as const;
export type PostAccess = Record<(typeof POST_ACCESS_KEYS)[number], AccessLevel>;
export type Visibility = Record<(typeof VISIBILITY_KEYS)[number], boolean>;
type AccessSource = { postAccess: PostAccess };

// TypeORM의 부분 조회에서는 임베디드 속성의 각 열을 명시해야 한다.
export const postAccessSelect = Object.fromEntries(
  POST_ACCESS_KEYS.map((key) => [key, true]),
) as Record<keyof PostAccess, true>;

export function isPostAccess(value: unknown): value is PostAccess {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === POST_ACCESS_KEYS.length &&
    POST_ACCESS_KEYS.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(value, key) &&
        ACCESS_LEVELS.includes(value[key]),
    )
  );
}

export function samePostAccess(left: PostAccess, right: PostAccess): boolean {
  return POST_ACCESS_KEYS.every((key) => left[key] === right[key]);
}

export function defaultPostAccess(permission: RolesEnum | null): PostAccess {
  const body = permission ?? 'public';
  const listed = body === RolesEnum.HOST ? 'host' : 'public';
  const title = body === RolesEnum.MEMBER ? 'member' : listed;
  return {
    listed,
    body,
    title,
    preview: title,
    thumbnail: listed,
    tags: listed,
    category: listed,
    date: listed,
    views: listed,
  };
}

export function allowedLevels(
  role: RolesEnum | null = null,
): readonly AccessLevel[] {
  const rank = ACCESS_LEVELS.indexOf(role ?? 'public');
  return ACCESS_LEVELS.slice(0, Math.max(rank, 0) + 1);
}

// 편집기에는 선택값을 보존하고 독자에게는 글 접근 하한을 반영한 등급을 준다.
export function bodyLevel({ postAccess }: AccessSource): AccessLevel {
  if (!isPostAccess(postAccess)) return 'host';
  return ACCESS_LEVELS.indexOf(postAccess.body) >
    ACCESS_LEVELS.indexOf(postAccess.listed)
    ? postAccess.body
    : postAccess.listed;
}

export function effectiveVisibility(
  { postAccess }: AccessSource,
  viewerRole: RolesEnum | null = null,
): Visibility {
  const allowed = allowedLevels(viewerRole);
  const listed =
    isPostAccess(postAccess) && allowed.includes(postAccess.listed);
  return Object.fromEntries(
    VISIBILITY_KEYS.map((key) => [
      key,
      listed && allowed.includes(postAccess[key]),
    ]),
  ) as Visibility;
}

/** 편집 원본·이력은 본문과 모든 항목을 볼 수 있는 등급에서만 열 수 있다. */
export function canReadFullPost(
  { postAccess }: AccessSource,
  role: RolesEnum | null,
): boolean {
  const allowed = allowedLevels(role);
  return (
    isPostAccess(postAccess) &&
    POST_ACCESS_KEYS.every((key) => allowed.includes(postAccess[key]))
  );
}

/** 목록·필터·집계·추천에서 글 접근과 각 항목 등급을 함께 검사한다. */
export function visiblePostWhere(
  alias: string,
  viewerRole: RolesEnum | null = null,
  field: keyof PostAccess = 'listed',
): string {
  if (
    !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(alias) ||
    !POST_ACCESS_KEYS.includes(field)
  )
    throw new Error('Invalid visibility filter');
  const allowed = allowedLevels(viewerRole)
    .map((level) => `'${level}'`)
    .join(', ');
  const visible = (key: keyof PostAccess) =>
    `"${alias}"."${key}Level" IN (${allowed})`;
  return field === 'listed'
    ? visible('listed')
    : `(${visible('listed')} AND ${visible(field)})`;
}
