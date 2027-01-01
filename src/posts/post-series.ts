import { SeriesEntity } from './entities/series.entity';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { samePostAccess } from './util/postVisibility';
import { loadCurrentAudience } from './revision-audience';
import { RolesEnum } from 'src/users/const/roles.const';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostRevisionEntity } from './entities/post-revision.entity';
import {
  appendRevision,
  assertEditVersion,
  preparePublication,
} from './post-publication';
import { PostEntity } from './entities/post.entity';

type SeriesInput = Pick<
  UpdatePostDto,
  'seriesTitle' | 'seriesSlug' | 'seriesOrder' | 'seriesBaseOrder'
>;

export function checkOrder(input: SeriesInput, current: number[], id: number) {
  const { seriesOrder: order, seriesBaseOrder: base } = input;
  if (
    !Array.isArray(order) ||
    !order.includes(id) ||
    new Set(order).size !== order.length
  )
    throw new BadRequestException(
      '현재 글을 포함해 회차를 한 번씩 지정하세요.',
    );
  const expected = new Set([...current, id]);
  if (
    order.length !== expected.size ||
    order.some((key) => !expected.has(key)) ||
    (base !== undefined &&
      (!Array.isArray(base) ||
        base.length !== current.length ||
        base.some((key, i) => key !== current[i])))
  )
    throw new ConflictException(
      '시리즈 구성이 변경되었습니다. 목록을 새로 불러오세요.',
    );
  return order.indexOf(id) + 1;
}

// 순서를 교환하는 동안 중복되는 회차는 트랜잭션 커밋 시 제약으로 검사한다.
export async function saveWithSeries(
  repo: Repository<PostEntity>,
  post: PostEntity,
  input: UpdatePostDto,
  role: RolesEnum,
  deleting = false,
  originalAccess?: Pick<PostEntity, 'postAccess'>,
  editorId?: number,
  authorOnly = false,
) {
  const { seriesSlug, seriesOrder, seriesBaseOrder, seriesTitle } = input;
  if (
    seriesTitle !== undefined &&
    (typeof seriesTitle !== 'string' ||
      !seriesTitle.trim() ||
      [...seriesTitle.trim()].length > 120)
  )
    throw new BadRequestException('시리즈 제목은 1~120자로 입력하세요.');
  if (
    seriesSlug == null &&
    (seriesTitle !== undefined ||
      seriesOrder !== undefined ||
      seriesBaseOrder !== undefined)
  )
    throw new BadRequestException('시리즈를 선택하세요.');
  if (seriesSlug != null && role !== RolesEnum.HOST)
    throw new ForbiddenException();
  await repo.manager.transaction(async (manager) => {
    // 빈 시리즈에 대한 동시 삽입과 서로 다른 시리즈 사이 이동을 함께 직렬화한다.
    if (deleting || seriesSlug !== undefined)
      await manager.query('SELECT pg_advisory_xact_lock(7673201)');
    const tx = manager.getRepository(PostEntity);
    const key = post.id ?? 0;
    let current: PostEntity | null = null;
    if (key) {
      // 원고를 통한 개정은 host도 작성자만 가능하다. 잠금을 얻을 때 다시 확인한다.
      current = authorOnly
        ? await tx
            .createQueryBuilder('p')
            .where('p.id = :key AND p."authorId" = :editorId', {
              key,
              editorId,
            })
            .setLock('pessimistic_write')
            .getOne()
        : await tx.findOne({
            where: { id: key },
            lock: { mode: 'pessimistic_write' },
          });
      if (!current) throw new NotFoundException();
      // 잠금 대기 중 발생한 변경을 확인하고 조회수와 좋아요는 최신 값을 유지한다.
      assertEditVersion(
        input.editVersion ?? post.editVersion,
        current.editVersion,
      );
      post.view = current.view;
      post.likes = current.likes;
      // 수정 권한 검사 이후 비공개로 전환된 글을 이전 설정으로 덮어쓰지 않는다.
      if (
        originalAccess &&
        !samePostAccess(originalAccess.postAccess, current.postAccess)
      ) {
        throw new ConflictException(
          '글의 공개 범위가 변경되었습니다. 글을 다시 불러오세요.',
        );
      }
      if (seriesSlug !== undefined && post.seriesId !== current.seriesId)
        throw new ConflictException(
          '시리즈가 변경되었습니다. 글을 다시 불러오세요.',
        );
      if (!deleting)
        current.blockAudienceMap = await loadCurrentAudience(manager, current);
      post.series = undefined;
      post.seriesId = current.seriesId;
      post.episode = current.episode;
    }

    const record =
      !deleting &&
      (await preparePublication(manager, current, post, input, role));
    const previous = post.seriesId;
    if (!deleting && seriesSlug === undefined) {
      await tx.save(post);
      if (record) await appendRevision(manager, post, input, editorId);
      post.series = previous
        ? await manager.findOneByOrFail(SeriesEntity, { id: previous })
        : null;
      return;
    }
    if (!deleting && previous && role !== RolesEnum.HOST)
      throw new ForbiddenException();
    let target: SeriesEntity | null = null;
    if (seriesSlug) {
      const series = manager.getRepository(SeriesEntity);
      target = await series.findOneBy({ slug: seriesSlug });
      const title = seriesTitle?.trim();
      if (!target) {
        target = await series.save(
          series.create({ slug: seriesSlug, title: title ?? seriesSlug }),
        );
      } else if (title && title !== target.title) {
        target.title = title;
        await series.save(target);
      }
    }
    if (previous && (deleting || previous !== target?.id)) {
      await manager.query(
        `UPDATE post_entity SET episode=episode-1
        WHERE "seriesId"=$1 AND episode>$2 AND "deletedAt" IS NULL`,
        [previous, post.episode],
      );
    }
    if (deleting) {
      await manager
        .getRepository(PostRevisionEntity)
        .update({ postId: key, isPublic: true }, { isPublic: false });
      await tx.update(key, { seriesId: null, episode: null });
      await tx.softRemove(post);
      return;
    }

    if (!key) {
      // 중복 생성 키는 기존 멱등 재시도 처리로 전달한다.
      await tx.save(post);
    }
    post.series = target;
    post.seriesId = target?.id ?? null;
    post.episode = null;
    if (target) {
      const rows = await tx.find({
        where: { seriesId: target.id },
        select: { id: true },
        order: { episode: 'ASC' },
      });
      post.episode = checkOrder(
        input,
        rows.map((row) => row.id),
        key,
      );
      await manager.query(
        `
        UPDATE post_entity p SET episode = seq.pos::int
        FROM unnest($1::int[]) WITH ORDINALITY AS seq(id,pos)
        WHERE p.id=seq.id AND p."seriesId"=$2 AND p.episode<>seq.pos AND p.id<>$3
      `,
        [seriesOrder, target.id, post.id],
      );
    }
    if (key) await tx.save(post);
    else
      await tx.update(post.id, {
        seriesId: post.seriesId,
        episode: post.episode,
      });
    if (record) await appendRevision(manager, post, input, editorId);
  });
}
