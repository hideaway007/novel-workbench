import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createBook, createChapter, createUnit, createVolume } from '../../src/server/db/planning-repo.js';
import { computeUnitHealthMetrics, recordLearnedPreferenceCandidates } from '../../src/server/health/health.js';
import { createApp } from '../../src/server/http/app.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { insertRevision } from '../../src/server/writing/draft-job.js';

const tempDirs: string[] = [];

function createEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-stage6-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'workbench.db');
  const db: SqliteDb = openDatabase(dbPath);
  runMigrations(db, dir);
  const secrets = createSecretsStore(dir);
  const mock = new MockLlmController();
  const gateway = new LlmGateway({ db, secrets, modelResolver: () => mock.createModel() });
  const jobs = new JobExecutor({ db });
  const app = createApp({
    db,
    dataDir: dir,
    dbPath,
    runtime: 'web',
    version: '0.1.0',
    secrets,
    gateway,
    jobs,
    webDistDir: null,
  });
  return { db, app };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('阶段 6：单元体检、偏好学习门槛与逐字导出', () => {
  it('30 章合成数据体检指标与手算完全一致', () => {
    const { db } = createEnv();
    const { id: bookId } = createBook(db, { title: '三十章体检书' });
    const vol = createVolume(db, { bookId, title: '第一卷' }) as { id: string };
    const unit = createUnit(db, { volumeId: vol.id, title: '测试单元' }) as { id: string };

    // 30 章：每 5 章（第 5、10、15、20、25、30 章）一次爽点 → 爽点间隔全为 5
    // 第 1~2 章连续相同钩子 reveal
    for (let i = 1; i <= 30; i++) {
      const ch = createChapter(db, { unitId: unit.id, title: `章${i}` }) as { id: string };
      const rev = insertRevision(db, { chapterId: ch.id, kind: 'final', rawBody: `第${i}章正文内容。` });
      db.prepare(`UPDATE chapters SET status = 'committed', final_revision_id = ? WHERE id = ?`).run(rev.id, ch.id);
      const digest = {
        summary: `第${i}章摘要`,
        keyEvents: [],
        presentEntities: [],
        storyTimeText: '',
        storyDayStart: i,
        storyDayEnd: i,
        hookType: i <= 2 ? 'reveal' : i % 2 === 0 ? 'crisis' : 'choice',
        payoffs: i % 5 === 0 ? ['victory'] : ['none'],
        conflictType: 'verbal',
        openingType: 'action',
        endingType: 'cliffhanger',
        pace: 'medium',
        dominantEmotion: '紧张',
        trope: '日常',
      };
      db.prepare(`INSERT INTO chapter_digests (chapter_id, revision_id, seq, digest_json, created_at) VALUES (?, ?, ?, ?, datetime('now'))`).run(
        ch.id,
        rev.id,
        i,
        JSON.stringify(digest),
      );
    }

    const metrics = computeUnitHealthMetrics(db, bookId, 1, 30);
    expect(metrics.chapterCount).toBe(30);
    expect(metrics.payoffGaps).toEqual([5, 5, 5, 5, 5]);
    expect(metrics.maxPayoffGap).toBe(5);
    expect(metrics.hookDistribution.reveal).toBe(2);
    expect(metrics.consecutiveRepeats.some((r) => r.field === '章末钩子' && r.seqFrom === 1 && r.seqTo === 2)).toBe(true);
    db.close();
  });

  it('偏好学习仅在 >=2 章支持后才提示作者，拒绝后永不再提出', async () => {
    const { db, app } = createEnv();
    const { id: bookId } = createBook(db, { title: '偏好书' });

    // 第 1 章提出候选规则 → 默认接口不得显示
    recordLearnedPreferenceCandidates(db, bookId, 1, [
      { category: 'wording', rule: '少用不禁直接写动作', matchesExisting: null, examples: [{ before: '他不禁一愣', after: '他一愣', seq: 1 }] },
    ]);
    let res = await app.request(`/api/books/${bookId}/preferences`, { headers: { Host: '127.0.0.1:3456' } });
    let data = (await res.json()) as { preferences: Array<{ id: string; rule: string; readyToPrompt: boolean }> };
    expect(data.preferences).toHaveLength(0);

    // 第 2 章再次支持 → 浮出提示
    recordLearnedPreferenceCandidates(db, bookId, 2, [
      { category: 'wording', rule: '少用不禁直接写动作', matchesExisting: null, examples: [{ before: '她不禁叹气', after: '她叹气', seq: 2 }] },
    ]);
    res = await app.request(`/api/books/${bookId}/preferences`, { headers: { Host: '127.0.0.1:3456' } });
    data = (await res.json()) as { preferences: Array<{ id: string; rule: string; readyToPrompt: boolean }> };
    expect(data.preferences).toHaveLength(1);
    expect(data.preferences[0]!.readyToPrompt).toBe(true);

    // 作者拒绝 → 即使第 3 章再次命中也绝不再浮出
    const prefId = data.preferences[0]!.id;
    await app.request(`/api/books/${bookId}/preferences/${prefId}`, {
      method: 'PATCH',
      headers: { Host: '127.0.0.1:3456', Origin: 'http://127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected' }),
    });
    recordLearnedPreferenceCandidates(db, bookId, 3, [
      { category: 'wording', rule: '少用不禁直接写动作', matchesExisting: null, examples: [{ before: '他不禁退后', after: '他退后', seq: 3 }] },
    ]);
    res = await app.request(`/api/books/${bookId}/preferences`, { headers: { Host: '127.0.0.1:3456' } });
    data = (await res.json()) as { preferences: Array<{ id: string; rule: string; readyToPrompt: boolean }> };
    expect(data.preferences).toHaveLength(0);
    db.close();
  });

  it('导出 TXT 与各章定稿逐字一致', async () => {
    const { db, app } = createEnv();
    const { id: bookId } = createBook(db, { title: '导出校验书' });
    const vol = createVolume(db, { bookId, title: '第一卷' }) as { id: string };
    const unit = createUnit(db, { volumeId: vol.id, title: '第一单元' }) as { id: string };
    const texts = ['雨夜推门，灯影摇晃。\n桌上放着一封旧信。', '天亮时，巷口传来马蹄声。\n他收好信纸起身出门。'];
    texts.forEach((t, i) => {
      const ch = createChapter(db, { unitId: unit.id, title: `章${i + 1}` }) as { id: string };
      const rev = insertRevision(db, { chapterId: ch.id, kind: 'final', rawBody: t });
      db.prepare(`UPDATE chapters SET status = 'committed', final_revision_id = ? WHERE id = ?`).run(rev.id, ch.id);
    });

    const expRes = await app.request(`/api/books/${bookId}/export?format=txt&titles=0`, {
      headers: { Host: '127.0.0.1:3456' },
    });
    expect(expRes.status).toBe(200);
    expect(await expRes.text()).toBe(texts.join('\n\n'));
    db.close();
  });
});
