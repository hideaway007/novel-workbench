import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChapterContract } from '../../src/shared/contracts.js';
import { countChars } from '../../src/shared/text.js';
import { openDatabase } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createChapter } from '../../src/server/db/planning-repo.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { confirmChapterOutline, registerChapterPlanningJobs } from '../../src/server/planning/propose-outlines.js';
import { chapterBand, endsCleanly, sceneBudget, suitableEdit } from '../../src/server/writing/chapter-length.js';
import {
  computeEffectiveSceneTargets, pasteAuthorDraft, registerDraftChapterJob,
} from '../../src/server/writing/draft-job.js';

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()?.(); });

function fixture(target: number, weights = [target]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chapter-length-'));
  const db = openDatabase(path.join(dir, 'library.sqlite'));
  cleanup.push(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  runMigrations(db, dir);
  const secrets = createSecretsStore(dir);
  const mock = new MockLlmController();
  const gateway = new LlmGateway({ db, secrets, modelResolver: () => mock.createModel(), retryBaseDelayMs: 1 });
  upsertProvider(db, secrets, {
    id: 'mock', label: '测试写手', type: 'openai-compatible', baseURL: 'http://localhost', apiKey: 'sk-test',
  });
  updateModelsSettings(db, { applyToAllCore: {
    providerId: 'mock', model: 'mock-v1', contextWindow: 64000, maxOutputTokens: 8192,
    temperature: 0.7, structuredMode: 'native', priceInputPerM: null, priceOutputPerM: null,
  } });
  const jobs = new JobExecutor({ db });
  registerChapterPlanningJobs(jobs, gateway, () => db);
  registerDraftChapterJob(jobs, gateway, () => db);
  const { bookId } = importMiniBook(db, loadMiniBookFixture(path.resolve('fixtures/mini-book.json')));
  const unit = db.prepare('SELECT id FROM units WHERE book_id = ? LIMIT 1').get(bookId) as { id: string };
  const { id: chapterId } = createChapter(db, {
    unitId: unit.id, title: '旧库', beat: '查看封条', targetChars: target,
  }) as { id: string };
  const contract: ChapterContract = {
    title: '旧库', summary: '林凡夜入书库，发现封条已断。', change: '发现开门的痕迹', price: '折了钥匙',
    scenes: weights.map((targetChars, i) => ({
      idx: i + 1, pov: { entity: 'E1', as: '' }, location: '书库', characters: [{ entity: 'E1', as: '' }],
      goal: '查看封条', conflict: '锁生锈', turn: '折了钥匙', directives: ['保留封条交接动作'], targetChars,
    })),
    hook: { type: 'crisis', text: '锁眼响了。' }, payoffs: ['reveal'], threads: [],
    entities: ['E1'], newEntities: [], expectedChanges: [], reveals: [], forbidden: [], authorNotes: '作者私密备注',
  };
  const draft = () => {
    confirmChapterOutline(db, jobs, { chapterId, contract, source: 'author', skipPrepare: true });
    return jobs.enqueue({ bookId, chapterId, type: 'draft_chapter' });
  };
  const expand = () => jobs.enqueue({ bookId, chapterId, type: 'expand_chapter', params: { targetChars: target } });
  const workspace = () => (db.prepare('SELECT body FROM chapter_workspaces WHERE chapter_id=?').get(chapterId) as { body: string }).body;
  return { db, jobs, mock, draft, expand, chapterId, workspace };
}

const story = (size: number, end = '锁眼响了。') => '甲'.repeat(size - countChars(end)) + end;

describe('场景预算与完整性', () => {
  it('作者指定的紧容差、取整和余量按实测计算', () => {
    expect(chapterBand(3000, 0.15)).toEqual({ minChars: 2550, maxChars: 3450 });
    expect(chapterBand(901, 0.05)).toEqual({ minChars: 856, maxChars: 946 });
    const weights = computeEffectiveSceneTargets([1, 2, 3].map(idx => ({ idx, targetChars: 500 })), 1499);
    expect([...weights.values()].reduce((a, b) => a + b, 0)).toBe(1499);
    expect(sceneBudget(3000, 0.15, 900, 700, 2200).targetChars).toBe(668);
    expect(sceneBudget(3000, 0.15, 2360, 800, 800)).toMatchObject({ targetChars: 640, minChars: 190, maxChars: 736 });
  });

  it('半句话、待确认内容丢失、被压成几行大意均不能作为合格版本', () => {
    expect(endsCleanly('“锁眼响了！”')).toBe(true);
    expect(endsCleanly('“锁眼里')).toBe(false);
    expect(suitableEdit(story(600), 600, ['【待确认：时间】'])).toBe(false);
    expect(suitableEdit(story(60), 600, [])).toBe(false);
  });

  it('复现第二章四场原始长度。场次纠偏后再写下一场，保留原稿和所有纠偏结果', async () => {
    const { mock, jobs, db, draft, workspace } = fixture(3000, [800, 700, 700, 800]);
    mock.enqueue('write_scene', ...[1565, 918, 922, 1222].map(n => story(n)));
    mock.enqueue('fit_scene', ...[800, 700, 700, 800].map(n => story(n)));
    const job = draft();
    const done = await jobs.waitForJob(job.id);
    expect(done.status, done.errorMessage ?? '').toBe('succeeded');
    expect(countChars(workspace())).toBe(3000);
    expect(mock.callsFor('fit_scene')).toHaveLength(4);
    expect(mock.callsFor('fit_scene')[0]!.prompt).toContain('保留封条交接动作');
    expect(mock.callsFor('fit_scene')[0]!.prompt).not.toContain('作者私密备注');
    expect(mock.callsFor('write_scene')[1]!.prompt).toContain('"usedChars":800');
    expect(mock.callsFor('write_scene')[1]!.prompt).not.toContain(story(1565));
    const raw = db.prepare("SELECT output_json FROM job_steps WHERE job_id=? AND step_key='write_scene:1:1'").get(job.id) as {output_json:string};
    expect(JSON.parse(raw.output_json)).toBe(story(1565));
    const parts = db.prepare('SELECT char_count FROM scene_drafts WHERE job_id=? ORDER BY scene_idx').all(job.id);
    expect(parts).toEqual([800, 700, 700, 800].map(char_count => ({ char_count })));
  });

  it('精简接口失败后可从初稿恢复，恢复不重发首次写作', async () => {
    const { mock, jobs, draft, workspace } = fixture(900);
    mock.enqueue('write_scene', story(1400));
    mock.enqueue('fit_scene', { error: Object.assign(new Error('401 bad key'), { statusCode: 401 }) }, story(921));
    const job = draft();
    expect((await jobs.waitForJob(job.id)).status).toBe('failed');
    jobs.resume(job.id);
    const resumed = await jobs.waitForJob(job.id);
    expect(resumed.status, resumed.errorMessage ?? '').toBe('succeeded');
    expect(mock.callsFor('write_scene')).toHaveLength(1);
    expect(countChars(workspace())).toBe(921);
  });

  it('两次修整都破坏正文时留完整稿，不直接截到目标字数', async () => {
    const { mock, jobs, draft, workspace } = fixture(1100);
    const source = story(1580, '\n【待确认：钥匙归谁】\n锁眼响了。');
    mock.enqueue('write_scene', source);
    mock.setDefault('fit_scene', story(1110));
    const job = draft();
    expect((await jobs.waitForJob(job.id)).status).toBe('succeeded');
    expect(mock.callsFor('fit_scene')).toHaveLength(2);
    expect(workspace()).toBe(source);
  });

  it('扩写只调整追加文字，已达目标后再次请求不会计费', async () => {
    const { mock, jobs, db, chapterId, expand, workspace } = fixture(900);
    const author = story(650, '作者保留的一句。');
    pasteAuthorDraft(db, chapterId, author);
    mock.enqueue('continue_scene', story(760));
    mock.enqueue('fit_scene', story(250));
    const job = expand();
    expect((await jobs.waitForJob(job.id)).status).toBe('succeeded');
    expect(workspace()).toBe(author + '\n' + story(250));
    expect(mock.callsFor('fit_scene')[0]!.prompt).not.toContain('作者保留的一句。');
    const noOp = expand();
    expect((await jobs.waitForJob(noOp.id)).status).toBe('succeeded');
    expect(mock.callsFor('continue_scene')).toHaveLength(1);
  });
});
