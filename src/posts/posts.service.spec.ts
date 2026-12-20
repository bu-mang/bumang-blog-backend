import { getRepositoryToken } from '@nestjs/typeorm';
import { PostEntity } from './entities/post.entity';
import { Test, TestingModule } from '@nestjs/testing';
import { PostsService } from './posts.service';

describe('PostsService', () => {
  const query = jest.fn().mockResolvedValue([]);
  let service: PostsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PostsService,
        { provide: getRepositoryToken(PostEntity), useValue: { query } },
      ],
    })
      .useMocker(() => ({}))
      .compile();

    service = module.get<PostsService>(PostsService);
  });

  it('연재 편집 목록은 본문 없이 slug와 회차 순으로 정렬한다', async () => {
    await service.findSeries();
    expect(query).toHaveBeenCalledTimes(1);
    const sql = query.mock.calls[0][0];
    expect(sql).toContain('ORDER BY s.slug, p.episode');
    expect(sql).not.toMatch(/content|\*/);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
