import type { SqliteDb } from '../db/connection.js';

function object(raw: string | null) {
  try { return JSON.parse(raw || '{}') ?? {}; } catch { return {}; }
}

// 仅供策划和方案审核。开书原意、未来揭晓的条件等不能直接拼进写手提示词。
export function deliveryBrief(db: SqliteDb, chapterId: string, note: string): string {
  const ch = db.prepare(`SELECT c.book_id, c.seq, c.title, c.beat, c.unit_id, u.goal,
    u.payoff_plan_json, u.outcome, b.concept_json, b.premise, b.protagonist_goal,
    (SELECT count(*) FROM chapters same WHERE same.unit_id=c.unit_id AND same.seq<=c.seq) AS unit_seq
    FROM chapters c JOIN books b ON b.id=c.book_id LEFT JOIN units u ON u.id=c.unit_id WHERE c.id=?`)
    .get(chapterId) as {book_id:string;seq:number;title:string;beat:string;unit_id:string;goal:string;
      payoff_plan_json:string;outcome:string;concept_json:string;premise:string;protagonist_goal:string;unit_seq:number};
  const original = object(ch.concept_json).originalIdea;
  const prev = db.prepare(`SELECT c.seq, c.beat, r.body, d.digest_json,
    (SELECT rev.meta_json FROM chapter_revisions rev WHERE rev.chapter_id=c.id AND rev.kind='draft'
     AND rev.body=r.body AND json_type(rev.meta_json,'$.delivery')='object' ORDER BY rev.rev_no DESC LIMIT 1) AS meta
    FROM chapters c JOIN chapter_revisions r ON r.id=c.final_revision_id
    LEFT JOIN chapter_digests d ON d.chapter_id=c.id
    WHERE c.book_id=? AND c.seq<? AND c.status='committed' AND (c.seq>=? OR c.seq=1)
    ORDER BY c.seq DESC LIMIT 5`).all(ch.book_id, ch.seq, Math.max(1,ch.seq-4)) as Array<{
    seq:number; beat:string;body:string;digest_json:string|null;meta:string|null;
  }>;
  const history = prev.map(row=>{
    const audit=object(row.meta).delivery;
    const verify = Array.isArray(audit?.items) ? audit.items.filter((it:{status:string})=>it.status==='missing')
      .map((it:{goal:string})=>it.goal) : [];
    const summary = object(row.digest_json).summary;
    return { 章节:row.seq, 原计划不代表写到:row.beat,
      已定稿内容:typeof summary==='string' && summary.trim() ? summary.slice(0,640) : row.body.slice(-520),
      仍需核对:verify };
  });
  return JSON.stringify({
    当前章:ch.seq, 在本单元内的章序:ch.unit_seq, 章名:ch.title, 本章已定看点:ch.beat,
    作者本次要求:note, 开书时作者原话:typeof original==='string'?original.slice(0,3200):'',
    开书设想:ch.premise.slice(0,1200), 人物长期目标:ch.protagonist_goal.slice(0,400),
    单元目标:ch.goal, 单元内安排:object(ch.payoff_plan_json), 单元预期不是既成事实:ch.outcome,
    前文回顾:history, 核查口径:'先看已经写下的正文。前文回顾仅作定位，未提及不等于没写。不要重演已完成的事件。作者后续明确修改优先于设想。'
  });
}
