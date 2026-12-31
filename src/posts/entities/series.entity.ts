import { Check, Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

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
}
