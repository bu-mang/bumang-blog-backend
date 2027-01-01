import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import type { DraftDocument } from '../post-draft.schema';
import { PostDraftEntity } from './post-draft.entity';

// 자동 저장이나 발행은 체크포인트를 갱신하지 않는다. 원고 삭제 시에만 같이 삭제된다.
@Entity('post_draft_checkpoint')
@Index('IDX_checkpoint_draft_created', ['draftId', 'createdAt', 'id'])
@Check('CHK_checkpoint_version', 'version > 0 AND "schemaVersion" > 0')
@Check('CHK_checkpoint_document', `jsonb_typeof(document) = 'object'`)
export class PostDraftCheckpointEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_draft_checkpoint',
  })
  draftId: string;

  @ManyToOne(() => PostDraftEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'draftId',
    foreignKeyConstraintName: 'FK_checkpoint_draft',
  })
  draft: PostDraftEntity;

  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_draft_checkpoint',
  })
  id: string;

  @Column({ type: 'varchar', length: 100, nullable: true, update: false })
  label: string | null;

  @Column({ update: false })
  version: number;

  @Column({ update: false })
  schemaVersion: number;

  @Column({ type: 'jsonb', update: false })
  document: DraftDocument;

  @CreateDateColumn({ type: 'timestamptz', update: false })
  createdAt: Date;
}
