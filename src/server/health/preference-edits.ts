import { diffChars, diffLines } from 'diff';
import type { SqliteDb } from '../db/connection.js';

type Revision = {
  id: string;
  rev_no: number;
  kind: 'draft' | 'author' | 'autofix' | 'final';
  parent_id: string | null;
  body: string;
  meta_json: string;
};

type Edit = { before: string; after: string; seq: number };

/**
 * 定稿时保存的 parent_id 指向当时的工作区底稿。新生成的其他稿、未写回的
 * 自动修复以及后来重开的工作区都不能作为依据。只穿过可核实的作者快照。
 */
function selectedPair(db: SqliteDb, chapterId: string, seq: number) {
  const final = db.prepare(
    `SELECT r.id, r.rev_no, r.kind, r.parent_id, r.body, r.meta_json
       FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
      WHERE c.id = ? AND c.seq = ? AND r.chapter_id = c.id AND r.kind = 'final'`,
  ).get(chapterId, seq) as Revision | undefined;
  if (!final) return null;
  const parent = db.prepare(
    `SELECT id, rev_no, kind, parent_id, body, meta_json FROM chapter_revisions
      WHERE id = ? AND chapter_id = ? AND rev_no < ?`,
  );
  const lineage = new Set([final.id]);
  let child = final;
  while (child.parent_id) {
    const base = parent.get(child.parent_id, chapterId, child.rev_no) as Revision | undefined;
    if (!base) return null;
    if (child.kind === 'author' && child.body !== base.body) {
      // 恢复历史版本会保留父稿全文。只有重查前的编辑快照允许与父稿不同。
      try {
        if (JSON.parse(child.meta_json)?.checkSnapshot !== true) return null;
      } catch {
        return null;
      }
    }
    lineage.add(base.id);
    if (base.kind === 'draft' || base.kind === 'autofix') return { base, final, lineage };
    if (base.kind !== 'author') return null;
    child = base;
  }
  return null; // 拼接稿、手写稿和无来源的旧版本不能猜测所选稿。
}

function changedEnough(before: string, after: string): boolean {
  // 少量插字不应让后面的每个字都被误算成修改。增删合计超过 6 个字时，
  // 至少一侧已达到 4 个字，无需再计算整段的最短编辑路径。
  const parts = diffChars(before, after, { maxEditLength: 6 });
  if (!parts) return true;
  let added = 0, removed = 0;
  for (const part of parts) {
    if (part.added) added += part.count;
    if (part.removed) removed += part.count;
  }
  return Math.max(added, removed) >= 4;
}

/** 只保留所选 AI 底稿至定稿之间可对齐的作者改写。 */
export function extractPreferenceEdits(db: SqliteDb, chapterId: string, seq: number): Edit[] {
  const pair = selectedPair(db, chapterId, seq);
  if (!pair || pair.base.body === pair.final.body) return [];
  const { base, final, lineage } = pair;
  const changes = diffLines(base.body + '\n', final.body + '\n', { timeout: 120, maxEditLength: 6000 });
  if (!changes) return [];

  const fixes = db.prepare(
    `SELECT revision_id, para FROM findings
      WHERE chapter_id = ? AND para IS NOT NULL AND check_id IN ('C07','C08','C09','C10')`,
  ).all(chapterId) as { revision_id: string; para: number }[];
  const factParas = new Set(fixes.filter(f => lineage.has(f.revision_id)).map(f => f.para));

  // 即使手动拼入另一稿的原段，也不能把模型原句认成作者写法。
  const earlier = db.prepare(
    `SELECT body FROM chapter_revisions
      WHERE chapter_id = ? AND rev_no < ? AND kind IN ('draft', 'autofix')`,
  ).all(chapterId, final.rev_no) as { body: string }[];
  const generated = new Set(earlier.flatMap(r => r.body.split('\n')));
  const edits: Edit[] = [];
  let para = 1;
  for (const [i, change] of changes.entries()) {
    if (change.added) continue;
    const next = changes[i + 1];
    // 整段插入、删除或数量不一致时跳过该块，不把后续段落错位配对。
    if (change.removed && next?.added && next.count === change.count) {
      const original = change.value.split('\n');
      const revised = next.value.split('\n');
      for (let k = 0; k < change.count; k++) {
        const before = original[k]!, after = revised[k]!;
        if (factParas.has(para + k) || !before || !after || generated.has(after)) continue;
        if (changedEnough(before, after)) edits.push({ before, after, seq });
      }
    }
    para += change.count;
  }
  return edits;
}
