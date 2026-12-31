import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { RolesEnum } from 'src/users/const/roles.const';
import type { PostVisibility } from '../util/postVisibility';
import { PostEntity } from './post.entity';

export const EDIT_SOURCES = [
  'unknown',
  'manual',
  'ai_assisted',
  'ai_generated',
] as const;
export type EditSource = (typeof EDIT_SOURCES)[number];

/** 한 번 반영한 원고는 유지하고 독자에게 보여줄 판본만 나중에 지정한다. */
@Entity('post_revision')
@Unique('UQ_revision_post_no', ['postId', 'revisionNo'])
@Index('UQ_revision_public_edition', ['postId', 'editionNo'], {
  unique: true,
  where: '"isPublic"',
})
@Check(
  'CHK_revision_numbers',
  '"revisionNo" >= "editionNo" AND "editionNo" > 0',
)
@Check(
  'CHK_revision_source',
  `"editSource" IN ('unknown','manual','ai_assisted','ai_generated')`,
)
export class PostRevisionEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  postId: number;

  @ManyToOne(() => PostEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'postId', foreignKeyConstraintName: 'FK_revision_post' })
  post: PostEntity;

  @Column()
  revisionNo: number;

  @Column()
  editionNo: number;

  @Column()
  title: string;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'text', nullable: true })
  previewText: string | null;

  @Column({ type: 'varchar', nullable: true })
  thumbnailUrl: string | null;

  @Column({ type: 'jsonb' })
  blockAudienceMap: Record<string, number[]>;

  @Column({ type: 'varchar', nullable: true })
  readPermission: RolesEnum | null;

  @Column({ type: 'jsonb' })
  postVisibility: PostVisibility;

  @Column({ type: 'int', nullable: true })
  categoryId: number | null;

  @Column({ type: 'integer', array: true, default: '{}' })
  tagIds: number[];

  @Column({ type: 'varchar', length: 500, nullable: true })
  changeNote: string | null;

  @Column({ type: 'varchar', default: 'unknown' })
  editSource: EditSource;

  @Column({ type: 'text', array: true, default: '{}' })
  agents: string[];

  @Column({ type: 'int', nullable: true })
  restoredFromId: number | null;

  @ManyToOne(() => PostRevisionEntity, { nullable: true })
  @JoinColumn({
    name: 'restoredFromId',
    foreignKeyConstraintName: 'FK_revision_restored_from',
  })
  restoredFrom: PostRevisionEntity | null;

  @Column({ type: 'int', nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;

  @Column({ default: false })
  isPublic: boolean;

  @Column({ default: false })
  isBaseline: boolean;
}
