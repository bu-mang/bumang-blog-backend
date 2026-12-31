import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { saveWithSeries } from './post-series';
import { assertEditVersion } from './post-publication';
import {
  In,
  LessThan,
  MoreThan,
  QueryFailedError,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { PostEntity } from './entities/post.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { CreatePostDto } from './dto/create-post.dto';
import { UserEntity } from 'src/users/entities/user.entity';
import { TagsEntity } from 'src/tags/entities/tag.entity';
import { visibleTags } from 'src/tags/visibleTags';
import { CategoryEntity } from 'src/categories/entities/category.entity';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostListItemResponseDto } from './dto/post-list-item-response.dto';
import { PaginatedResponseDto } from 'src/common/dto/pagenated-response.dto';
import { CreatePostResponseDto } from './dto/create-post-response.dto';
import { UpdatePostResponseDto } from './dto/update-post-response.dto';
import { DeletePostResponseDto } from './dto/delete-post-response.dto';
import { canReadPost } from './util/canReadPost';
import {
  effectiveVisibility,
  normalizePostVisibility,
  visiblePostWhere,
} from './util/postVisibility';
import { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { canCreateOrUpdatePost } from './util/canCreateOrUpdatePost';
import { maskContent, extractInlineAudience } from './util/maskContent';
import { UserGroupsService } from 'src/user-groups/user-groups.service';

// blockAudienceMap에서 참조된 그룹 id를 모아 중복 제거
function collectGroupIds(blockMap: Record<string, number[]>): number[] {
  const set = new Set<number>();
  for (const arr of Object.values(blockMap)) {
    for (const id of arr) set.add(id);
  }
  return Array.from(set);
}
import { PostDetailResponseDto } from './dto/post-detail-response.dto';
import { getPermissionCondition } from './util/getPermissionCondition';
import { PostTypeEnum } from './const/type.const';
import { GroupEntity } from 'src/categories/entities/group.entity';
import { RolesEnum } from 'src/users/const/roles.const';
import { AppLoggerService } from 'src/logger/app-logger.service';

/** 그룹 slug가 'life'면 Life 글, 아니면 Dev 글. 프론트의 Dev/Life 탭과 같은 기준이다. */
export const LIFE_GROUP_SLUG = 'life';
function postTypeOfGroup(groupSlug?: string | null): PostTypeEnum {
  return groupSlug === LIFE_GROUP_SLUG ? PostTypeEnum.LIFE : PostTypeEnum.DEV;
}

@Injectable()
export class PostsService {
  constructor(
    @InjectRepository(PostEntity)
    private readonly postRepo: Repository<PostEntity>,

    @InjectRepository(GroupEntity)
    private readonly groupRepo: Repository<GroupEntity>,

    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,

    @InjectRepository(TagsEntity)
    private readonly tagRepo: Repository<TagsEntity>,

    @InjectRepository(CategoryEntity)
    private readonly categoryRepo: Repository<CategoryEntity>,

    private readonly appLoggerService: AppLoggerService,

    private readonly userGroupsService: UserGroupsService,
  ) {}

  findSeries(): Promise<
    {
      seriesId: number;
      seriesTitle: string;
      seriesSlug: string;
      id: number | null;
      title: string | null;
      episode: number | null;
    }[]
  > {
    // 마지막 글이 이동하거나 삭제되어도 편집기에서 시리즈를 재사용할 수 있다.
    return this.postRepo.query(`
      SELECT s.id AS "seriesId", s.title AS "seriesTitle", s.slug AS "seriesSlug",
             p.id, p.title, p.episode
      FROM series_entity s
      LEFT JOIN post_entity p ON p."seriesId" = s.id AND p."deletedAt" IS NULL
      ORDER BY s.slug, p.episode
    `);
  }

  private listQuery(viewerRole: RolesEnum | null, field?: 'tags' | 'category') {
    return this.postRepo
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.series', 'series')
      .leftJoinAndSelect('post.category', 'category')
      .leftJoinAndSelect('category.group', 'group')
      .leftJoinAndSelect('post.author', 'user')
      .leftJoinAndSelect('post.tags', 'tag')
      .where('post.deletedAt IS NULL')
      .andWhere(visiblePostWhere('post', viewerRole, field));
  }

  private listDtos(posts: PostEntity[], viewerRole: RolesEnum | null) {
    return posts
      .map((post) => {
        post.tags = [...(post.tags ?? [])].sort((a, b) =>
          a.title.localeCompare(b.title),
        );
        return PostListItemResponseDto.fromEntity(post, viewerRole);
      })
      .filter((dto) => dto.visibility.listed);
  }

  // 목록 페이지 안에 일부 회차만 있어도 시리즈별 편수와 순번은 독자의 전체 목차 기준이다.
  // 원본 회차의 간격은 유지하되 앞에서 숨긴 편수만 뺀다.
  private async setSeriesPositions(
    items: {
      id: number;
      seriesId: number | null;
      episode: number | null;
      seriesCount?: number | null;
    }[],
    viewerRole: RolesEnum | null,
  ) {
    const ids = [
      ...new Set(items.map((item) => item.seriesId).filter((id) => id != null)),
    ];
    if (!ids.length) return;
    const rows: { id: number; position: number; count: number }[] =
      await this.postRepo.query(
        `
      WITH episodes AS (
        SELECT ep.id, ep."seriesId", ep.episode, ${visiblePostWhere('ep', viewerRole)} AS visible
        FROM post_entity ep
        WHERE ep."deletedAt" IS NULL AND ep."seriesId" = ANY($1::int[])
      )
      SELECT id,
        episode - (count(*) FILTER (WHERE NOT visible) OVER (PARTITION BY "seriesId" ORDER BY episode))::int AS position,
        (count(*) FILTER (WHERE visible) OVER (PARTITION BY "seriesId"))::int AS count
      FROM episodes
    `,
        [ids],
      );
    const positions = new Map(rows.map((row) => [row.id, row]));
    for (const item of items) {
      if (item.seriesId == null) continue;
      const position = positions.get(item.id);
      item.episode = position?.position ?? null;
      if ('seriesCount' in item) item.seriesCount = position?.count ?? null;
    }
  }

  async findSeriesEpisodes(
    seriesId: number,
    viewerRole: RolesEnum | null = null,
  ): Promise<PostListItemResponseDto[]> {
    const posts = await this.listQuery(viewerRole)
      // 목차는 페이지 제한이 없으므로 본문을 읽거나 글마다 전체 편수를 세지 않는다.
      .select([
        'post.id',
        'post.title',
        'post.seriesId',
        'post.episode',
        'post.previewText',
        'post.createdAt',
        'post.contentUpdatedAt',
        'post.readPermission',
        'post.postVisibility',
        'post.thumbnailUrl',
        'post.type',
        'post.view',
        'series.id',
        'series.slug',
        'series.title',
        'category.id',
        'category.label',
        'category.slug',
        'group.id',
        'group.label',
        'group.slug',
        'user.id',
        'user.nickname',
        'user.role',
        'tag.id',
        'tag.title',
        'tag.slug',
      ])
      .andWhere('post.seriesId = :seriesId', { seriesId })
      .orderBy('post.episode', 'ASC')
      .getMany();
    const dtos = this.listDtos(posts, viewerRole);
    await this.setSeriesPositions(dtos, viewerRole);
    return dtos;
  }

  // 1. 포스트 모두 조회
  // 2. 특정 카테고리의 포스트 조회 (pagenation)
  // 3. 특정 그룹의 포스트 조회 (pagenation)
  // 4. 특정 태그의 포스트 조회 (pagenation)
  async findPosts(
    page: number,
    size: number,
    filter: {
      groupSlug?: string;
      categorySlug?: string;
      tagSlugs?: string[];
      // id 필터는 구버전 프론트 호환용 — slug가 있으면 slug가 우선한다.
      groupId?: number;
      categoryId?: number;
      tagIds?: number[];
      type?: string;
    },
    viewerRole: RolesEnum | null = null,
  ): Promise<PaginatedResponseDto<PostListItemResponseDto>> {
    const {
      groupSlug,
      categorySlug,
      tagSlugs,
      groupId,
      categoryId,
      tagIds,
      type,
    } = filter;
    const hasTagSlugs = Array.isArray(tagSlugs) && tagSlugs.length > 0;
    const hasTagIds = Array.isArray(tagIds) && tagIds.length > 0;

    // 표시하지 않은 분류는 필터별 목록과 건수에도 반영하지 않는다.
    const categoryQuery = () => this.listQuery(viewerRole, 'category');
    const tagQuery = () => this.listQuery(viewerRole, 'tags');
    let query: SelectQueryBuilder<PostEntity>;

    // 필터링: 그룹 or 카테고리 or 태그 or 분류 (각각 slug 우선, 없으면 구버전 id)
    if (groupSlug) {
      query = categoryQuery().andWhere('group.slug = :groupSlug', {
        groupSlug,
      });
    } else if (categorySlug) {
      query = categoryQuery().andWhere('category.slug = :categorySlug', {
        categorySlug,
      });
    } else if (hasTagSlugs) {
      query = tagQuery().andWhere('tag.slug IN (:...tagSlugs)', { tagSlugs });
    } else if (groupId) {
      query = categoryQuery().andWhere('group.id = :groupId', { groupId });
    } else if (categoryId) {
      query = categoryQuery().andWhere('category.id = :categoryId', {
        categoryId,
      });
    } else if (hasTagIds) {
      query = tagQuery().andWhere('tag.id IN (:...tagIds)', { tagIds });
    } else if (type === 'dev' || type === 'life') {
      query = categoryQuery().andWhere('post.type = :type', { type });
    } else {
      query = this.listQuery(viewerRole);
    }

    // 최신순 정렬 (tag.title 정렬은 아래 JS에서 — SQL ORDER BY에 조인된 컬렉션 컬럼을
    // 넣으면 TypeORM의 distinct 서브쿼리 페이지네이션이 깨져 pageSize보다 적게 내려옴)
    query.orderBy('post.createdAt', 'DESC');

    // pagination 적용
    // pageIndex는 쿼리스트링에서 그대로 온다(0도 @IsInt()를 통과). 0 이하가 들어오면
    // skip()이 음수 OFFSET을 만들어 PostgreSQL이 500을 낸다 — 2026-11-19 프론트
    // sitemap.ts가 pageIndex=0을 보내 /sitemap.xml이 500이었다. 여기서 1 이상으로 누른다.
    const safePage = Math.max(1, Math.floor(page || 1));
    const safeSize = Math.max(1, Math.floor(size || 12));

    query.skip((safePage - 1) * safeSize).take(safeSize);

    const [posts, totalCount] = await query.getManyAndCount();

    const postDtos = this.listDtos(posts, viewerRole);
    await this.setSeriesPositions(postDtos, viewerRole);

    let subject = '';

    // 주제에 대한 라벨 붙여주기.
    // 없는 slug·id로 들어오면 목록은 비고 제목도 빈다 — 예전엔 null 검사 없이 .label을 읽어 500이었다.
    if (groupSlug) {
      const targetGroup = await this.groupRepo.findOne({
        where: { slug: groupSlug },
      });
      subject = targetGroup?.label ?? '';
    } else if (categorySlug) {
      const targetCategory = await this.categoryRepo.findOne({
        where: { slug: categorySlug },
      });
      subject = targetCategory?.label ?? '';
    } else if (hasTagSlugs) {
      const targetTags = await visibleTags(this.tagRepo, viewerRole)
        .andWhere('tag.slug IN (:...tagSlugs)', { tagSlugs })
        .getMany();
      subject = targetTags.map((tag) => tag.title).join(', ');
    } else if (groupId) {
      const targetGroup = await this.groupRepo.findOne({
        where: { id: groupId },
      });
      subject = targetGroup?.label ?? '';
    } else if (categoryId) {
      const targetCategory = await this.categoryRepo.findOne({
        where: { id: categoryId },
      });
      subject = targetCategory?.label ?? '';
    } else if (hasTagIds) {
      const targetTags = await visibleTags(this.tagRepo, viewerRole)
        .andWhere('tag.id IN (:...tagIds)', { tagIds })
        .getMany();
      subject = targetTags.map((tag) => tag.title).join(', ');
    } else if (type) {
      // 그룹·카테고리·태그 필터가 없을 때만 탭 이름(dev/life/all)을 제목으로.
      // 예전엔 항상 덮어써서, 탭을 고른 뒤 카테고리를 누르면 제목이 'dev'·'all'로 나왔다.
      subject = type;
    }

    return new PaginatedResponseDto(
      totalCount, //
      safeSize,
      safePage,
      postDtos,
      subject,
    );
  }

  // 5. 특정 포스트 생성
  async createPost(
    createPostDto: CreatePostDto,
    user: CurrentUserDto | null,
  ): Promise<CreatePostResponseDto> {
    if (!user) {
      throw new UnauthorizedException('Login is required.');
    }

    const authorId = user.userId;
    const {
      clientRequestId,
      title,
      content,
      categoryId,
      tagIds,
      readPermission = null,
      previewText,
      thumbnailUrl,
      blockAudienceMap,
    } = createPostDto;

    // 멱등 처리: 같은 멱등 키로 이미 생성된 글이 있으면 새로 만들지 않고 그대로 반환한다.
    // (클라이언트가 timeout 등으로 같은 요청을 재시도해도 중복 글이 생기지 않도록)
    if (clientRequestId) {
      const alreadyCreated = await this.findPostByClientRequestId(
        clientRequestId,
        authorId,
      );
      if (alreadyCreated) {
        return CreatePostResponseDto.fromEntity(alreadyCreated, user.role);
      }
    }

    const existingAuthor = await this.userRepo.findOne({
      where: { id: authorId },
    });

    if (!user || !existingAuthor) {
      throw new NotFoundException(
        `User with ID ${authorId ?? 'none'} not found`,
      );
    }

    // 작성 권한 체크
    if (user.role === RolesEnum.GUEST) {
      // USER: null 또는 user 권한으로만 작성 가능
      if (readPermission && readPermission !== RolesEnum.GUEST) {
        this.appLoggerService.logPost(
          'post_creation_permission_denied',
          undefined,
          user.userId,
        );
        throw new ForbiddenException(
          `Users can only create public or user-level posts.`,
        );
      }
    } else if (user.role === RolesEnum.MEMBER) {
      // ADMIN: null, user, admin 권한으로만 작성 가능 (owner 불가)
      if (readPermission === RolesEnum.HOST) {
        this.appLoggerService.logPost(
          'post_creation_permission_denied',
          undefined,
          user.userId,
        );
        throw new ForbiddenException(`Admins cannot create owner-only posts.`);
      }
    }
    // OWNER는 모든 권한으로 작성 가능 (체크 불필요)

    const existingCategory = await this.categoryRepo.findOne({
      where: { id: categoryId },
      relations: ['group'],
    });

    if (!existingCategory) {
      throw new NotFoundException(`Category with ID ${categoryId} not found`);
    }

    // dev/life는 그룹 slug로 정한다 (화면 이름 'Life'를 바꿔도 깨지지 않게).
    const postType = postTypeOfGroup(existingCategory.group?.slug);

    let validTags: TagsEntity[] = [];
    if (tagIds && tagIds.length > 0) {
      // 순회가 끝난 다음에 Promise.all(...)이 resolve or reject를 시작..
      // 그러므로 순회 중에 Promise<TagEntity>가 반환되면 에러나는거 아닌가? 생각할 필요 x
      const tags = await Promise.all(
        tagIds.map((id) => this.tagRepo.findOne({ where: { id } })),
      );

      // 타입만 확정시킴
      validTags = tags.filter((tag): tag is TagsEntity => !!tag);

      // 유효하지 않은 태그가 있었다고 한다면...
      if (validTags.length !== tagIds.length) {
        throw new NotFoundException('Some tags were not found');
      }
    }

    const normalizedBlockAudience = blockAudienceMap ?? {};

    const post = this.postRepo.create({
      title,
      content,
      previewText,
      readPermission,
      postVisibility: normalizePostVisibility(
        readPermission,
        createPostDto.postVisibility,
      ),
      thumbnailUrl,
      type: postType,
      author: existingAuthor,
      category: existingCategory,
      tags: validTags,
      comments: [],
      clientRequestId: clientRequestId ?? null,
      blockAudienceMap: normalizedBlockAudience,
    });

    try {
      await saveWithSeries(
        this.postRepo,
        post,
        createPostDto,
        user.role,
        false,
        undefined,
        authorId,
      );
    } catch (err) {
      // 동시에 같은 멱등 키로 들어온 요청이 unique 제약(23505)에 걸린 경우 → 기존 글 반환
      if (
        clientRequestId &&
        err instanceof QueryFailedError &&
        (err as { code?: string }).code === '23505'
      ) {
        const alreadyCreated = await this.findPostByClientRequestId(
          clientRequestId,
          authorId,
        );
        if (alreadyCreated) {
          return CreatePostResponseDto.fromEntity(alreadyCreated, user.role);
        }
      }
      throw err;
    }

    return CreatePostResponseDto.fromEntity(post, user.role);
  }

  // 멱등 키로 이미 생성된 글을 찾는다. (응답 DTO 생성을 위해 category 관계까지 로드)
  private async findPostByClientRequestId(
    clientRequestId: string,
    authorId: number,
  ): Promise<PostEntity | null> {
    return this.postRepo.findOne({
      where: { clientRequestId, author: { id: authorId } },
      relations: ['series', 'category'],
    });
  }

  // 6. 특정 포스트 상세 조회
  async findPostDetail(
    id: number,
    currentUser: CurrentUserDto | null,
  ): Promise<PostDetailResponseDto> {
    const post = await this.postRepo.findOne({
      where: { id },
      relations: [
        'series',
        'category',
        'comments',
        'tags',
        'category.group',
        'author',
      ],
      order: { id: 'DESC' },
    });

    if (!post || !effectiveVisibility(post, currentUser?.role).listed) {
      throw new NotFoundException('Post were not found');
    }

    const userRole = currentUser?.role || null;
    if (!canReadPost(post.readPermission, userRole)) {
      this.appLoggerService.logPost(
        'post_access_denied',
        id,
        currentUser?.userId,
      );

      throw new ForbiddenException(
        'You do not have permission to view this post.',
      );
    }

    this.appLoggerService.logPost(
      'post_read',
      id,
      currentUser?.userId,
      post.title,
    );

    // 작성자 본인 또는 OWNER는 마스킹 건너뛰고 audience map까지 노출 (편집 페이지용)
    const isAuthorOrOwner =
      !!currentUser &&
      (currentUser.role === RolesEnum.HOST ||
        post.author?.id === currentUser.userId);

    const blockMap = post.blockAudienceMap ?? {};

    // 라벨용 병합 맵: 블록레벨 audience ∪ 블록 안 인라인 masked 그룹(중복 제거).
    // 마스킹 자체는 blockMap(블록레벨)만 쓰고, 인라인은 maskContent가 content 내부에서 처리한다.
    const inlineAudience = extractInlineAudience(post.content);
    const mergedAudience: Record<string, number[]> = {};
    for (const [id, ids] of Object.entries(blockMap)) {
      if (ids?.length) mergedAudience[id] = [...ids];
    }
    for (const [id, ids] of Object.entries(inlineAudience)) {
      const set = new Set(mergedAudience[id] ?? []);
      ids.forEach((g) => set.add(g));
      mergedAudience[id] = [...set];
    }

    // 라벨 빌더: 주어진 block→ids 매핑에서 참조 그룹 id 모아 한 번에 이름 조회 후
    // block → names[] 형태로 변환. 그룹이 삭제됐거나 이름 못 찾으면 해당 id는 스킵.
    const buildLabels = async (
      pickFor: (blockId: string) => boolean,
    ): Promise<Record<string, string[]>> => {
      const filtered: Record<string, number[]> = {};
      for (const [id, ids] of Object.entries(mergedAudience)) {
        if (ids?.length > 0 && pickFor(id)) filtered[id] = ids;
      }
      const allIds = collectGroupIds(filtered);
      if (allIds.length === 0) return {};
      const nameMap = await this.userGroupsService.findNamesByIds(allIds);
      const out: Record<string, string[]> = {};
      for (const [id, ids] of Object.entries(filtered)) {
        const names = ids
          .map((g) => nameMap.get(g))
          .filter((n): n is string => !!n);
        if (names.length > 0) out[id] = names;
      }
      return out;
    };

    if (isAuthorOrOwner) {
      // owner: 전체 audience-set 블록에 대해 라벨 노출 + 편집용 ID 맵도 함께
      const blockAudienceLabels = await buildLabels(() => true);
      const dto = PostDetailResponseDto.fromEntity(post, {
        includeBlockAudienceMap: true,
        blockAudienceLabels,
      });
      // 호스트 외 작성자도 다른 사람의 숨긴 회차는 볼 수 없다.
      if (userRole !== RolesEnum.HOST)
        await this.setSeriesPositions([dto], userRole);
      return dto;
    }

    const viewerGroupIds = await this.userGroupsService.getViewerGroupIds(
      currentUser?.userId ?? null,
    );
    const { maskedJson, maskedBlockIds } = maskContent(
      post.content,
      viewerGroupIds,
      blockMap,
    );

    // viewer: 마스킹 여부와 무관하게 audience가 지정된 모든 블록에 라벨 노출
    // → 권한이 있어 내용을 볼 수 있는 viewer에게도 "🔒 친구" 마커를 표시
    const blockAudienceLabels = await buildLabels(() => true);

    const dto = PostDetailResponseDto.fromEntity(post, {
      content: maskedJson,
      maskedBlockIds,
      blockAudienceLabels,
    });
    await this.setSeriesPositions([dto], userRole);
    return dto;
  }

  // 6. (내부용RAW) 특정 포스트 상세 조회
  async findPostDetailRaw(id: number, currentUser: CurrentUserDto | null) {
    const post = await this.postRepo.findOne({
      where: { id },
      relations: [
        'series',
        'category',
        'comments',
        'tags',
        'category.group',
        'author',
      ],
      order: { id: 'DESC' },
    });

    if (!post || !effectiveVisibility(post, currentUser?.role).listed) {
      throw new NotFoundException('Post were not found');
    }

    const userRole = currentUser?.role || null;
    if (!canReadPost(post.readPermission, userRole)) {
      this.appLoggerService.logPost(
        'post_access_denied',
        id,
        currentUser?.userId,
      );

      throw new ForbiddenException(
        'You do not have permission to view this post.',
      );
    }

    return post;
  }

  // 7. 특정 포스트 수정
  async updatePost(
    id: number,
    dto: UpdatePostDto,
    currentUser: CurrentUserDto,
  ): Promise<UpdatePostResponseDto> {
    const {
      title,
      content,
      previewText,
      categoryId,
      tagIds,
      readPermission,
      thumbnailUrl,
      blockAudienceMap,
    } = dto;

    // 아이디로 조회
    const existingPost = await this.postRepo.findOne({
      where: { id },
      relations: [
        'series',
        'category',
        'tags',
        'category.group',
        ...(dto.restoredFromId ? ['author'] : []),
      ],
    });

    if (
      !existingPost ||
      !effectiveVisibility(existingPost, currentUser.role).listed
    ) {
      this.appLoggerService.logPost(
        'post_not_found_for_update',
        id,
        currentUser.userId,
      );

      throw new NotFoundException();
    }

    const userRole = currentUser.role;
    if (!canCreateOrUpdatePost(existingPost.readPermission, userRole)) {
      this.appLoggerService.logPost(
        'post_update_permission_denied',
        id,
        currentUser.userId,
      );

      throw new ForbiddenException(
        'You do not have permission to update this post.',
      );
    }

    if (dto.restoredFromId && existingPost.author?.id !== currentUser.userId)
      throw new ForbiddenException(
        '작성자만 자신의 수정 이력을 복원할 수 있습니다.',
      );
    assertEditVersion(dto.editVersion, existingPost.editVersion);
    // 노출 설정만 수정하는 경우 생략된 본문, 분류, 태그는 보존한다.
    if (title !== undefined) {
      if (typeof title !== 'string' || !title)
        throw new BadRequestException('Invalid Title');
      existingPost.title = title;
    }
    if (content !== undefined) {
      if (typeof content !== 'string' || !content)
        throw new BadRequestException('Invalid Content');
      existingPost.content = content;
    }
    if (previewText !== undefined) {
      if (typeof previewText !== 'string')
        throw new BadRequestException('Invalid PreviewText');
      existingPost.previewText = previewText;
    }
    if (categoryId !== undefined) {
      if (categoryId === null)
        throw new BadRequestException('Invalid Category');
      const category = await this.categoryRepo.findOne({
        where: { id: categoryId },
        relations: ['group'],
      });
      if (!category)
        throw new NotFoundException(
          `Category with ID ${categoryId} does not exist`,
        );
      existingPost.category = category;
      existingPost.type = postTypeOfGroup(category.group?.slug);
    }

    let validTags: TagsEntity[] = [];
    if (tagIds && tagIds.length > 0) {
      // 순회가 끝난 다음에 Promise.all(...)이 resolve or reject를 시작..
      // 그러므로 순회 중에 Promise<TagEntity>가 반환되면 에러나는거 아닌가? 생각할 필요 x
      const tags = await Promise.all(
        tagIds.map((id) => this.tagRepo.findOne({ where: { id } })),
      );

      // 타입만 확정시킴
      validTags = tags.filter((tag): tag is TagsEntity => !!tag);

      // 유효하지 않은 태그가 있었다고 한다면...
      if (validTags.length !== tagIds.length) {
        throw new NotFoundException('Some tags were not found');
      }
    }

    if (tagIds !== undefined) existingPost.tags = validTags;

    const originalAccess = {
      readPermission: existingPost.readPermission,
      postVisibility: existingPost.postVisibility,
    };
    const nextPermission =
      readPermission === undefined
        ? existingPost.readPermission
        : readPermission;
    const visibility = normalizePostVisibility(
      nextPermission,
      dto.postVisibility,
      existingPost,
    );
    // 수정 시 권한 체크
    if (readPermission !== undefined) {
      if (currentUser.role === RolesEnum.GUEST) {
        // USER: null 또는 user 권한으로만 수정 가능
        if (readPermission && readPermission !== RolesEnum.GUEST) {
          throw new ForbiddenException(
            'Users can only create public or user-level posts.',
          );
        }
      } else if (currentUser.role === RolesEnum.MEMBER) {
        // ADMIN: null, user, admin 권한으로만 수정 가능 (owner 불가)
        if (readPermission === RolesEnum.HOST) {
          throw new ForbiddenException(
            'Admins cannot create owner-only posts.',
          );
        }
      }
      // OWNER는 모든 권한으로 수정 가능
      existingPost.readPermission = readPermission;
    }
    existingPost.postVisibility = visibility;

    if (typeof thumbnailUrl === 'string' || thumbnailUrl === null) {
      existingPost.thumbnailUrl = thumbnailUrl;
    }

    if (blockAudienceMap !== undefined) {
      existingPost.blockAudienceMap = blockAudienceMap;
    }

    await saveWithSeries(
      this.postRepo,
      existingPost,
      dto,
      currentUser.role,
      false,
      originalAccess,
      currentUser.userId,
    );

    return UpdatePostResponseDto.fromEntity(existingPost);
  }

  // 8. 특정 포스트 삭제
  async deletePost(id: number, user: CurrentUserDto) {
    const existingPost = await this.postRepo.findOne({
      where: { id },
    });

    if (
      !existingPost ||
      !effectiveVisibility(existingPost, user?.role).listed
    ) {
      throw new NotFoundException(`Post with ID ${id} does not exist`);
    }

    const userRole = user?.role;
    if (!canCreateOrUpdatePost(existingPost.readPermission, userRole)) {
      throw new ForbiddenException(
        'You do not have permission to delete this post.',
      );
    }

    await saveWithSeries(
      this.postRepo,
      existingPost,
      {},
      userRole,
      true,
      existingPost,
    );

    return DeletePostResponseDto.fromEntity(existingPost);
  }

  async findRelatedPosts(
    postId: number,
    viewerRole: RolesEnum | null = null,
  ): Promise<PostListItemResponseDto[]> {
    const targetPost = await this.postRepo.findOne({
      where: { id: postId },
      relations: ['tags', 'category', 'category.group'],
    });

    if (!targetPost) throw new NotFoundException('Post not found');
    const visible = effectiveVisibility(targetPost, viewerRole);
    if (!visible.listed) throw new NotFoundException('Post not found');
    // 추천 점수로 숨긴 태그나 카테고리를 유추할 수 없도록 양쪽 글에 같은 규칙을 적용한다.
    const tagIds = visible.tags ? targetPost.tags.map((tag) => tag.id) : [];
    const categoryId = visible.category
      ? (targetPost.category?.id ?? null)
      : null;
    const groupId = visible.category
      ? (targetPost.category?.group?.id ?? null)
      : null;
    const categoryVisible = visiblePostWhere('post', viewerRole, 'category');

    // 1단계: 점수만 계산해 상위 3개의 id를 고른다.
    const query = this.postRepo
      .createQueryBuilder('post')
      .leftJoin('post.tags', 'tag')
      .leftJoin('post.category', 'category')
      .leftJoin('category.group', 'group')
      .where('post.id != :id', { id: postId }) // 자기 제외
      .andWhere('post.deletedAt IS NULL') // soft-deleted 글 제외
      .andWhere(visiblePostWhere('post', viewerRole))
      // 추천 순위는 유지하고 각 글의 열람 권한에 따라 응답에서 제목과 미리보기를 가린다.
      .select('post.id', 'id')
      .addSelect(
        // 유사도 점수 계산: "타겟 글과 겹치는 태그 수" * 10 + 카테고리 일치 시 5점 + 그룹 일치 시 1점
        // 태그가 없으면 IN () 이 깨지므로, 겹치는 태그 점수를 0으로 고정한다.
        `
        ${
          tagIds.length
            ? `COUNT(DISTINCT CASE WHEN ${visiblePostWhere('post', viewerRole, 'tags')} AND tag.id IN (:...tagIds) THEN tag.id END) * 10`
            : '0'
        } +
        CASE WHEN ${categoryVisible} AND category.id = :categoryId THEN 5 ELSE 0 END +
        CASE WHEN ${categoryVisible} AND group.id = :groupId THEN 1 ELSE 0 END
        `, // DISTINCT는 중복을 허용하지 않는다는 뜻.
        'score',
      )
      .groupBy('post.id')
      .addGroupBy('category.id')
      .addGroupBy('group.id')
      .orderBy('score', 'DESC')
      .limit(3)
      .setParameters({ categoryId, groupId, tagIds });

    const scoredRows = await query.getRawMany<{ id: number; score: string }>();

    // score DESC로 정렬돼 있어 0점 글은 항상 맨 아래 → limit(3) 뒤에 걸러도 유효 글을 놓치지 않는다.
    const ranked = scoredRows
      .map((row) => ({ id: Number(row.id), score: Number(row.score) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score);

    if (ranked.length === 0) return [];

    // 2단계: 고른 글을 리스트(findPosts)와 같은 관계로 다시 읽어 같은 DTO로 내려준다.
    // raw 컬럼을 그대로 내려주면 응답 모양이 리스트와 달라진다 — 예전엔 readPermission 철자가
    // DTO(readPermisson)와 달라 프론트가 권한을 못 읽었고, 잠금 표시·권한 토스트가 빠져 있었다.
    const posts = await this.postRepo.find({
      where: { id: In(ranked.map((row) => row.id)) },
      relations: ['series', 'category', 'category.group', 'author', 'tags'],
    });
    const dtos = this.listDtos(posts, viewerRole);
    await this.setSeriesPositions(dtos, viewerRole);
    const postById = new Map(dtos.map((post) => [post.id, post]));

    return ranked.flatMap(({ id, score }) => {
      const dto = postById.get(id);
      if (!dto) return [];
      dto.score = score;
      return [dto];
    });
  }

  async findAdjacentPosts(postId: number, currentUser: CurrentUserDto | null) {
    const currentPost = await this.postRepo.findOne({
      where: { id: postId },
    });

    if (
      !currentPost ||
      !effectiveVisibility(currentPost, currentUser?.role).listed
    ) {
      throw new NotFoundException('Post not found');
    }

    const permissionCondition = getPermissionCondition(currentUser);

    // 이전/다음 포스트 조회
    const [prevPost, nextPost] = await Promise.all([
      this.postRepo.findOne({
        relations: ['series'],
        where: permissionCondition.map((condition) => ({
          id: LessThan(postId),
          ...condition,
        })),
        order: { id: 'DESC' },
      }),
      this.postRepo.findOne({
        relations: ['series'],
        where: permissionCondition.map((condition) => ({
          id: MoreThan(postId),
          ...condition,
        })),
        order: { id: 'ASC' },
      }),
    ]);

    const neighbors = this.listDtos(
      [prevPost, nextPost].filter(Boolean),
      currentUser?.role,
    );
    await this.setSeriesPositions(neighbors, currentUser?.role);
    return {
      previous: neighbors.find((p) => p.id === prevPost?.id) ?? null,
      next: neighbors.find((p) => p.id === nextPost?.id) ?? null,
    };
  }

  async addLikes(postId: number, viewerRole: RolesEnum | null = null) {
    const result = await this.postRepo
      .createQueryBuilder()
      .update()
      .set({ likes: () => 'likes + 1' }) // ← 꼭 따옴표 필요: "likes"는 컬럼명. 원자성을 가지는 태스크
      .where('id = :id', { id: postId })
      .andWhere('"deletedAt" IS NULL')
      .andWhere(visiblePostWhere('post_entity', viewerRole))
      .returning('likes') // PostgreSQL에서 현재 값 반환
      .execute();

    if (!result.affected) throw new NotFoundException('Post not found');
    return { id: postId, likes: result.raw[0].likes };
  }

  async addView(postId: number, viewerRole: RolesEnum | null = null) {
    // PostgreSQL에서 직접 증가 (동시성 안전)
    const result = await this.postRepo
      .createQueryBuilder()
      .update() // 업데이트문으로 전환
      .set({ view: () => 'view + 1' }) // 업데이트할 컬럼과 업데이트 로직
      .where('id = :id', { id: postId })
      .andWhere('"deletedAt" IS NULL')
      .andWhere(visiblePostWhere('post_entity', viewerRole))
      .returning(['view', 'readPermission', 'postVisibility'])
      .execute();

    if (!result.affected) throw new NotFoundException('Post not found');
    const row = result.raw[0];
    return {
      id: postId,
      view: effectiveVisibility(row, viewerRole).views ? row.view : null,
    };
  }

  // USER 등급 유저의 모든 포스트 삭제 (스케줄링용)
  async deletePostsByUserRole(): Promise<number> {
    const result = await this.postRepo
      .createQueryBuilder('post')
      .leftJoin('post.author', 'author')
      .delete()
      .where('author.role = :role', { role: RolesEnum.GUEST })
      .execute();

    return result.affected ?? 0;
  }

  // post.service.ts
  async deletePostsByUserId(userId: number): Promise<number> {
    const result = await this.postRepo
      .createQueryBuilder()
      .delete()
      .where('authorId > :userId', { userId })
      .execute();

    return result.affected ?? 0;
  }
}
