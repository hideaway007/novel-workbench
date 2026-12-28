import { describe, expect, it } from 'vitest';
import { ImportRequest } from '../../src/shared/studio';
import { countChars } from '../../src/shared/text';
import { importBook } from '../../src/server/db/author-library';
import { openDatabase } from '../../src/server/db/connection';
import { runMigrations } from '../../src/server/db/migrate';
import { changeVersion, manuscriptRows } from '../../src/server/db/manuscript';
import { insertRevision } from '../../src/server/writing/draft-job';
import type { StandaloneBook, StandaloneChapter } from '../../src/web/standalone/standalone-backend';
import { handleStudio } from '../../src/web/standalone/standalone-studio';

const source = '对岸没有码头。';
const body = '第一章 雨停\n　　电话响了。\n\n第二章 留言\n听筒里只有流水声。';
const branch = { action: 'branch', name: '夜班备用', body } as const;
const restore = (id: string) => ({ action: 'restore', id, version: 1, source } as const);

describe('章节备用稿保留转存预览', () => {
  it('本机原样另存、恢复并保留旧稿，AI 草稿仍按正文规则清理', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db, ':memory:');
      const { bookId } = importBook(db, ImportRequest.parse({
        title: '夜班', batch: 'spare-test', chapters: [{ title: '过河', body: source }],
      }));
      const row = () => manuscriptRows(db, bookId)[0]!;
      const chapterId = row().id;
      expect(() => changeVersion(db, chapterId, { ...branch, body: '\n　\u200B' })).toThrow('空白稿');
      const result = changeVersion(db, chapterId, branch);
      if (!('revision' in result) || typeof result.revision !== 'object') throw new Error('未返回备用稿');
      expect(result.revision).toMatchObject({ revNo: 2, body, charCount: countChars(body) });
      expect(row()).toMatchObject({ body: source, version: 1 });
      const request = restore(result.revision.id);
      expect(changeVersion(db, chapterId, request)).toMatchObject({ version: 2, body });
      expect(row()).toMatchObject({ body, version: 2 });
      expect(() => changeVersion(db, chapterId, request)).toThrow('正文已经改变');
      const stored = db.prepare('SELECT body FROM chapter_revisions WHERE chapter_id=? ORDER BY rev_no').all(chapterId);
      expect(stored).toEqual([{ body: source }, { body }, { body: source }, { body }]);
      const generated = insertRevision(db, { chapterId, kind: 'draft', rawBody: body });
      expect(generated.body).toBe('电话响了。\n第二章 留言\n听筒里只有流水声。');
    } finally {
      db.close();
    }
  });

  it('离线版对章节标题、Markdown 标题和排版同样按预览存取', () => {
    const ch: StandaloneChapter = {
      id: 'chapter', book_id: 'book', unit_id: 'unit', seq: 1, title: '过河', beat: '', is_key: 0,
      target_chars: 1000, status: 'in_review', published_at: null, confirmed_outline_id: null,
      final_revision_id: null, revisions: [], proposals: [], findings: [], checkRuns: [],
      workspace: { chapter_id: 'chapter', version: 1, body: source, base_revision_id: 'start' },
    };
    const book = { id: 'book', chapters: [ch] } as StandaloneBook;
    const unavailable = (): never => { throw new Error('意外操作'); };
    const request = (data: Record<string, unknown>) => handleStudio(
      '/api/chapters/chapter/versions', 'POST', new URLSearchParams(), data, {
        state: { books: [book], providers: [], coreRolesConfigured: false, seqCounter: 0 },
        uid: prefix => prefix + ch.revisions.length, book: () => book, find: () => ({ book, ch }),
        summary: unavailable, create: unavailable,
      },
    );
    expect(() => request({ ...branch, body: '\n　\u200B' })).toThrow('空白稿');
    request(branch);
    expect(ch.revisions[0]).toMatchObject({ body, charCount: countChars(body) });
    expect(ch.workspace?.body).toBe(source);
    const original = restore(ch.revisions[0]!.id);
    request(original);
    expect(ch.workspace).toMatchObject({ version: 2, body });
    expect(ch.revisions.map(r => r.body)).toEqual([body, source, body]);
    expect(() => request(original)).toThrow('正文已变动');
    const markdown = '# 片段\n\n　　电话响了。';
    request({ ...branch, body: markdown });
    expect(ch.revisions.at(-1)?.body).toBe(markdown);
  });
});
