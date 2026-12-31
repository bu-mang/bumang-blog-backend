import {
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { UserGroupMembershipEntity } from './user-group-membership.entity';

@Entity()
export class UserGroupEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 30, unique: true })
  name: string;

  @Column({ length: 50, unique: true })
  slug: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ length: 20, nullable: true })
  color: string | null;

  // 비활성화해도 기존 원고의 제한과 멤버십은 보존한다.
  @Column({ default: true })
  isActive: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @OneToMany(
    () => UserGroupMembershipEntity,
    (membership) => membership.group,
    { cascade: true },
  )
  memberships: UserGroupMembershipEntity[];
}
