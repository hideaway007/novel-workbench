import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { createDeterministicMockEmbedder, MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { getWikiPageDetail, getWikiPages, rebuildWikiForBook } from '../../src/server/memory/wiki.js';
import { rrfMerge, searchBookMemory } from '../../src/server/retrieval/hybrid.js';
import { indexChapterEmbeddings, invalidateVectorCache } from '../../src/server/retrieval/vector.js';

describe('混合检索与双视图 Wiki', () => {
  const dirs: string[] = [];
  afterEach(() => {
    invalidateVectorCache();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('RRF 混合排序与双字+向量检索正常，且写作视图搜索不泄露隐藏身份账本', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-rag-'));
    dirs.push(tmpDir);
    const db = openDatabase(path.join(tmpDir, 'workbench.sqlite'));
    runMigrations(db, tmpDir);
    const imp = importMiniBook(db, loadMiniBookFixture(path.resolve('fixtures/mini-book.json')));

    const secrets = createSecretsStore(tmpDir);
    const mock = new MockLlmController();
    upsertProvider(db, secrets, { id: 'm', label: 'M', type: 'openai-compatible', baseURL: 'http://127.0.0.1:1/v1', apiKey: 'k' });
    updateModelsSettings(db, {
      applyToAllCore: {
        providerId: 'm', model: 'm1', contextWindow: 32000, maxOutputTokens: 2000,
        temperature: null, structuredMode: 'prompt', priceInputPerM: null, priceOutputPerM: null,
      },
      roles: {
        planner: null, writer: null, extractor: null, checker: null, reader: null, wiki: null,
        embedder: {
          providerId: 'm', model: 'embed-v1', contextWindow: 8000, maxOutputTokens: 500,
          temperature: null, structuredMode: 'prompt', priceInputPerM: null, priceOutputPerM: null,
        },
      },
    });
    const gateway = new LlmGateway({
      db,
      secrets,
      modelResolver: () => mock.createModel('m', 'm1'),
      embeddingResolver: () => createDeterministicMockEmbedder(32, 'embed-v1'),
    });

    for (const chId of imp.chapterIds.values()) {
      await indexChapterEmbeddings(db, gateway, imp.bookId, chId);
    }

    const rrf = rrfMerge([
      [{ id: 10, source: 'fts' }, { id: 20, source: 'fts' }],
      [{ id: 20, source: 'vector' }, { id: 30, source: 'vector' }],
    ]);
    expect(rrf[0]!.id).toBe(20);
    expect(rrf[0]!.matchedBy).toEqual(['fts', 'vector']);

    const res = await searchBookMemory({
      db, gateway, bookId: imp.bookId, queries: ['玉佩'], asOf: 5, view: 'writer',
    });
    expect(res.usedVector).toBe(true);
    expect(res.chunks.some((c) => c.seq === 1)).toBe(true);
    // 写作视图搜索“沈岳”不应搜出“黑袍人夺走玉佩”这条隐藏账本
    const shenSearch = await searchBookMemory({
      db, gateway, bookId: imp.bookId, queries: ['沈岳'], asOf: 2, view: 'writer',
    });
    expect(shenSearch.events.some((e) => e.summary.includes('黑袍人'))).toBe(false);
    db.close();
  });

  it('Wiki 作者版与写作版独立生成，剔除无效引用句，input_hash 相同则跳过', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-wiki-'));
    dirs.push(tmpDir);
    const db = openDatabase(path.join(tmpDir, 'workbench.sqlite'));
    runMigrations(db, tmpDir);
    const imp = importMiniBook(db, loadMiniBookFixture(path.resolve('fixtures/mini-book.json')));

    const secrets = createSecretsStore(tmpDir);
    const mock = new MockLlmController();
    upsertProvider(db, secrets, { id: 'm', label: 'M', type: 'openai-compatible', baseURL: 'http://127.0.0.1:1/v1', apiKey: 'k' });
    updateModelsSettings(db, {
      applyToAllCore: {
        providerId: 'm', model: 'm1', contextWindow: 32000, maxOutputTokens: 2000,
        temperature: null, structuredMode: 'prompt', priceInputPerM: null, priceOutputPerM: null,
      },
    });
    mock.setDefault('wiki_section', {
      json: {
        sentences: [
          { text: '林凡在后山拾得玉佩。', sources: ['S1'] },
          { text: '这一句引用了不存在的编号。', sources: ['S999'] },
        ],
      },
    });

    const gateway = new LlmGateway({ db, secrets, modelResolver: () => mock.createModel('m', 'm1') });
    const run1 = await rebuildWikiForBook({ db, gateway, bookId: imp.bookId, asOf: 5 });
    expect(run1.rebuilt).toBeGreaterThan(0);

    // 再次运行相同数据 => 全部命中 input_hash 跳过
    const run2 = await rebuildWikiForBook({ db, gateway, bookId: imp.bookId, asOf: 5 });
    expect(run2.rebuilt).toBe(0);
    expect(run2.skipped).toBeGreaterThan(0);

    const writerPages = getWikiPages(db, imp.bookId, 5, 'writer');
    expect(writerPages.length).toBeGreaterThan(0);
    const detail = getWikiPageDetail(db, imp.bookId, 'entity', imp.entityIds.get('E1')!, 5, 'writer');
    expect(detail.sections).toHaveLength(1);
    // 无效引用 S999 句已被剔除
    expect(detail.sections[0]!.sentences).toHaveLength(1);

    // 查看较早章节（seq=2 < seq_to=5）时不得透出，提示未生成到这一章
    const earlyDetail = getWikiPageDetail(db, imp.bookId, 'entity', imp.entityIds.get('E1')!, 2, 'writer');
    expect(earlyDetail.sections).toHaveLength(0);
    expect(earlyDetail.notice).toBe('本卷说明尚未生成到这一章');

    db.close();
  });
});
