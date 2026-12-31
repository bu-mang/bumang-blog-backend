import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { PostEntity } from './entities/post.entity';
import { PostRevisionEntity } from './entities/post-revision.entity';
import {
  loadCurrentAudience,
  loadRevisionAudiences,
} from './revision-audience';
import { canReadFullPost, postAccessSelect } from './util/postVisibility';
import type { RevisionVisibilityDto } from './revisions.controller';

type Manuscript = Pick<
  PostEntity,
  'content' | 'postAccess' | 'blockAudienceMap'
>;

// 판본 URL은 그룹별 마스킹을 하지 않는다. 원고 전체를 익명 독자에게
// 보여줄 수 있는 경우에만 허용한다. 표·자식 블록의 인라인 마스크도 검사한다.
export function openManuscript(post: Manuscript): boolean {
  if (
    !canReadFullPost(post, null) ||
    !post.blockAudienceMap ||
    Array.isArray(post.blockAudienceMap) ||
    typeof post.blockAudienceMap !== 'object' ||
    Object.values(post.blockAudienceMap).some(
      (groups) => !Array.isArray(groups) || groups.length > 0,
    )
  )
    return false;
  try {
    const blocks: unknown = JSON.parse(post.content);
    if (
      !Array.isArray(blocks) ||
      !blocks.length ||
      !blocks.every((b) => b && typeof b.type === 'string')
    )
      return false;
    const pending: unknown[] = [...blocks];
    while (pending.length) {
      const value = pending.pop();
      if (!value || typeof value !== 'object') continue;
      if ('masked' in value && value.masked !== '' && value.masked !== false)
        return false;
      for (const child of Object.values(value))
        if (child && typeof child === 'object') pending.push(child);
    }
    return true;
  } catch {
    return false;
  }
}

function checkId(n: number) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)
    throw new NotFoundException();
}

const summary = {
  postAccess: postAccessSelect,
  id: true,
  postId: true,
  revisionNo: true,
  editionNo: true,
  title: true,
  createdAt: true,
  changeNote: true,
  editSource: true,
  agents: true,
  restoredFromId: true,
  isPublic: true,
  isBaseline: true,
} as const;

@Injectable()
export class RevisionsService {
  constructor(private readonly db: DataSource) {}

  // 공개 글도 편집 이력은 작성자만 볼 수 있다. 권한과 본문을 같은 DB 시점에서 읽는다.
  private async own(
    tx: EntityManager,
    id: number,
    user: CurrentUserDto,
    lock = false,
  ) {
    checkId(id);
    if (!user?.userId || !user.role) throw new NotFoundException();
    const q = tx
      .createQueryBuilder(PostEntity, 'p')
      .where('p.id = :id AND p."authorId" = :authorId', {
        id,
        authorId: user.userId,
      });
    if (lock) q.setLock('pessimistic_write');
    const post = await q.getOne();
    if (!post || !canReadFullPost(post, user.role))
      throw new NotFoundException();
    return post;
  }

  async history(id: number, user: CurrentUserDto) {
    return this.db.transaction('REPEATABLE READ', async (tx) => {
      const { editVersion, currentEdition, currentRevision } = await this.own(
        tx,
        id,
        user,
      );
      const rows = await tx.find(PostRevisionEntity, {
        where: { postId: id },
        select: summary,
        order: { revisionNo: 'DESC' },
      });
      const items = rows.flatMap(({ postAccess, ...item }) =>
        canReadFullPost({ postAccess }, user.role) ? [item] : [],
      );
      return { editVersion, currentEdition, currentRevision, items };
    });
  }

  async revision(id: number, no: number, user: CurrentUserDto) {
    checkId(no);
    return this.db.transaction('REPEATABLE READ', async (tx) => {
      await this.own(tx, id, user);
      const row = await tx.findOne(PostRevisionEntity, {
        where: { postId: id, revisionNo: no },
        select: {
          ...summary,
          content: true,
          previewText: true,
          thumbnailUrl: true,
          categoryId: true,
          tagIds: true,
        },
      });
      if (!row || !canReadFullPost(row, user.role))
        throw new NotFoundException();
      await loadRevisionAudiences(tx, [row]);
      return row;
    });
  }

  async visibility(
    id: number,
    no: number,
    user: CurrentUserDto,
    request: RevisionVisibilityDto,
  ) {
    checkId(no);
    return this.db.transaction(async (tx) => {
      const current = await this.own(tx, id, user, true);
      const row = await tx.findOneBy(PostRevisionEntity, {
        postId: id,
        revisionNo: no,
      });
      if (!row || !canReadFullPost(row, user.role))
        throw new NotFoundException();
      const published = await tx.findOneBy(PostRevisionEntity, {
        postId: id,
        editionNo: row.editionNo,
        isPublic: true,
      });
      if (
        current.editVersion !== request.editVersion ||
        (published?.id ?? null) !== request.expectedPublicId
      ) {
        throw new ConflictException(
          '글이나 공개 판본이 변경됐어요. 이력을 새로 불러오세요.',
        );
      }
      if (request.isPublic) {
        current.blockAudienceMap = await loadCurrentAudience(tx, current);
        await loadRevisionAudiences(tx, [row]);
        if (
          row.editionNo >= current.currentEdition ||
          !openManuscript(current) ||
          !openManuscript(row)
        )
          throw new BadRequestException(
            '현재 글과 이전 판 모두 열람 제한이 없을 때만 이전 판을 공개할 수 있어요.',
          );
        if (published && published.id !== row.id)
          await tx.update(PostRevisionEntity, published.id, {
            isPublic: false,
          });
      }
      if (row.isPublic !== request.isPublic)
        await tx.update(PostRevisionEntity, row.id, {
          isPublic: request.isPublic,
        });
      return { isPublic: request.isPublic };
    });
  }

  private async readable(tx: EntityManager, id: number) {
    checkId(id);
    const post = await tx.findOneBy(PostEntity, { id });
    if (!post) throw new NotFoundException();
    post.blockAudienceMap = await loadCurrentAudience(tx, post);
    if (!openManuscript(post)) throw new NotFoundException();
    return post;
  }

  // 공개 응답은 허용한 필드만 복사한다. 퇴고 메모·도구·수정 횟수·권한 정보는 내보내지 않는다.
  async editions(id: number) {
    return this.db.transaction('REPEATABLE READ', async (tx) => {
      const post = await this.readable(tx, id);
      const rows = await tx.find(PostRevisionEntity, {
        where: { postId: id, isPublic: true },
        order: { editionNo: 'DESC' },
      });
      await loadRevisionAudiences(tx, rows);
      return rows
        .filter((r) => r.editionNo < post.currentEdition && openManuscript(r))
        .map(({ editionNo, title, createdAt, isBaseline }) => ({
          editionNo,
          title,
          createdAt,
          isBaseline,
        }));
    });
  }

  async edition(id: number, no: number) {
    checkId(no);
    return this.db.transaction('REPEATABLE READ', async (tx) => {
      const post = await this.readable(tx, id);
      const row = await tx.findOneBy(PostRevisionEntity, {
        postId: id,
        editionNo: no,
        isPublic: true,
      });
      if (!row || no >= post.currentEdition) throw new NotFoundException();
      await loadRevisionAudiences(tx, [row]);
      if (!openManuscript(row)) throw new NotFoundException();
      const { editionNo, title, content, createdAt, isBaseline } = row;
      return {
        postId: id,
        editionNo,
        title,
        content,
        createdAt,
        isBaseline,
        currentEdition: post.currentEdition,
      };
    });
  }
}
