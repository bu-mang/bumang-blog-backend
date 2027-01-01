import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { DataSource, EntityManager } from 'typeorm';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { UserEntity } from 'src/users/entities/user.entity';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostDraftEntity } from './entities/post-draft.entity';
import { PostDraftCheckpointEntity } from './entities/post-draft-checkpoint.entity';
import { PostEntity } from './entities/post.entity';
import {
  checkDocument,
  DRAFT_SCHEMA_VERSION,
  isId,
  publicationInput,
} from './post-draft.schema';
import type {
  CreateCheckpointDto,
  PublishDraftDto,
  SaveDraftDto,
} from './post-drafts.controller';
import { PostsService } from './posts.service';
import { canReadFullPost, POST_ACCESS_KEYS } from './util/postVisibility';

function author(user: CurrentUserDto) {
  // TypeORM은 undefined인 조건을 생략하므로 작성자 없는 조회는 시작하지 않는다.
  if (!Number.isSafeInteger(user?.userId) || user.userId < 1)
    throw new UnauthorizedException();
  return user.userId;
}

function summary(row: PostDraftEntity) {
  const { id, document, publishedPostId, version, updatedAt, schemaVersion } =
    row;
  return {
    id,
    draftStatus: document.draftStatus,
    title: document.title,
    postId: document.postId,
    publishedPostId: publishedPostId ?? null,
    version,
    updatedAt,
    schemaVersion,
  };
}

function conflict() {
  return new ConflictException(
    '원고가 변경되었거나 이미 발행됐습니다. 다시 불러오세요.',
  );
}

function checkpointSummary(row: PostDraftCheckpointEntity) {
  const { id, label, createdAt, version, schemaVersion, document } = row;
  return {
    id,
    label,
    createdAt,
    version,
    schemaVersion,
    title: document.title,
  };
}

// 요청의 응답만 유실되었다면 직전 저장 내용을 확인한 뒤 그대로 응답한다.
function isSaveRetry(row: PostDraftEntity, input: SaveDraftDto) {
  return (
    row.publishedPostId === null &&
    row.schemaVersion === input.schemaVersion &&
    row.version === input.version + 1 &&
    isDeepStrictEqual(row.document, input.document)
  );
}

function checkVersion(row: PostDraftEntity, version: number) {
  if (
    row.schemaVersion !== DRAFT_SCHEMA_VERSION ||
    row.version !== version ||
    row.publishedPostId !== null
  )
    throw conflict();
}

@Injectable()
export class PostDraftsService {
  constructor(
    private readonly db: DataSource,
    private readonly posts: PostsService,
  ) {}

  private active(tx: EntityManager, authorId: number) {
    return tx
      .createQueryBuilder(PostDraftEntity, 'd')
      .where('d.authorId = :authorId', { authorId })
      .andWhere('d.publishedPostId IS NULL')
      .orderBy('d.updatedAt', 'DESC')
      .addOrderBy('d.id', 'DESC');
  }

  list(user: CurrentUserDto) {
    return this.active(this.db.manager, author(user))
      .select('d.id', 'id')
      .addSelect(`d.document->>'draftStatus'`, 'draftStatus')
      .addSelect('d.publishedPostId', 'publishedPostId')
      .addSelect(`d.document->>'title'`, 'title')
      .addSelect(`(d.document->>'postId')::int`, 'postId')
      .addSelect('d.version', 'version')
      .addSelect('d.updatedAt', 'updatedAt')
      .addSelect('d.schemaVersion', 'schemaVersion')
      .getRawMany<ReturnType<typeof summary>>();
  }

  private editing(
    tx: EntityManager,
    authorId: number,
    postId: number,
    editVersion: number,
  ) {
    return this.active(tx, authorId).andWhere(
      'd.document @> CAST(:target AS jsonb)',
      { target: JSON.stringify({ postId, editVersion }) },
    );
  }

  async current(user: CurrentUserDto, postId: number, editVersion: number) {
    if (!isId(postId) || !isId(editVersion))
      throw new BadRequestException('글 번호와 편집 버전을 확인하세요.');
    const row = await this.editing(
      this.db.manager,
      author(user),
      postId,
      editVersion,
    )
      .limit(1)
      .getOne();
    return { draft: row ? { ...summary(row), document: row.document } : null };
  }

  private async own(user: CurrentUserDto, id: string, tx?: EntityManager) {
    const row = await (tx ?? this.db.manager).findOne(PostDraftEntity, {
      where: { authorId: author(user), id },
      ...(tx ? { lock: { mode: 'pessimistic_write' } as const } : {}),
    });
    if (!row) throw new NotFoundException();
    return row;
  }

  async get(user: CurrentUserDto, id: string) {
    const row = await this.own(user, id);
    return { ...summary(row), document: row.document };
  }

  private async currentUser(tx: EntityManager, user: CurrentUserDto) {
    // JWT가 발급된 뒤 강등되었거나 탈퇴한 경우에도 예전 권한을 쓰지 않는다.
    const account = await tx.findOne(UserEntity, {
      where: { id: author(user) },
      select: { id: true, role: true },
      lock: { mode: 'pessimistic_read' },
    });
    if (!account) throw new UnauthorizedException();
    return { ...user, role: account.role };
  }

  save(user: CurrentUserDto, id: string, input: SaveDraftDto) {
    return this.db.transaction(async (tx) => {
      const { schemaVersion, document, version, authorId } = input;
      if (authorId !== author(user))
        throw new ForbiddenException('편집을 시작한 계정으로 로그인하세요.');
      if (schemaVersion !== DRAFT_SCHEMA_VERSION) throw conflict();
      checkDocument(document);
      const actor = await this.currentUser(tx, user);
      let alreadyEditing = false;
      if (document.postId !== null) {
        const { postId, editVersion } = document;
        const post = tx
          .createQueryBuilder(PostEntity, 'p')
          .select([
            'p.id',
            ...POST_ACCESS_KEYS.map((key) => `p.postAccess.${key}`),
          ])
          .where('p.id = :postId AND p."authorId" = :authorId', {
            postId,
            authorId,
          });
        // 원고가 아직 없는 두 탭도 같은 글을 먼저 잠근다. 다음 SELECT에서
        // 앞선 트랜잭션이 저장한 원고를 확인하고 평소 재저장은 원고만 잠근다.
        if (version === 0) post.setLock('pessimistic_write');
        const target = await post.getOne();
        if (!target || !canReadFullPost(target, actor.role))
          throw new NotFoundException();
        if (version === 0 && input.asCopy !== true)
          alreadyEditing = await this.editing(
            tx,
            authorId,
            postId,
            editVersion,
          ).getExists();
      }
      const drafts = tx.getRepository(PostDraftEntity);
      if (version === 0) {
        if (!alreadyEditing) {
          const row = drafts.create({
            id,
            schemaVersion,
            authorId,
            document,
            version: 1,
          });
          // 같은 UUID가 동시에 들어와도 기존 행에 쓰지 않는다. 충돌 시 아래에서
          // 작성자와 버전, 원고 전체를 다시 대조한다.
          const inserted = await drafts
            .createQueryBuilder()
            .insert()
            .values(row)
            .orIgnore()
            .execute();
          if (inserted.raw.length) return summary(row);
        }
        const previous = await drafts.findOneBy({ id, authorId });
        if (previous && isSaveRetry(previous, input)) return summary(previous);
        if (alreadyEditing)
          throw new ConflictException(
            '이 글에 저장한 원고가 있습니다. 최근 원고를 다시 불러오세요.',
          );
        throw conflict();
      }
      const row = await this.own(user, id, tx);
      if (isSaveRetry(row, input)) return summary(row);
      checkVersion(row, version);
      if (
        row.document.postId !== document.postId ||
        row.document.editVersion !== document.editVersion
      )
        throw conflict();
      if (isDeepStrictEqual(row.document, document)) return summary(row);
      row.document = document;
      row.version++;
      return summary(await drafts.save(row));
    });
  }

  remove(user: CurrentUserDto, id: string, version: number) {
    return this.db.transaction(async (tx) => {
      const row = await this.own(user, id, tx);
      checkVersion(row, version);
      await tx.delete(PostDraftEntity, { id, authorId: row.authorId });
    });
  }

  createCheckpoint(
    user: CurrentUserDto,
    draftId: string,
    input: CreateCheckpointDto,
  ) {
    return this.db.transaction(async (tx) => {
      // 자동 저장·삭제·발행과 같은 원고 잠금을 쓴다. 이 시점에 보관할 버전이 달라졌으면 중단한다.
      const draft = await this.own(user, draftId, tx);
      const checkpoints = tx.getRepository(PostDraftCheckpointEntity);
      const { checkpointId: id, version } = input;
      const label = input.label?.trim() || null;
      const previous = await checkpoints.findOneBy({ draftId, id });
      if (previous) {
        if (previous.version !== version || previous.label !== label)
          throw new ConflictException(
            '이미 다른 체크포인트에 사용한 ID입니다.',
          );
        return checkpointSummary(previous);
      }
      checkVersion(draft, version);
      const row = checkpoints.create({
        draftId,
        id,
        version,
        label,
        schemaVersion: draft.schemaVersion,
        document: draft.document,
      });
      await checkpoints.insert(row);
      return checkpointSummary(row);
    });
  }

  async checkpoints(user: CurrentUserDto, draftId: string) {
    // 글자 수가 긴 원고도 목록에는 제목만 가져온다. 빈 목록과 타인 원고를 구별한다.
    const rows = await this.db
      .createQueryBuilder(PostDraftEntity, 'd')
      .leftJoin(PostDraftCheckpointEntity, 'c', 'c.draftId = d.id')
      .where('d.id = :draftId AND d.authorId = :authorId', {
        draftId,
        authorId: author(user),
      })
      .select('c.id', 'id')
      .addSelect('c.label', 'label')
      .addSelect(`c.document->>'title'`, 'title')
      .addSelect('c.createdAt', 'createdAt')
      .addSelect('c.version', 'version')
      .addSelect('c.schemaVersion', 'schemaVersion')
      .orderBy('c.createdAt', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .getRawMany<ReturnType<typeof checkpointSummary>>();
    if (!rows.length) throw new NotFoundException();
    return rows[0].id === null ? [] : rows;
  }

  async checkpoint(user: CurrentUserDto, draftId: string, id: string) {
    const row = await this.db.manager.findOneBy(PostDraftCheckpointEntity, {
      id,
      draftId,
      draft: { authorId: author(user) },
    });
    if (!row) throw new NotFoundException();
    return { ...checkpointSummary(row), document: row.document };
  }

  publish(user: CurrentUserDto, id: string, input: PublishDraftDto) {
    return this.db.transaction(async (tx) => {
      const actor = await this.currentUser(tx, user);
      const row = await this.own(user, id, tx);
      // 직전 성공 요청의 응답이 유실된 경우에만 같은 결과를 돌려준다.
      if (row.publishedPostId !== null && row.version === input.version + 1)
        return { postId: row.publishedPostId };
      checkVersion(row, input.version);
      const dto = publicationInput(row.document, input.restoreReviewed);
      const result =
        dto instanceof UpdatePostDto
          ? await this.posts.updatePost(row.document.postId, dto, actor, tx)
          : await this.posts.createPost(dto, actor, tx);
      await tx.update(
        PostDraftEntity,
        { id, authorId: row.authorId },
        {
          publishedPostId: result.id,
          version: row.version + 1,
        },
      );
      return { postId: result.id };
    });
  }
}
