import { ROLES_KEY } from 'src/auth/decorators/roles.decorator';
import { RolesEnum } from 'src/users/const/roles.const';
import { Test, TestingModule } from '@nestjs/testing';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';

describe('PostsController', () => {
  let controller: PostsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PostsController],
      providers: [PostsService],
    })
      .useMocker(() => ({}))
      .compile();

    controller = module.get<PostsController>(PostsController);
  });

  it('편집용 회차 목록은 HOST에게만 허용한다', () => {
    expect(Reflect.getMetadata(ROLES_KEY, controller.findSeries)).toEqual([
      RolesEnum.HOST,
    ]);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
