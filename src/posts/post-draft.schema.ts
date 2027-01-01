import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { RolesEnum } from 'src/users/const/roles.const';
import { CreatePostDto } from './dto/create-post.dto';
import { DRAFT_STATUSES, DraftStatus } from './const/draft-status.const';
import { UpdatePostDto } from './dto/update-post.dto';
import { EDIT_SOURCES } from './entities/post-revision.entity';
import {
  defaultPostAccess,
  isPostAccess,
  PostAccess,
} from './util/postVisibility';

export const DRAFT_SCHEMA_VERSION = 1;

// 구형 권한 입력과 요청 시점에만 필요한 값은 원고에 보관하지 않는다.
export type DraftDocument = Omit<
  CreatePostDto,
  | 'readPermission'
  | 'postVisibility'
  | 'clientRequestId'
  | 'restoreReviewed'
  | 'categoryId'
> & {
  draftStatus: DraftStatus | null;
  categoryId: number | null;
  groupId: number | null;
  postAccess: PostAccess;
  blockAudienceMap: Record<string, number[]>;
  postId: number | null;
  editVersion: number | null;
  restoredFromNo?: number;
  customPreview?: boolean;
  agentNames?: string;
};

export function isId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 2147483647
  );
}
const nullableId = (value: unknown) => value === null || isId(value);
const ids = (value: unknown) => Array.isArray(value) && value.every(isId);
const string = (value: unknown) => typeof value === 'string';
const bool = (value: unknown) => typeof value === 'boolean';
const object = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// 이 키들은 class-transformer가 버릴 수 있어 블록 권한이 조용히 사라진다.
function safeKey(key: string) {
  return !!key && !['constructor', '__proto__', 'prototype'].includes(key);
}

function blocks(content: unknown): unknown[] {
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // 파서의 오류 메시지에는 비공개 본문 일부가 들어갈 수 있다.
    }
  }
  throw new BadRequestException(
    '본문은 블록 배열을 담은 JSON 문자열이어야 합니다.',
  );
}

// 작성 중에는 빈 블록·미완성 시리즈를 허용한다. 발행 때는 빈 문단만 있는 글을 거른다.
function checkContent(content: unknown, publishing = false) {
  const pending = blocks(content);
  let hasContent = false;
  while (pending.length) {
    const block = pending.pop() as Record<string, unknown>;
    if (
      !object(block) ||
      typeof block.type !== 'string' ||
      !block.type.trim() ||
      (block.id !== undefined &&
        (typeof block.id !== 'string' || !safeKey(block.id)))
    )
      throw new BadRequestException('본문 블록 형식을 확인하세요.');
    if (block.children !== undefined) {
      if (!Array.isArray(block.children))
        throw new BadRequestException('하위 블록 형식을 확인하세요.');
      for (const child of block.children) pending.push(child);
    }
    if (!publishing || hasContent) continue;
    const nodes: unknown[] = [block.content, block.props?.['url']];
    while (nodes.length && !hasContent) {
      const node = nodes.pop();
      if (typeof node === 'string') hasContent = !!node.trim();
      else if (Array.isArray(node)) {
        for (const part of node) nodes.push(part);
      } else if (node && typeof node === 'object') {
        for (const key of ['text', 'content', 'rows', 'cells'])
          nodes.push(node[key]);
      }
    }
  }
  if (publishing && !hasContent)
    throw new BadRequestException('본문을 입력하세요.');
  return true;
}

// DTO에 필드가 추가되면 필수 여부와 초깃값을 명시할 때까지 타입 검사가 실패한다.
type DraftFields = {
  [K in keyof DraftDocument]-?: {
    valid: (value: unknown, publishing: boolean) => boolean;
  } & (Record<never, never> extends Pick<DraftDocument, K>
    ? { initial?: never }
    : { initial: (role: RolesEnum) => DraftDocument[K] }) &
    (K extends keyof CreatePostDto
      ? { editorOnly?: never }
      : { editorOnly: true });
};

const fields: DraftFields = {
  draftStatus: {
    initial: () => null,
    valid: (value) =>
      value === null || DRAFT_STATUSES.some((status) => status === value),
  },
  title: { initial: () => '', valid: string },
  content: { initial: () => '[]', valid: checkContent },
  previewText: { initial: () => '', valid: string },
  thumbnailUrl: { valid: (value) => value === null || string(value) },
  categoryId: { initial: () => null, valid: nullableId },
  groupId: { initial: () => null, valid: nullableId, editorOnly: true },
  tagIds: { initial: () => [], valid: ids },
  postAccess: {
    initial: (role) =>
      defaultPostAccess(role === RolesEnum.GUEST ? role : null),
    valid: isPostAccess,
  },
  blockAudienceMap: {
    initial: () => ({}),
    valid: (value) =>
      object(value) &&
      Object.entries(value).every(
        ([key, groups]) => safeKey(key) && ids(groups),
      ),
  },
  postId: { initial: () => null, valid: nullableId, editorOnly: true },
  editVersion: { initial: () => null, valid: nullableId, editorOnly: true },
  editSource: {
    valid: (value) => EDIT_SOURCES.some((source) => source === value),
  },
  agents: { valid: (value) => Array.isArray(value) && value.every(string) },
  changeNote: { valid: string },
  newEdition: { valid: bool },
  restoredFromId: { valid: isId },
  restoredFromNo: { valid: isId, editorOnly: true },
  seriesSlug: { valid: (value) => value === null || string(value) },
  seriesTitle: { valid: string },
  seriesOrder: {
    valid: (value) =>
      Array.isArray(value) && value.every((id) => id === 0 || isId(id)),
  },
  seriesBaseOrder: { valid: ids },
  customPreview: { valid: bool, editorOnly: true },
  agentNames: { valid: string, editorOnly: true },
};

export function draftSchema(authorId: number, role: RolesEnum) {
  const defaults = Object.fromEntries(
    Object.entries(fields)
      .filter(([, field]) => 'initial' in field)
      .map(([key, field]) => [key, field.initial(role)]),
  );
  checkDocument(defaults);
  return {
    authorId,
    schemaVersion: DRAFT_SCHEMA_VERSION,
    fields: Object.keys(fields),
    defaults,
    autosave: { localDebounceMs: 3000, serverIntervalMs: 300000 },
  };
}

export function checkDocument(
  input: unknown,
  publishing = false,
): asserts input is DraftDocument {
  if (
    !object(input) ||
    Object.keys(input).some(
      (key) => !Object.prototype.hasOwnProperty.call(fields, key),
    )
  )
    throw new BadRequestException(
      '원고 형식이 바뀌었습니다. 편집기를 다시 열어 주세요.',
    );
  for (const [key, field] of Object.entries(fields)) {
    if (
      Object.prototype.hasOwnProperty.call(input, key)
        ? !field.valid(input[key], publishing)
        : 'initial' in field
    )
      throw new BadRequestException(`원고의 ${key} 항목을 확인하세요.`);
  }
  const { postId, editVersion } = input as DraftDocument;
  if ((postId === null) !== (editVersion === null))
    throw new BadRequestException('편집할 글과 편집 버전을 확인하세요.');
}

export function publicationInput(
  document: DraftDocument,
  restoreReviewed?: boolean,
) {
  checkDocument(document, true);
  const { postId, editVersion, title, categoryId } = document;
  if (!title.trim() || !categoryId)
    throw new BadRequestException('제목과 카테고리를 입력하세요.');
  const body = Object.fromEntries(
    Object.entries(document).filter(([key]) => !fields[key].editorOnly),
  );
  const dto =
    postId === null
      ? plainToInstance(CreatePostDto, { ...body, restoreReviewed })
      : plainToInstance(UpdatePostDto, {
          ...body,
          editVersion,
          restoreReviewed,
        });
  const errors = validateSync(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  if (errors.length)
    throw new BadRequestException(
      `발행할 원고의 ${errors[0].property} 항목을 확인하세요.`,
    );
  return dto;
}
