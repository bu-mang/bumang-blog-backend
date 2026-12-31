import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, QueryFailedError, Repository } from 'typeorm';
import { UserGroupEntity } from './entities/user-group.entity';
import { UserGroupMembershipEntity } from './entities/user-group-membership.entity';
import { UserEntity } from 'src/users/entities/user.entity';
import { CreateUserGroupDto } from './dto/create-user-group.dto';
import { UpdateUserGroupDto } from './dto/update-user-group.dto';
import { referencesInlineGroup } from 'src/posts/util/maskContent';
import { resolveSlug } from 'src/common/util/slugify';

@Injectable()
export class UserGroupsService {
  constructor(
    @InjectRepository(UserGroupEntity)
    private readonly groupRepo: Repository<UserGroupEntity>,
    @InjectRepository(UserGroupMembershipEntity)
    private readonly membershipRepo: Repository<UserGroupMembershipEntity>,
  ) {}

  async findAll() {
    return this.groupRepo.find({
      order: { createdAt: 'ASC' },
      relations: ['memberships', 'memberships.user'],
    });
  }

  /**
   * 주어진 그룹 id들의 (id → name) 매핑을 반환.
   * post detail 응답에서 audience 라벨을 미리 풀어 내려보낼 때 사용.
   * - viewer가 user-groups 엔드포인트(OWNER 전용)에 접근할 수 없어도
   *   post 응답으로 그룹명을 받게 하기 위함.
   */
  async findNamesByIds(ids: number[]): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    const groups = await this.groupRepo.find({
      where: { id: In(ids) },
      select: ['id', 'name'],
    });
    const m = new Map<number, string>();
    for (const g of groups) m.set(g.id, g.name);
    return m;
  }

  async findOne(id: number) {
    const group = await this.groupRepo.findOne({
      where: { id },
      relations: ['memberships', 'memberships.user'],
    });
    if (!group) throw new NotFoundException(`Group ${id} not found`);
    return group;
  }

  async create(dto: CreateUserGroupDto) {
    // slug를 안 주면 이름에서 만든다 (분류 slug와 같은 규칙 — src/common/util/slugify.ts)
    const slug = resolveSlug(dto.name, dto.slug);
    const dup = await this.groupRepo.findOne({
      where: [{ name: dto.name }, { slug }],
    });
    if (dup) {
      throw new ConflictException(
        dup.name === dto.name ? 'name already in use' : 'slug already in use',
      );
    }
    const group = this.groupRepo.create({ ...dto, slug });
    return this.groupRepo.save(group);
  }

  async update(id: number, dto: UpdateUserGroupDto) {
    const group = await this.groupRepo.findOne({ where: { id } });
    if (!group) throw new NotFoundException(`Group ${id} not found`);

    if (dto.name && dto.name !== group.name) {
      const dup = await this.groupRepo.findOne({ where: { name: dto.name } });
      if (dup) throw new ConflictException('name already in use');
    }
    if (dto.slug && dto.slug !== group.slug) {
      const dup = await this.groupRepo.findOne({ where: { slug: dto.slug } });
      if (dup) throw new ConflictException('slug already in use');
    }

    // 이름을 고치는 동안 바뀐 활성 상태를 이전 값으로 덮어쓰지 않는다.
    if (Object.values(dto).some((value) => value !== undefined)) {
      await this.groupRepo.update(id, dto);
    }
    const updated = await this.groupRepo.findOneBy({ id });
    if (!updated) throw new NotFoundException('Group not found');
    return updated;
  }

  async remove(id: number) {
    const inUse = () =>
      new ConflictException(
        '글 또는 과거 판본에서 사용하는 그룹이에요. 삭제 대신 비활성화해 주세요.',
      );
    try {
      await this.groupRepo.manager.transaction(async (tx) => {
        // 발행 과정에서 그룹을 읽기 잠금하므로 새 연결과 삭제가 엇갈리지 않는다.
        const group = await tx.findOne(UserGroupEntity, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!group) throw new NotFoundException(`Group ${id} not found`);
        // 블록 연결은 FK RESTRICT가 보호한다. 문장 제한은 BlockNote JSON 안에 있다.
        const manuscripts: { content: string }[] = await tx.query(`
          SELECT content FROM post_revision WHERE content LIKE '%masked%' OR strpos(content, chr(92)||'u')>0
          UNION ALL
          SELECT content FROM post_entity WHERE content LIKE '%masked%' OR strpos(content, chr(92)||'u')>0
        `);
        if (
          manuscripts.some(({ content }) => referencesInlineGroup(content, id))
        )
          throw inUse();
        await tx.delete(UserGroupEntity, id);
      });
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        ['23001', '23503'].includes(error.driverError.code) &&
        error.driverError.constraint === 'FK_revision_block_group'
      )
        throw inUse();
      throw error;
    }
  }

  async addMember(groupId: number, userId: number) {
    return this.groupRepo.manager.transaction(async (tx) => {
      const group = await tx.findOne(UserGroupEntity, {
        where: { id: groupId },
        lock: { mode: 'pessimistic_read' },
      });
      if (!group) throw new NotFoundException(`Group ${groupId} not found`);
      if (!group.isActive)
        throw new ConflictException('비활성 그룹에는 멤버를 추가할 수 없어요.');
      if (!(await tx.existsBy(UserEntity, { id: userId })))
        throw new NotFoundException(`User ${userId} not found`);
      if (await tx.existsBy(UserGroupMembershipEntity, { groupId, userId }))
        throw new ConflictException('User is already a member');
      return tx.save(UserGroupMembershipEntity, { groupId, userId });
    });
  }

  async removeMember(groupId: number, userId: number) {
    const membership = await this.membershipRepo.findOne({
      where: { groupId, userId },
    });
    if (!membership) throw new NotFoundException('Membership not found');
    await this.membershipRepo.remove(membership);
  }

  /**
   * viewer가 속한 group id 집합. 마스킹 판정에 사용.
   * 비로그인은 빈 Set.
   */
  async getViewerGroupIds(
    userId: number | null | undefined,
  ): Promise<Set<number>> {
    if (!userId) return new Set();
    const memberships = await this.membershipRepo.find({
      where: { userId, group: { isActive: true } },
      select: ['groupId'],
    });
    return new Set(memberships.map((m) => m.groupId));
  }

  /**
   * 주어진 group id들이 모두 존재하는지 확인. 글 저장 시 검증용.
   */
  async assertGroupsExist(groupIds: number[]): Promise<void> {
    if (groupIds.length === 0) return;
    const found = await this.groupRepo.find({
      where: { id: In(groupIds) },
      select: ['id'],
    });
    if (found.length !== groupIds.length) {
      const missing = groupIds.filter((id) => !found.some((g) => g.id === id));
      throw new NotFoundException(`Groups not found: ${missing.join(', ')}`);
    }
  }
}
