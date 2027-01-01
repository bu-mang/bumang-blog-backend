import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { UserEntity } from 'src/users/entities/user.entity';
import { PostEntity } from './post.entity';
import type { DraftDocument } from '../post-draft.schema';

@Entity('post_draft')
@Index('IDX_draft_author_updated', ['authorId', 'updatedAt', 'id'], {
  where: '"publishedPostId" IS NULL',
})
@Check('CHK_draft_version', 'version > 0 AND "schemaVersion" > 0')
@Check('CHK_draft_document', `jsonb_typeof(document) = 'object'`)
export class PostDraftEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'PK_post_draft' })
  id: string;

  @Column()
  authorId: number;

  @ManyToOne(() => UserEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'authorId', foreignKeyConstraintName: 'FK_draft_author' })
  author: UserEntity;

  @Column()
  schemaVersion: number;

  @Column({ type: 'jsonb' })
  document: DraftDocument;

  @Column()
  version: number;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  // 입력 문서는 발행 뒤에도 그대로 둔다. 재시도 응답에는 발행 결과만 쓴다.
  @Column({ type: 'int', nullable: true })
  publishedPostId: number | null;

  @ManyToOne(() => PostEntity, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'publishedPostId',
    foreignKeyConstraintName: 'FK_draft_published_post',
  })
  publishedPost: PostEntity | null;
}
