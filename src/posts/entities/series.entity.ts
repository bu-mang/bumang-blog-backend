import {
  Check,
  Column,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  VirtualColumn,
} from 'typeorm';

@Entity()
@Unique('UQ_series_slug', ['slug'])
@Check('CHK_series_slug', `slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`)
@Check('CHK_series_title', `title ~ '[^[:space:]]'`)
export class SeriesEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 80 })
  slug: string;

  @Column({ length: 120 })
  title: string;

  // 페이지 및 태그 필터에 관계없이 같은 SELECT에서 전체 활성 편수를 읽는다.
  @VirtualColumn({
    type: 'int',
    query: (alias) =>
      `SELECT count(*)::int FROM post_entity ep WHERE ep."seriesId" = ${alias}.id AND ep."deletedAt" IS NULL`,
  })
  episodeCount: number;
}
