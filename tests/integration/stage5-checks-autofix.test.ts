import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerCheckAndAutofixJobs } from '../../src/server/checks/engine.js';
import { runOhStoryScript } from '../../src/server/checks/oh-story.js';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { finalizeChapter, saveChapterWorkspace } from '../../src/server/db/memory-repo.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createChapter } from '../../src/server/db/planning-repo.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { pasteAuthorDraft } from '../../src/server/writing/draft-job.js';

const tempDirs: string[] = [];

function createEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-stage5-'));
  tempDirs.push(dir);
  const db: SqliteDb = openDatabase(path.join(dir, 'workbench.db'));
  runMigrations(db, dir);
  const secrets = createSecretsStore(dir);
  const mock = new MockLlmController();
  const gateway = new LlmGateway({
    db,
    secrets,
    modelResolver: () => mock.createModel(),
    retryBaseDelayMs: 1,
  });
  upsertProvider(db, secrets, { id: 'mock', label: '假模型', type: 'openai-compatible', baseURL: 'http://localhost', apiKey: 'sk-test' });
  updateModelsSettings(db, {
    applyToAllCore: {
      providerId: 'mock',
      model: 'mock-v1',
      contextWindow: 64000,
      maxOutputTokens: 4000,
      temperature: 0.2,
      structuredMode: 'native',
      priceInputPerM: null,
      priceOutputPerM: null,
    },
  });
  const jobs = new JobExecutor({ db });
  registerCheckAndAutofixJobs(jobs, gateway, () => db);

  const fixturePath = path.resolve(process.cwd(), 'fixtures/mini-book.json');
  const fixture = loadMiniBookFixture(fixturePath);
  const { bookId } = importMiniBook(db, fixture);
  const unitId = (db.prepare(`SELECT id FROM units WHERE book_id = ? LIMIT 1`).get(bookId) as { id: string }).id;
  const draftWithErrors = (fixture as unknown as { draft_with_errors: { title: string; body: string } }).draft_with_errors;
  const ch6 = createChapter(db, {
    unitId,
    title: draftWithErrors.title,
    beat: '对质之前',
    targetChars: 200,
  }) as { id: string };
  pasteAuthorDraft(db, ch6.id, draftWithErrors.body);
  return { db, mock, jobs, bookId, ch6Id: ch6.id, fixture };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('阶段 5：质量检查与局部自动修改护栏', () => {
  it('oh-story 真实子进程可检出重复段与 Markdown 残留，且脚本不存在时返回 failed 而非无问题', async () => {
    const res = await runOhStoryScript({
      checkId: 'C03',
      scriptName: 'check-degeneration.js',
      body: '他不禁倒吸一口凉气。\n他不禁倒吸一口凉气。\n**加粗残留**',
    });
    expect(res.status).toBe('succeeded');
    if (res.status === 'succeeded') {
      expect(res.findings.some((f) => f.category === 'verbatim-repeat')).toBe(true);
      expect(res.findings.some((f) => f.category === 'markdown-leak')).toBe(true);
    }

    const missing = await runOhStoryScript({
      checkId: 'C03',
      scriptName: 'check-degeneration.js',
      body: '测试正文。',
      scriptPathOverride: '/nonexistent/check-degeneration.js',
    });
    expect(missing.status).toBe('failed');
  });

  it('mini-book 第6章 5 处预埋错误全部检出、幻觉引文被丢弃、blocker 拦住定稿', async () => {
    const { db, mock, jobs, bookId, ch6Id } = createEnv();

    mock.setDefault('extract_claims', {
      json: {
        claims: [
          { text: '林凡左臂的伤还没好', at: { para: 1, quote: '林凡左臂的伤还没好' }, about: ['E1'], kind: 'state', searchHints: ['左臂', '痊愈'] },
          { text: '林凡目前炼气九层', at: { para: 2, quote: '炼气九层的修为' }, about: ['E1'], kind: 'state', searchHints: ['筑基初期'] },
          { text: '五年前在后山捡到玉佩', at: { para: 4, quote: '五年前在后山捡到玉佩' }, about: ['E4'], kind: 'time_or_number', searchHints: ['后山', '玉佩'] },
          { text: '师叔周衡是前文人物', at: { para: 5, quote: '师叔周衡' }, about: [], kind: 'existence', searchHints: ['周衡'] },
        ],
      },
    });
    mock.setDefault('verify_claims', (call) => {
      if (call.prompt.includes('左臂的伤还没好')) {
        return { json: { verdicts: [{ claimIndex: 0, verdict: 'contradicted', sources: [{ source: 'S1', quote: '左臂已经痊愈' }], explanation: '第4章左臂已经痊愈', fix: '删去伤痛描写' }] } };
      }
      if (call.prompt.includes('师叔周衡')) {
        return { json: { verdicts: [{ claimIndex: 3, verdict: 'not_found', sources: [], explanation: '前文从未出现周衡', fix: '' }] } };
      }
      return {
        json: {
          verdicts: [
            { claimIndex: 0, verdict: 'contradicted', sources: [{ source: 'S1', quote: '他的左臂已经痊愈' }], explanation: '第4章已痊愈', fix: '' },
            { claimIndex: 1, verdict: 'contradicted', sources: [{ source: 'S2', quote: '突破到筑基初期' }], explanation: '第5章已筑基初期', fix: '' },
            { claimIndex: 2, verdict: 'contradicted', sources: [{ source: 'S3', quote: '在后山捡到一枚玉佩' }], explanation: '是几天前而非五年前', fix: '' },
            { claimIndex: 3, verdict: 'not_found', sources: [], explanation: '前文未出现周衡', fix: '' },
          ],
        },
      };
    });

    // C08 返回一条捏造引文 → 必须被程序丢弃！
    mock.setDefault('check_state', {
      json: {
        issues: [
          {
            category: 'state',
            at: { para: 1, quote: '完全不存在的假引文' },
            source: { source: 'S1', quote: '也完全不存在' },
            message: '这是幻觉',
            certainty: 'certain',
            fix: '',
          },
        ],
      },
    });
    // C09 抓出苏青泄密 X3（S2 对应 P2：玉佩出现在沈岳书房）
    mock.setDefault('check_knowledge', (call) => {
      const m = /\[(S\d+)\][^\n]*玉佩出现在沈岳书房/.exec(call.prompt);
      const srcLabel = m ? m[1]! : 'S1';
      return {
        json: {
          issues: [
            {
              category: 'knowledge',
              at: { para: 3, quote: '玉佩就在师父书房里' },
              source: { source: srcLabel, quote: '玉佩出现在沈岳书房' },
              message: '苏青此时并不知道玉佩在沈岳书房',
              certainty: 'certain',
              fix: '改为苏青只猜测',
            },
          ],
        },
      };
    });
    mock.setDefault('check_rules', { json: { issues: [] } });

    const job = jobs.enqueue({
      bookId,
      chapterId: ch6Id,
      type: 'check_chapter',
      params: { checks: ['C01', 'C02', 'C03', 'C04', 'C05', 'C07', 'C08', 'C09', 'C10'], autoAfterDraft: false },
    });
    const done = await jobs.waitForJob(job.id);
    expect(done.status).toBe('succeeded');

    const findings = db.prepare(`SELECT check_id, quote, severity, status FROM findings WHERE chapter_id = ?`).all(ch6Id) as Array<{ check_id: string; quote: string; severity: string; status: string }>;
    // 幻觉引文被丢弃
    expect(findings.some((f) => f.quote === '完全不存在的假引文')).toBe(false);
    // 至少抓出 X3 与 X5 等预埋错误
    expect(findings.some((f) => f.quote.includes('玉佩就在师父书房里'))).toBe(true);
    expect(findings.some((f) => f.quote.includes('师叔周衡'))).toBe(true);
    expect(findings.some((f) => f.quote.includes('左臂的伤还没好'))).toBe(true);

    // 存在 open blocker 时定稿必须被 UNRESOLVED_BLOCKERS 拦下
    expect(() => finalizeChapter(db, ch6Id)).toThrow(/必须先处理/);
    db.close();
  });

  it('autofix 忽略非目标段落修改，且工作区被作者改动后绝不覆盖工作区', async () => {
    const { db, mock, jobs, bookId, ch6Id } = createEnv();
    const wsBefore = db.prepare(`SELECT base_revision_id, body, version FROM chapter_workspaces WHERE chapter_id = ?`).get(ch6Id) as { base_revision_id: string; body: string; version: number };

    // 注入一条仅针对第 1 段的 autofixable 问题
    db.prepare(
      `INSERT INTO findings (id, chapter_id, revision_id, check_id, category, severity, message, quote, para, evidence_json, suggestion, autofixable, status, resolution_note, created_at)
       VALUES ('f1', ?, ?, 'C05', 'forbidden_phrase', 'warning', '禁用词', '伤还没好', 1, '[]', '改掉', 1, 'open', '', datetime('now'))`,
    ).run(ch6Id, wsBefore.base_revision_id);

    // 假装作者在 autofix 运行时已先改写了工作区
    saveChapterWorkspace(db, ch6Id, '作者最新手写内容，绝不能被覆盖。', wsBefore.version);

    // patch 故意同时改动第 1 段（合法）和第 5 段（越界非法）
    mock.setDefault('patch', {
      json: {
        patches: [
          { para: 1, newText: '林凡端碗时手稳稳的。', fixes: [0] },
          { para: 5, newText: '越界篡改第五段内容。', fixes: [0] },
        ],
        declined: [],
      },
    });

    const afJob = jobs.enqueue({
      bookId,
      chapterId: ch6Id,
      type: 'autofix_chapter',
      params: { baseRevisionId: wsBefore.base_revision_id },
    });
    const done = await jobs.waitForJob(afJob.id);
    expect(done.status).toBe('succeeded');

    // 工作区仍为作者最新文字，绝不被覆盖！
    const wsAfter = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(ch6Id) as { body: string };
    expect(wsAfter.body).toBe('作者最新手写内容，绝不能被覆盖。');

    // autofix 版本里也不得包含越界第 5 段的篡改文字
    const autofixRev = db.prepare(`SELECT body FROM chapter_revisions WHERE chapter_id = ? AND kind = 'autofix' ORDER BY rev_no DESC LIMIT 1`).get(ch6Id) as { body: string } | undefined;
    expect(autofixRev).toBeDefined();
    expect(autofixRev!.body).toContain('林凡端碗时手稳稳的。');
    expect(autofixRev!.body).not.toContain('越界篡改第五段内容。');
    db.close();
  });
});
