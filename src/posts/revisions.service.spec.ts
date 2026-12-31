import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RolesEnum } from 'src/users/const/roles.const';
import { UserEntity } from 'src/users/entities/user.entity';
import { PostEntity } from './entities/post.entity';
import { PostRevisionEntity } from './entities/post-revision.entity';
import { openManuscript, RevisionsService } from './revisions.service';
import { insertRevisionAudience } from './revision-audience';
import { UserGroupEntity } from 'src/user-groups/entities/user-group.entity';
import { defaultPostAccess, POST_ACCESS_KEYS } from './util/postVisibility';

const open = {
  postAccess: defaultPostAccess(null),
  blockAudienceMap: {},
  content: JSON.stringify([
    {
      type: 'paragraph',
      id: 'p',
      content: [{ text: '공개 원고', type: 'text' }],
    },
  ]),
};

it('공개 판본에 그룹·인라인·표 마스크가 있거나 문서 형식을 모르면 공개하지 않는다', () => {
  expect(openManuscript(open)).toBe(true);
  for (const key of POST_ACCESS_KEYS)
    expect(
      openManuscript({
        ...open,
        postAccess: { ...open.postAccess, [key]: 'guest' },
      }),
    ).toBe(false);
  expect(openManuscript({ ...open, blockAudienceMap: undefined })).toBe(false);
  expect(openManuscript({ ...open, blockAudienceMap: { p: [1] } })).toBe(false);
  const cell = { content: [{ type: 'text', styles: { masked: '3' } }] };
  for (const content of [
    '{',
    '[]',
    '{}',
    JSON.stringify([{ type: 'table', content: { rows: [{ cells: [cell] }] } }]),
    JSON.stringify([{ type: 'paragraph', children: [cell] }]),
  ])
    expect(openManuscript({ ...open, content })).toBe(false);
});

const socket = process.env.BLOG_TEST_SOCKET;
const pgTest = /^\/private\/tmp\/blog-order\.[a-zA-Z0-9]+$/.test(socket ?? '')
  ? it
  : it.skip;

pgTest(
  '작성자 전용 이력, 같은 판에서 하나만 선택, 동시 공개 충돌, 권한·삭제·철회 후 접근 차단',
  async () => {
    const db = await new DataSource({
      type: 'postgres',
      host: socket,
      port: 57986,
      username: 'postgres',
      database: 'postgres',
      entities: [__dirname + '/../*/entities/*.entity.ts'],
      synchronize: true,
    }).initialize();
    const tx = db.createQueryRunner();
    await tx.startTransaction();
    try {
      const m = tx.manager;
      const author = await m.save(UserEntity, {
        nickname: 'editions',
        email: 'editions@example.invalid',
        password: 'demo',
        role: RolesEnum.HOST,
      });
      const user = {
        userId: author.id,
        email: author.email,
        role: author.role,
      };
      const post = await m.save(PostEntity, {
        ...open,
        author,
        title: '최신 글',
        currentEdition: 2,
        currentRevision: 3,
        editVersion: 3,
      });
      const id = post.id;
      const revision = async (n: number) =>
        m.save(PostRevisionEntity, {
          ...open,
          postId: id,
          revisionNo: n,
          editionNo: n === 3 ? 2 : 1,
          title: '원고' + n,
          agents: ['editor'],
          changeNote: '비공개 편집 메모',
        });
      const a = await revision(1),
        b = await revision(2);
      const latest = await revision(3);
      const service = new RevisionsService({
        transaction: (mode, work) => (work ?? mode)(m),
      } as unknown as DataSource);
      const other = { ...user, userId: author.id + 1 };
      await expect(service.history(id, other)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.revision(id, 1, other)).rejects.toThrow(
        NotFoundException,
      );
      expect(
        (await service.history(id, user)).items.map((i) => i.revisionNo),
      ).toEqual([3, 2, 1]);
      expect((await service.revision(id, 1, user)).changeNote).toBe(
        '비공개 편집 메모',
      );
      expect(await service.editions(id)).toEqual([]);
      await expect(service.edition(id, 1)).rejects.toThrow(NotFoundException);
      const opts = { editVersion: 3, isPublic: true, expectedPublicId: null };
      await expect(service.visibility(id, 1, other, opts)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.visibility(id, 3, user, opts)).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        service.visibility(id, 1, user, { ...opts, editVersion: 2 }),
      ).rejects.toThrow(ConflictException);
      await service.visibility(id, 1, user, opts);
      expect((await service.editions(id)).map((e) => e.title)).toEqual([
        '원고1',
      ]);
      const publicCopy = await service.edition(id, 1);
      expect(Object.keys(publicCopy).sort()).toEqual([
        'content',
        'createdAt',
        'currentEdition',
        'editionNo',
        'isBaseline',
        'postId',
        'title',
      ]);
      await expect(service.visibility(id, 2, user, opts)).rejects.toThrow(
        ConflictException,
      );
      await service.visibility(id, 2, user, {
        ...opts,
        expectedPublicId: a.id,
      });
      expect((await service.edition(id, 1)).title).toEqual('원고2');
      await service.visibility(id, 2, user, {
        ...opts,
        isPublic: false,
        expectedPublicId: b.id,
      });
      await expect(service.edition(id, 1)).rejects.toThrow(NotFoundException);
      const group = await m.save(UserGroupEntity, {
        name: '이력 그룹',
        slug: 'editions',
      });
      const blockAudienceMap = { p: [group.id] };
      await insertRevisionAudience(m, a.id, blockAudienceMap);
      expect(await service.revision(id, 1, user)).toMatchObject({
        blockAudienceMap,
        postAccess: open.postAccess,
      });
      expect((await service.revision(id, 2, user)).blockAudienceMap).toEqual(
        {},
      );
      await expect(service.visibility(id, 1, user, opts)).rejects.toThrow(
        BadRequestException,
      );
      await service.visibility(id, 2, user, opts);
      await m.update(PostEntity, id, {
        postAccess: defaultPostAccess(RolesEnum.HOST),
      });
      await expect(service.editions(id)).rejects.toThrow(NotFoundException);
      await expect(service.edition(id, 1)).rejects.toThrow(NotFoundException);
      await m.update(PostEntity, id, { postAccess: open.postAccess });
      await insertRevisionAudience(m, latest.id, blockAudienceMap);
      await expect(service.edition(id, 1)).rejects.toThrow(NotFoundException);
      // 잘못된 이력 번호를 제한 없는 글로 간주하지 않는다.
      await m.delete(PostRevisionEntity, latest.id);
      await expect(service.edition(id, 1)).rejects.toThrow(NotFoundException);
      await m.softDelete(PostEntity, id);
      await expect(service.history(id, user)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.edition(id, 1)).rejects.toThrow(NotFoundException);
    } finally {
      await tx.rollbackTransaction();
      await tx.release();
      await db.destroy();
    }
  },
  20000,
);
