import { Check, Column, Entity, PrimaryColumn } from 'typeorm';
import {
  BADGE_POSITIONS,
  BADGE_STYLES,
  BadgePosition,
  BadgeStyle,
  SERIES_LAYOUTS,
  SeriesLayout,
} from '../const/badge.const';

@Entity('appearance')
@Check('CHK_appearance_singleton', 'id = 1')
@Check(
  'CHK_appearance_style',
  `"badgeStyle" IN ('${BADGE_STYLES.join("','")}')`,
)
@Check(
  'CHK_appearance_position',
  `"badgePosition" IN ('${BADGE_POSITIONS.join("','")}')`,
)
@Check(
  'CHK_appearance_series_layout',
  `"seriesLayout" IN ('${SERIES_LAYOUTS.join("','")}')`,
)
export class AppearanceEntity {
  @PrimaryColumn({
    type: 'smallint',
    primaryKeyConstraintName: 'PK_appearance',
  })
  id: number;

  @Column({ type: 'varchar', default: 'NOTCH' })
  badgeStyle: BadgeStyle;

  @Column({ type: 'varchar', default: 'TOP_RIGHT' })
  badgePosition: BadgePosition;

  @Column({ type: 'varchar', default: 'inline' })
  seriesLayout: SeriesLayout;
}
