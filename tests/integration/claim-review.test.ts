import { afterEach, expect, it } from 'vitest';
import { locateQuote, nonAssertion, selectClaims } from '../../src/server/checks/claim-review.js';
import { registerCheckAndAutofixJobs } from '../../src/server/checks/engine.js';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { finalizeChapter } from '../../src/server/db/memory-repo.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createChapter } from '../../src/server/db/planning-repo.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import type { CallObjectRequest, LlmGateway } from '../../src/server/llm/gateway.js';
import { pasteAuthorDraft } from '../../src/server/writing/draft-job.js';

const arm = '林凡左臂的伤还没好';
const healed = '他的左臂已经痊愈';
const claim = (quote: string, para = 1) => ({
  text: quote, at: { quote, para }, kind: 'state' as const, about: ['E1'], searchHints: ['左臂', '痊愈'],
});
const verdict = (source: string, quote = healed, explanation = '旧伤已愈，和草稿中持续未愈的表述冲突。') => ({
  claimIndex: 0, verdict: 'contradicted', sources: [{ source, quote }], explanation, fix: '改为已痊愈',
});
const dbs: SqliteDb[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });

function setup(body: string, reply: (name: string, vars: Record<string, string>) => unknown) {
  const db = openDatabase(':memory:');
  dbs.push(db);
  runMigrations(db, ':memory:');
  const { bookId } = importMiniBook(db, loadMiniBookFixture('fixtures/mini-book.json'));
  const unit = db.prepare('SELECT id FROM units WHERE book_id=? LIMIT 1').get(bookId) as { id: string };
  const chapterId = (createChapter(db, { unitId: unit.id, title: '核查' }) as { id: string }).id;
  pasteAuthorDraft(db, chapterId, body);
  const jobs = new JobExecutor({ db });
  const gateway = {
    async callObject<T>(req: CallObjectRequest<T>) {
      return req.schema.parse(reply(req.promptId, req.vars));
    },
  } as LlmGateway;
  registerCheckAndAutofixJobs(jobs, gateway, () => db);
  const run = async (checks = ['C07']) => {
    const job = jobs.enqueue({ bookId, chapterId, type: 'check_chapter', params: { checks, autoAfterDraft: false } });
    const done = await jobs.waitForJob(job.id);
    expect(done.status).toBe('succeeded');
    return db.prepare('SELECT check_id,status,error_message FROM check_runs WHERE job_id=?').all(job.id);
  };
  const open = () => db.prepare(
    "SELECT check_id,severity,category,quote,para FROM findings WHERE status='open' ORDER BY check_id",
  ).all();
  return { db, chapterId, run, open };
}

it('核对原段而非摘句，区分问句、猜测、眼前动作和明确的过去断言', () => {
  const lines = [
    '“调的时候磁头座的侧板动过没有？”', '陆守成把带子送回兜里。',
    '她猜测是他拿的。', '如果昨天拿的是另一盘带子，就不奇怪了。', '昨天她把带子送回兜里。',
    '昨天已经送到，你还要去吗？',
  ];
  const selected = selectClaims([
    claim('侧板动过'), claim('把带子送回兜里', 2), claim('是他拿的', 3), claim('昨天拿的是另一盘带子', 4),
    claim('把带子送回兜里', 5), claim('昨天已经送到', 6), claim('昨天已经送到', 6), claim('并不存在的原文'),
  ], lines);
  expect(selected.map(c => c.at.para)).toEqual([5, 6]);
  expect(locateQuote(lines, '把带子送回兜里', 3)).toBeNull();
  expect(locateQuote(lines, '侧板动过', 2)).toBe(1);
  expect(nonAssertion('他没来过。她问：“你见过他吗？”', '他没来过。')).toBe(false);
});

it('核查真实旧伤矛盾、同一版本复查、保留失败前的结果，不因旧警告已确认为新设定而放行冲突', async () => {
  let mode = 'new';
  const { db, chapterId, run, open } = setup(arm + '。', (name, vars) => {
    if (name === 'extract_claims') return { claims: [claim(arm), claim(arm)] };
    if (mode === 'fail') throw new Error('测试中断');
    if (mode === 'new') return { verdicts: [{ ...verdict('S1'), verdict: 'not_found', sources: [] }] };
    const label = /\[(S\d+)\] 第4章原文/.exec(vars.evidence)![1]!;
    return { verdicts: [verdict(label)] };
  });
  await run();
  expect(open()).toMatchObject([{ severity: 'warning' }]);
  db.prepare("UPDATE findings SET status='accepted_new' WHERE status='open'").run();
  mode = 'conflict';
  for (let i = 0; i < 2; i++) {
    expect(await run()).toMatchObject([{ status: 'succeeded' }]);
    expect(open()).toMatchObject([{ severity: 'blocker', category: 'claim_contradicted', para: 1 }]);
  }
  expect(() => finalizeChapter(db, chapterId)).toThrow(/必须先处理/);
  const active = () => db.prepare("SELECT c.id,c.evidence_json FROM findings f JOIN claims c ON f.claim_id=c.id WHERE f.status='open'").all();
  const before = active();
  expect(JSON.stringify(before)).toContain(healed);
  mode = 'fail';
  expect(await run()).toMatchObject([{ status: 'failed', error_message: '测试中断' }]);
  expect(active()).toEqual(before);
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('不能用无证据、虚构引文或其他说法的编号判矛盾，复查合批且只重试一次', async () => {
  let calls = 0;
  const { run, open } = setup([arm, '师叔周衡', '他上回在后山丢了剑'].join('\n'), (name, vars) => {
    if (name === 'extract_claims') return { claims: [
      claim(arm), { ...claim('师叔周衡', 2), about: [], searchHints: ['周衡'] }, claim('他上回在后山丢了剑', 3),
    ] };
    calls++;
    const label = /\[(S\d+)\] 第4章原文/.exec(vars.evidence)![1]!;
    return { verdicts: [
      verdict(label, healed, '证据中未提到他复发了。'),
      { ...verdict(label), claimIndex: 1 },
      { ...verdict(label, '根本不存在的原文'), claimIndex: 2 },
    ] };
  });
  expect(await run()).toMatchObject([{ status: 'succeeded' }]);
  expect(calls).toBe(2);
  expect(open()).toHaveLength(3);
  expect(open().every(item => (item as { severity: string }).severity === 'warning')).toBe(true);
});

it('前文无新证据不反复询问，模型按原段识别的新动作不计为缺失前文', async () => {
  let calls = 0;
  const { run, open } = setup('师叔周衡\n他翻开了柜子的抽屉。', name => {
    if (name === 'extract_claims') return { claims: [
      { ...claim('师叔周衡'), about: [], searchHints: ['周衡'] },
      { ...claim('他翻开了柜子的抽屉', 2), about: [], searchHints: [] },
    ] };
    calls++;
    return { verdicts: [
      { ...verdict('S1'), verdict: 'not_found', sources: [] },
      { ...verdict('S1'), verdict: 'not_a_claim', claimIndex: 1, explanation: '场内动作', sources: [] },
    ] };
  });
  await run();
  expect(calls).toBe(1);
  expect(open()).toMatchObject([{ category: 'claim_not_found', severity: 'warning', quote: '师叔周衡' }]);
});

it('同一时点前后互斥只报一次，问句不能证明状态却仍能泄密，精读拒绝伪造目标引文', async () => {
  const first = '正午时盒子里有三枚玉佩。';
  const last = '同一刻盒子里一枚玉佩也没有。';
  const question = '玉佩就在师父书房里';
  const { run, open } = setup([first, last, '苏青问：“' + question + '，对不对？”'].join('\n'), (name, vars) => {
    const issue = { category: 'number', certainty: 'certain', at: { para: 2, quote: last }, message: '同一时点数量不符', fix: '' };
    if (name === 'check_state') {
      const source = { source: /\[1\]\[(S\d+)\]/.exec(vars.draft)![1]!, quote: first };
      return { issues: [{ ...issue, source }, { ...issue, source },
        { ...issue, source, at: { para: 3, quote: question + '，对不对？' } }] };
    }
    if (name === 'check_knowledge') {
      const source = { source: /\[(S\d+)\][^\n]*玉佩出现在沈岳书房/.exec(vars.knowledge)![1]!, quote: '玉佩出现在沈岳书房' };
      return { issues: [{ ...issue, category: 'knowledge', at: { para: 3, quote: question }, source }] };
    }
    const old = { seq: 4, at: { para: 3, quote: healed }, certainty: 'certain', why: '与前文不符' };
    return { relevant: [], conflicts: [{ ...old, withText: '根本不存在的草稿引文' }] };
  });
  const outcomes = await run(['C08', 'C09', 'C13']);
  expect(outcomes).toMatchObject([{ status: 'succeeded' }, { status: 'succeeded' }, { status: 'succeeded' }]);
  expect(open()).toMatchObject([
    { check_id: 'C08', severity: 'blocker', quote: last },
    { check_id: 'C09', severity: 'blocker', quote: question },
  ]);
});
