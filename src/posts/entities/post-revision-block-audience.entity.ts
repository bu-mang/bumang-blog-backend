import {
  Check,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { UserGroupEntity } from 'src/user-groups/entities/user-group.entity';
import { PostRevisionEntity } from './post-revision.entity';

// 현재 글도 해당 이력을 통해서만 블록별 그룹을 읽는다. 그룹 삭제로 제한이 풀려서는 안 된다.
@Entity('post_revision_block_audience')
@Index('IDX_revision_block_group', ['groupId'])
@Check('CHK_revision_block_id', 'length("blockId") > 0')
export class PostRevisionBlockAudienceEntity {
  @PrimaryColumn({
    type: 'integer',
    primaryKeyConstraintName: 'PK_revision_block_audience',
  })
  revisionId: number;

  @PrimaryColumn({
    type: 'text',
    primaryKeyConstraintName: 'PK_revision_block_audience',
  })
  blockId: string;

  @PrimaryColumn({
    type: 'integer',
    primaryKeyConstraintName: 'PK_revision_block_audience',
  })
  groupId: number;

  @ManyToOne(() => PostRevisionEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({
    name: 'revisionId',
    foreignKeyConstraintName: 'FK_revision_block_revision',
  })
  revision: PostRevisionEntity;

  @ManyToOne(() => UserGroupEntity, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({
    name: 'groupId',
    foreignKeyConstraintName: 'FK_revision_block_group',
  })
  group: UserGroupEntity;
}
