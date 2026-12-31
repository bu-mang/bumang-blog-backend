import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { saveWithSeries } from './post-series';
import { In, LessThan, MoreThan, QueryFailedError, Repository } from 'typeorm';
import { PostEntity } from './entities/post.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { CreatePostDto } from './dto/create-post.dto';
import { UserEntity } from 'src/users/entities/user.entity';
import { TagsEntity } from 'src/tags/entities/tag.entity';
import { CategoryEntity } from 'src/categories/entities/category.entity';
import { UpdatePostDto } from './dto/update-post.dto';
import { PostListItemResponseDto } from './dto/post-list-item-response.dto';
import { PaginatedResponseDto } from 'src/common/dto/pagenated-response.dto';
import { CreatePostResponseDto } from './dto/create-post-response.dto';
import { UpdatePostResponseDto } from './dto/update-post-response.dto';
import { DeletePostResponseDto } from './dto/delete-post-response.dto';
import { canReadPost } from './util/canReadPost';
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

  private listQuery() {
    return this.postRepo
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.series', 'series')
      .leftJoinAndSelect('post.category', 'category')
      .leftJoinAndSelect('category.group', 'group')
      .leftJoinAndSelect('post.author', 'user')
      .leftJoinAndSelect('post.tags', 'tag')
      .where('post.deletedAt IS NULL');
  }

  private listDtos(posts: PostEntity[], viewerRole: RolesEnum | null) {
    return posts.map((post) => {
      post.tags = [...(post.tags ?? [])].sort((a, b) =>
        a.title.localeCompare(b.title),
      );
      return PostListItemResponseDto.fromEntity(post, viewerRole);
    });
  }

  async findSeriesEpisodes(
    seriesId: number,
    viewerRole: RolesEnum | null = null,
  ): Promise<PostListItemResponseDto[]> {
    const posts = await this.listQuery()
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
    return this.listDtos(posts, viewerRole).map((dto) => ({
      ...dto,
      seriesCount: posts.length,
    }));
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

    const query = this.listQuery();

    // 필터링: 그룹 or 카테고리 or 태그 or 분류 (각각 slug 우선, 없으면 구버전 id)
    if (groupSlug) {
      query.andWhere('group.slug = :groupSlug', { groupSlug });
    } else if (categorySlug) {
      query.andWhere('category.slug = :categorySlug', { categorySlug });
    } else if (hasTagSlugs) {
      query.andWhere('tag.slug IN (:...tagSlugs)', { tagSlugs });
    } else if (groupId) {
      query.andWhere('group.id = :groupId', { groupId });
    } else if (categoryId) {
      query.andWhere('category.id = :categoryId', { categoryId });
    } else if (hasTagIds) {
      query.andWhere('tag.id IN (:...tagIds)', { tagIds });
    } else if (type === 'dev' || type === 'life') {
      query.andWhere('post.type = :type', { type });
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
      const targetTags = await this.tagRepo.find({
        where: { slug: In(tagSlugs) },
      });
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
      const targetTags = await this.tagRepo.find({
        where: { id: In(tagIds) },
      });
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
      readPermission,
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
    const allGroupIds = collectGroupIds(normalizedBlockAudience);
    if (allGroupIds.length > 0) {
      await this.userGroupsService.assertGroupsExist(allGroupIds);
    }

    const post = this.postRepo.create({
      title,
      content,
      previewText,
      readPermission,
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
      await saveWithSeries(this.postRepo, post, createPostDto, user.role);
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

    if (!post) {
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
      return PostDetailResponseDto.fromEntity(post, {
        includeBlockAudienceMap: true,
        blockAudienceLabels,
      });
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

    return PostDetailResponseDto.fromEntity(post, {
      content: maskedJson,
      maskedBlockIds,
      blockAudienceLabels,
    });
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

    if (!post) {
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
      relations: ['series', 'category', 'comments', 'tags', 'category.group'],
    });

    if (!existingPost) {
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

    if (typeof title !== 'string' || title === '') {
      throw new BadRequestException('Invalid Title');
    }

    existingPost.title = title;

    if (typeof content !== 'string' || content === '') {
      throw new BadRequestException('Invalid Content');
    }

    existingPost.content = content;

    const existingCategory = await this.categoryRepo.findOne({
      where: { id: categoryId },
      relations: ['group'],
    });

    if (typeof previewText !== 'string') {
      throw new BadRequestException('Invalid PreviewText');
    }

    existingPost.previewText = previewText;

    if (!existingCategory) {
      throw new NotFoundException(
        `Category with ID ${categoryId} does not exist`,
      );
    }

    existingPost.category = existingCategory;

    // 수정할 때마다 그룹으로 다시 정한다. 예전엔 Life로 옮길 때만 바꿔서, Life 밖으로 빼도 life로 남았다.
    existingPost.type = postTypeOfGroup(existingCategory.group?.slug);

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

    existingPost.tags = validTags;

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

    if (typeof thumbnailUrl === 'string') {
      existingPost.thumbnailUrl = thumbnailUrl;
    }

    if (blockAudienceMap !== undefined) {
      const allGroupIds = collectGroupIds(blockAudienceMap);
      if (allGroupIds.length > 0) {
        await this.userGroupsService.assertGroupsExist(allGroupIds);
      }
      existingPost.blockAudienceMap = blockAudienceMap;
    }

    await saveWithSeries(this.postRepo, existingPost, dto, currentUser.role);

    return UpdatePostResponseDto.fromEntity(existingPost);
  }

  // 8. 특정 포스트 삭제
  async deletePost(id: number, user: CurrentUserDto) {
    const existingPost = await this.postRepo.findOne({
      where: { id },
    });

    if (!existingPost) {
      throw new NotFoundException(`Post with ID ${id} does not exist`);
    }

    const userRole = user?.role;
    if (!canCreateOrUpdatePost(existingPost.readPermission, userRole)) {
      throw new ForbiddenException(
        'You do not have permission to delete this post.',
      );
    }

    await saveWithSeries(this.postRepo, existingPost, {}, userRole, true);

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

    const tagIds = targetPost.tags.map((tag) => tag.id);
    const categoryId = targetPost.category.id;
    const groupId = targetPost.category.group.id;

    // 1단계: 점수만 계산해 상위 3개의 id를 고른다.
    const query = this.postRepo
      .createQueryBuilder('post')
      .leftJoin('post.tags', 'tag')
      .leftJoin('post.category', 'category')
      .leftJoin('category.group', 'group')
      .where('post.id != :id', { id: postId }) // 자기 제외
      .andWhere('post.deletedAt IS NULL') // soft-deleted 글 제외
      // 추천 순위는 유지하고 각 글의 열람 권한에 따라 응답에서 제목과 미리보기를 가린다.
      .select('post.id', 'id')
      .addSelect(
        // 유사도 점수 계산: "타겟 글과 겹치는 태그 수" * 10 + 카테고리 일치 시 5점 + 그룹 일치 시 1점
        // 태그가 없으면 IN () 이 깨지므로, 겹치는 태그 점수를 0으로 고정한다.
        `
        ${
          tagIds.length
            ? 'COUNT(DISTINCT CASE WHEN tag.id IN (:...tagIds) THEN tag.id END) * 10'
            : '0'
        } +
        CASE WHEN category.id = :categoryId THEN 5 ELSE 0 END +
        CASE WHEN group.id = :groupId THEN 1 ELSE 0 END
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
    const postById = new Map(
      this.listDtos(posts, viewerRole).map((post) => [post.id, post]),
    );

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

    if (!currentPost) {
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

    return {
      previous: prevPost
        ? PostListItemResponseDto.fromEntity(prevPost, currentUser?.role)
        : null,
      next: nextPost
        ? PostListItemResponseDto.fromEntity(nextPost, currentUser?.role)
        : null,
    };
  }

  async addLikes(postId: number) {
    // 존재 여부 확인
    const existingPost = await this.postRepo.findOne({ where: { id: postId } });

    if (!existingPost) {
      throw new NotFoundException(`Post with ID ${postId} does not exist`);
    }

    // PostgreSQL에서 직접 증가 (동시성 안전)
    const result = await this.postRepo
      .createQueryBuilder()
      .update()
      .set({ likes: () => 'likes + 1' }) // ← 꼭 따옴표 필요: "likes"는 컬럼명. 원자성을 가지는 태스크
      .where('id = :id', { id: postId })
      .returning('likes') // PostgreSQL에서 현재 값 반환
      .execute();

    return { id: postId, likes: result.raw[0].likes };
  }

  async addView(postId: number) {
    const existingPost = await this.postRepo.findOne({ where: { id: postId } });

    if (!existingPost) {
      throw new NotFoundException(`Post with ID ${postId} does not exist`);
    }

    // PostgreSQL에서 직접 증가 (동시성 안전)
    const result = await this.postRepo
      .createQueryBuilder()
      .update() // 업데이트문으로 전환
      .set({ view: () => 'view + 1' }) // 업데이트할 컬럼과 업데이트 로직
      .where('id = :id', { id: postId })
      .returning('view') // 따로 select문을 쓰지 않아도 현재 값 반환. POSTGRESQL의 고유 문법
      .execute();

    return { id: postId, view: result.raw[0].view };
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
