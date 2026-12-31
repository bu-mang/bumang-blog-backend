import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultPostAccess } from '../posts/util/postVisibility';
import { loadPair } from './import-revision-pair';

const postAccess = defaultPostAccess(null);
const info = {
  preset: 'info',
  listed: true,
  title: true,
  preview: true,
  thumbnail: true,
  tags: true,
  category: true,
  date: true,
  views: true,
};

function readCopies(access: object) {
  const directory = mkdtempSync(join(tmpdir(), 'post-copy-'));
  try {
    const hashes = ['v1.json', 'v2.json'].map((name, index) => {
      const data = JSON.stringify({
        id: 1,
        title: '이관 시험',
        category: { id: 2 },
        tags: [],
        content: JSON.stringify([
          {
            type: 'paragraph',
            id: 'a',
            content: [{ type: 'text', text: String(index) }],
          },
        ]),
        maskedBlockIds: [],
        blockAudienceMap: {},
        createdAt: '2026-01-01',
        contentUpdatedAt: index ? '2026-01-02' : null,
        ...access,
      });
      writeFileSync(join(directory, name), data);
      return createHash('sha256').update(data).digest('hex') + '  ' + name;
    });
    writeFileSync(join(directory, 'SHA256SUMS'), hashes.join('\n'));
    return loadPair(directory, 1);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

it('이전 형식과 현재 형식의 전체 공개 사본을 동일한 권한으로 읽는다', () => {
  const { body, ...metadata } = postAccess;
  for (const access of [
    { readPermission: null, postVisibility: info },
    { readPermission: null, postVisibility: { version: 2, ...metadata } },
    { postAccess },
    { postAccess, readPermission: null },
  ]) {
    const pair = readCopies(access);
    expect(pair.before.postAccess).toEqual(postAccess);
    expect(pair.after.postAccess.body).toBe(body);
  }
});

it('권한이 불분명하거나 한 항목이라도 비공개인 사본은 이관하지 않는다', () => {
  for (const access of [
    { readPermission: null },
    { postVisibility: info },
    { postAccess, readPermission: 'host' },
    { postAccess, blockAudienceMap: { a: [4] } },
    { postAccess: { ...postAccess, title: 'guest' } },
    {
      readPermission: null,
      postVisibility: { ...info, preset: 'custom', listed: false },
    },
  ])
    expect(() => readCopies(access)).toThrow();
});
