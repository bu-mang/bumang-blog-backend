export const BADGE_STYLES = ['COMBINED', 'NOTCH'] as const;
export const BADGE_POSITIONS = [
  'TOP_LEFT',
  'TOP_CENTER',
  'TOP_RIGHT',
  'BOTTOM_LEFT',
  'BOTTOM_CENTER',
  'BOTTOM_RIGHT',
] as const;
export const SERIES_LAYOUTS = ['inline', 'accordion'] as const;

export type BadgeStyle = (typeof BADGE_STYLES)[number];
export type BadgePosition = (typeof BADGE_POSITIONS)[number];
export type SeriesLayout = (typeof SERIES_LAYOUTS)[number];
