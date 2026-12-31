import { BadRequestException } from '@nestjs/common';
import { RolesEnum } from 'src/users/const/roles.const';
import { canReadPost } from './canReadPost';

const info = {
  listed: true,
  thumbnail: true,
  title: true,
  preview: true,
  tags: true,
  category: true,
  date: true,
  views: true,
};

export type Visibility = typeof info;
const fields = Object.keys(info) as (keyof Visibility)[];
const hidden = Object.fromEntries(
  fields.map((key) => [key, false]),
) as Visibility;
const presets = {
  info,
  masked: { ...info, title: false, preview: false },
  hidden,
};

export type PostVisibility = Visibility & {
  preset: keyof typeof presets | 'custom';
};
type VisibilitySource = {
  readPermission: RolesEnum | null;
  postVisibility: PostVisibility;
};

export function isPostVisibility(value: unknown): value is PostVisibility {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as PostVisibility;
  const preset = item.preset;
  if (!['info', 'masked', 'hidden', 'custom'].includes(preset)) return false;
  return (
    Object.keys(item).length === fields.length + 1 &&
    fields.every(
      (key) =>
        typeof item[key] === 'boolean' &&
        (preset === 'custom' || item[key] === presets[preset][key]),
    )
  );
}

/** 신규 발행 또는 권한 변경 시에만 새 기본값을 적용한다. */
export function normalizePostVisibility(
  permission: RolesEnum | null,
  input?: PostVisibility,
  existing?: VisibilitySource,
): PostVisibility {
  if (input !== undefined && !isPostVisibility(input)) {
    throw new BadRequestException('글 노출 설정을 확인하세요.');
  }
  if (permission === null) return { preset: 'info', ...info };
  if (input)
    return input.listed ? { ...input } : { preset: input.preset, ...hidden };
  if (existing && existing.readPermission === permission) {
    return isPostVisibility(existing.postVisibility)
      ? { ...existing.postVisibility }
      : { preset: 'hidden', ...hidden };
  }
  const preset =
    permission === RolesEnum.GUEST
      ? 'info'
      : permission === RolesEnum.MEMBER
        ? 'masked'
        : 'hidden';
  return { preset, ...presets[preset] };
}

export function effectiveVisibility(
  post: VisibilitySource,
  viewerRole: RolesEnum | null = null,
): Visibility {
  if (canReadPost(post.readPermission, viewerRole)) return { ...info };
  const settings = post.postVisibility;
  if (!isPostVisibility(settings) || !settings.listed) return { ...hidden };
  return Object.fromEntries(
    fields.map((field) => [field, settings[field]]),
  ) as Visibility;
}

/** 페이지네이션·집계·추천 점수에서 공통으로 쓰는 SQL. 외부 입력을 SQL에 넣지 않는다. */
export function visiblePostWhere(
  alias: string,
  viewerRole: RolesEnum | null = null,
  field?: 'tags' | 'category',
): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(alias))
    throw new Error('Invalid SQL alias');
  const permission = `"${alias}"."readPermission"`;
  const roles = Object.values(RolesEnum).filter((r) =>
    canReadPost(r, viewerRole),
  );
  const allowed = [`${permission} IS NULL`];
  if (roles.length) {
    allowed.push(`${permission} IN ('${roles.join("', '")}')`);
  }
  const filter =
    field === 'tags'
      ? '{"listed":true,"tags":true}'
      : field === 'category'
        ? '{"listed":true,"category":true}'
        : '{"listed":true}';
  allowed.push(`"${alias}"."postVisibility" @> '${filter}'::jsonb`);
  return `(${allowed.join(' OR ')})`;
}
