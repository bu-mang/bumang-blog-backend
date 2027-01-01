// 글에 선택해서 붙이는 배지다. 저장·발행 여부나 열람 권한을 나타내지 않는다.
export const DRAFT_STATUSES = ['DRAFT', 'READY', 'PUBLISHED'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];
