import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { RolesEnum } from 'src/users/const/roles.const';
import { AppearanceController } from './appearance.controller';
import { AppearanceService } from './appearance.service';
import {
  BADGE_POSITIONS,
  BADGE_STYLES,
  SERIES_LAYOUTS,
} from './const/badge.const';
import { AppearanceEntity } from './entities/appearance.entity';

describe('공개 외관 설정 API', () => {
  let app: INestApplication;
  let role: RolesEnum | null;
  const repo = { findOneBy: jest.fn(), upsert: jest.fn() };
  const card = { badgeStyle: 'NOTCH', badgePosition: 'TOP_RIGHT' };
  const defaults = { blog: { postCard: { ...card, seriesLayout: 'inline' } } };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AppearanceController],
      providers: [
        AppearanceService,
        { provide: getRepositoryToken(AppearanceEntity), useValue: repo },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx: ExecutionContext) {
          if (!role) throw new UnauthorizedException();
          ctx.switchToHttp().getRequest().user = { role };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.resetAllMocks();
    role = RolesEnum.HOST;
  });

  it('쿠키와 관계없이 매번 조회해 공개 필드만 반환한다', async () => {
    role = null;
    const changed = {
      badgeStyle: 'COMBINED',
      badgePosition: 'BOTTOM_LEFT',
      seriesLayout: 'accordion',
    };
    repo.findOneBy
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 1, ...changed, internal: true });
    await request(app.getHttpServer()).get('/appearance').expect(200, defaults);
    await request(app.getHttpServer())
      .get('/appearance')
      .set('Cookie', 'refreshToken=expired')
      .expect(200, { blog: { postCard: changed } });
    expect(repo.findOneBy).toHaveBeenCalledTimes(2);
    expect(repo.upsert).not.toHaveBeenCalled();
  });

  it.each([
    [null, 401],
    [RolesEnum.GUEST, 403],
    [RolesEnum.MEMBER, 403],
  ] as const)('%s의 변경 요청을 거절한다', async (actor, status) => {
    role = actor;
    await request(app.getHttpServer())
      .patch('/appearance')
      .send(defaults)
      .expect(status);
    expect(repo.upsert).not.toHaveBeenCalled();
  });

  it.each(SERIES_LAYOUTS)(
    'host가 배지와 시리즈 펼침 방식 %s을 함께 저장한다',
    async (seriesLayout) => {
      for (const badgeStyle of BADGE_STYLES) {
        for (const badgePosition of BADGE_POSITIONS) {
          const postCard = { badgeStyle, badgePosition, seriesLayout };
          const input = { blog: { postCard } };
          repo.upsert.mockResolvedValueOnce({ raw: [postCard] });
          await request(app.getHttpServer())
            .patch('/appearance')
            .send(input)
            .expect(200, input);
          expect(repo.upsert).toHaveBeenLastCalledWith({ id: 1, ...postCard }, [
            'id',
          ]);
        }
      }
      expect(repo.findOneBy).not.toHaveBeenCalled();
    },
  );

  it('구버전이 배지만 바꾸면 시리즈 설정을 덮어쓰지 않고 저장된 값을 반환한다', async () => {
    const postCard = { ...card, seriesLayout: 'accordion' };
    repo.upsert.mockResolvedValueOnce({ raw: [{ ...postCard, id: 1 }] });
    await request(app.getHttpServer())
      .patch('/appearance')
      .send({ blog: { postCard: card } })
      .expect(200, { blog: { postCard } });
    expect(repo.upsert).toHaveBeenCalledWith({ id: 1, ...card }, ['id']);
    expect(repo.findOneBy).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { blog: null },
    { blog: {} },
    { blog: { postCard: [card] } },
    { blog: { postCard: { badgeStyle: 'NOTCH' } } },
    { blog: { postCard: { badgePosition: 'TOP_RIGHT' } } },
    { blog: { postCard: { ...card, badgeStyle: 'B' } } },
    { blog: { postCard: { ...card, badgePosition: 'CENTER' } } },
    { blog: { postCard: { ...card, badgeStyle: ['NOTCH'] } } },
    { blog: { postCard: { ...card, badgePosition: null } } },
    { blog: { postCard: { ...card, seriesLayout: null } } },
    { blog: { postCard: { ...card, seriesLayout: 'INLINE' } } },
    { blog: { postCard: { ...card, seriesLayout: ['accordion'] } } },
    { blog: { postCard: { ...defaults.blog.postCard, extra: true } } },
    { blog: { postCard: { ...card, extra: true } } },
    { blog: { postCard: card, extra: true } },
    { ...defaults, id: 1 },
  ])('누락, 잘못된 값, 추가 필드 거절 %#', async (input) => {
    await request(app.getHttpServer())
      .patch('/appearance')
      .send(input)
      .expect(400);
    expect(repo.upsert).not.toHaveBeenCalled();
  });
});
