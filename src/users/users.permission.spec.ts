// 가입만 한 사람이 관리자가 되거나 남의 정보를 가져가지 못하는지 — 실제 HTTP 요청으로 본다.
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { CommentsService } from 'src/comments/comments.service';
import { CommentEntity } from 'src/comments/entities/comment.entity';
import { AppLoggerService } from 'src/logger/app-logger.service';
import { PostEntity } from 'src/posts/entities/post.entity';
import { PostsService } from 'src/posts/posts.service';
import { RolesEnum } from './const/roles.const';
import { UserEntity } from './entities/user.entity';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

describe('회원 API 권한', () => {
  let app: INestApplication;
  let me: { userId: number; role: RolesEnum };
  const stored = Object.assign(new UserEntity(), {
    id: 7,
    nickname: 'tester',
    email: 'tester@example.com',
    password: 'HASH-VALUE',
    role: RolesEnum.GUEST,
  });
  const userRepo = {
    find: jest.fn(async () => [stored]),
    findOne: jest.fn(async ({ where }) => (where.id ? stored : null)),
    update: jest
      .fn<Promise<{ affected: number }>, [number, object]>()
      .mockResolvedValue({ affected: 1 }),
    create: jest.fn((v) => v),
    save: jest.fn(async (v) => ({ ...v, id: 8 })),
  };
  const countRepo = {
    createQueryBuilder: jest.fn().mockReturnThis(),
    innerJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: async () => 0,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        UsersService,
        { provide: getRepositoryToken(UserEntity), useValue: userRepo },
        { provide: getRepositoryToken(PostEntity), useValue: countRepo },
        { provide: getRepositoryToken(CommentEntity), useValue: countRepo },
        { provide: AppLoggerService, useValue: { logUser: jest.fn() } },
        { provide: PostsService, useValue: {} },
        { provide: CommentsService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = me;
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    // main.ts와 같은 설정
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: false,
        transform: true,
      }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    me = { userId: 7, role: RolesEnum.GUEST };
  });

  it('내 정보 수정에서 role과 password는 저장되지 않는다', async () => {
    await request(app.getHttpServer())
      .patch('/users/7')
      .send({ nickname: 'newname', role: 'host', password: 'plain-text' })
      .expect(200);
    const saved = userRepo.update.mock.calls[0][1];
    expect(JSON.parse(JSON.stringify(saved))).toEqual({ nickname: 'newname' });
  });

  it('role만 보내면 거절하고 아무것도 저장하지 않는다', async () => {
    await request(app.getHttpServer())
      .patch('/users/7')
      .send({ role: 'host' })
      .expect(400);
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it('남의 정보는 고치지 못한다', async () => {
    await request(app.getHttpServer())
      .patch('/users/1')
      .send({ nickname: 'x' })
      .expect(403);
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it.each([RolesEnum.GUEST, RolesEnum.MEMBER])(
    '%s는 계정을 만들거나 전체 회원을 볼 수 없다',
    async (role) => {
      me.role = role;
      await request(app.getHttpServer())
        .post('/users')
        .send({
          nickname: 'x',
          email: 'x@example.com',
          password: 'secret1',
          role: 'host',
        })
        .expect(403);
      await request(app.getHttpServer()).get('/users').expect(403);
      expect(userRepo.save).not.toHaveBeenCalled();
    },
  );

  it('host가 봐도 비밀번호 해시는 나가지 않는다', async () => {
    me = { userId: 1, role: RolesEnum.HOST };
    const res = await request(app.getHttpServer()).get('/users').expect(200);
    expect(res.text).toContain('tester');
    expect(res.text).not.toContain('HASH-VALUE');
  });
});
