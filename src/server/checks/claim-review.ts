import { z } from 'zod';
import { LlmClaims, LlmClaimVerdicts } from '../../shared/contracts.js';
import { defaultUlid } from '../../shared/ids.js';
import { estimateTokens, numberParagraphs } from '../../shared/text.js';
import type { SqliteDb } from '../db/connection.js';
import { getModelsSettings } from '../db/settings.js';
import type { LlmGateway } from '../llm/gateway.js';
import { queryEntities, queryRelationsAuthor, queryStatesAuthor } from '../memory/queries.js';
import { searchBookMemory } from '../retrieval/hybrid.js';
import type { CheckFindingInput } from './engine.js';

type Claim = z.infer<typeof LlmClaims>['claims'][number];
type Evidence = CheckFindingInput['evidence'][number];
type Source = Evidence & { text: string };

// “不属于前文说法”只用于本轮筛选，不能混同于作者需要核实的真实往事，也不改变账本结构。
const Review = z.object({
  verdicts: z.array(z.object({
    ...LlmClaimVerdicts.shape.verdicts.element.shape,
    verdict: z.enum(['supported', 'contradicted', 'not_found', 'not_a_claim']),
  })),
});
type ReviewResult = z.infer<typeof Review>['verdicts'][number];
export type CheckedClaim = {
  id: string;
  claim: Claim;
  verdict: 'supported' | 'contradicted' | 'not_found';
  explanation: string;
  evidence: Evidence[];
  fix: string;
};

/** 引文不可拼接。段号错位时，只在全文有唯一落点的情况下纠正。 */
export function locateQuote(lines: string[], quote: string, para?: number): number | null {
  if (!quote.trim()) return null;
  if (para && lines[para - 1]?.includes(quote)) return para;
  const i = lines.findIndex(line => line.includes(quote));
  if (i < 0 || lines.some((line, j) => j !== i && line.includes(quote))) return null;
  return i + 1;
}

// 模型有时只引问句的一小截，必须回看原段，不能仅检查引文有没有问号。
export function nonAssertion(line: string, quote: string): boolean {
  const start = line.indexOf(quote);
  if (start < 0) return true;
  const before = line.slice(0, start).split(/[。！？!?；;“”]/u).pop() ?? '';
  const tail = line.slice(start + quote.length);
  const after = /[。！？!?；;”]$/.test(quote) ? '' : tail.match(/^[^。！？!?；;“”]*[。！？!?；;]?/u)?.[0] ?? '';
  const context = before + quote + after;
  // 并列的独立陈述不受相邻问题影响，如“昨天已经送到，你还去吗？”
  const clause = (before.split(/[，,：:]/u).pop() ?? '') + quote + after.split(/[，,：:]/u)[0]!;
  if (/[？?]|是否|有没有|是不是|能不能|可曾|难道|过没有|(?:吗|么|呢)[。！”]?$/u.test(clause)) return true;
  if (/(?:也许|或许|兴许|大概|说不定|恐怕|仿佛|好像|猜测|猜想|怀疑|莫非|难不成|可能是|可能有)/u.test(clause)) return true;
  return /(?:^|[，,：:])(?:假如|倘若|如果|要是|假使|万一|假设)/u.test(context);
}

const historical = /(?:从未|从来|一向|一直|上次|上回|当年|此前|之前|原先|往日|那天|当时|昨天|昨日|昨晚|早先|先前|曾经|记得|回忆|刚才|方才|说过|拿过|见过|还没|仍然|依然|[年天月周日时刻分钟秒]前|上个?[月周]|去年)/u;
const firmRecall = /从(?:来(?:没|不)|未)|一次也没|绝非|绝不是|只(?:有|交|给|付|剩|收|拿)|根本(?:没|不)|明明|记得清清楚楚|还没(?:有)?(?:好|愈|回来)/u;
// “懂行的人从来不碰”一类泛论由提取、核对正常判定，不按特定人物的经历强制补提。
// 指向具体人、具体时间或已经发生的行为时仍需找反例。
function generalMaxim(quote:string) {
  return /的人(?:都|一般|向来)?从来不[^，。！？]*$/u.test(quote) &&
    !/这个人|那个人|他是|她是|我认识|今天|那天|昨天|去年|曾经|[年月日周天]前|过/u.test(quote);
}
const movement = /(?:塞进|塞到|推了|推回|搁在|放进|放到|送回|收回|拧下|拿起来|掏出|一甩|一横|填上|添了|写完|划掉|翻了个面|转身|走进|站起|拔下|伸手|掀开|抬起|按住|数出|写了个|正要|接下来|打算|准备要|明天要|今晚要|不往.{1,12}里[放搁])/u;

export function selectClaims(claims: Claim[], lines: string[]): Claim[] {
  const seen = new Map<string, Claim>();
  for (const claim of claims) {
    const { quote } = claim.at;
    const para = locateQuote(lines, quote, claim.at.para);
    if (!para || nonAssertion(lines[para - 1]!, quote)) continue;
    if (!historical.test(quote) && /(?:明天|明早|下次|往后|到时候|将来|回头).{0,15}(?:要|再|又|会|就|还)|^得按.{1,20}(?:办|来|规矩)/u.test(quote)) continue;
    // 动作在眼前发生，不意味着以前也做过。明确带回忆时间锚点的动作仍需核对。
    if (movement.test(quote) && !historical.test(lines[para - 1]!) &&
        !['identity', 'relationship', 'existence', 'rule'].includes(claim.kind)) continue;
    const key = JSON.stringify([para, claim.text.replace(/[\s。！]/gu, ''), [...claim.about].sort()]);
    const prev = seen.get(key);
    if (!prev || quote.length > prev.at.quote.length) seen.set(key, { ...claim, at: { para, quote } });
  }
  return [...seen.values()];
}

interface Candidate {
  claim: Claim;
  context: string;
  sources: Source[];
}

/** 当提取器漏掉强回指时，将原话送入相同的证据核对。绝不能据此直接判为错误。 */
export function addExplicitRecalls(selected:Claim[], lines:string[]): Claim[] {
  const result = [...selected];
  for (const [index,line] of lines.entries()) {
    if (result.length >= selected.length + 8) break;
    if (!historical.test(line) || !firmRecall.test(line) || selected.some(c=>c.at.para===index+1)) continue;
    for (const match of line.matchAll(/[^。？！!?“”]+/gu)) {
      const quote=match[0].trim();
      if (quote.length<6 || quote.length>220 || !historical.test(quote) || !firmRecall.test(quote) || generalMaxim(quote) ||
          nonAssertion(line,quote) || /如果|假使|要是|说不定|万一|打算|疑心|想来|自称|据说|听说/u.test(quote)) continue;
      // 不是所有过去时都值得提醒，仅兜底可被原文直接反证的否定和排他数量。
      if (!/从(?:来(?:没|不)|未)|一次也没|绝非|绝不是|根本(?:没|不)|只.{0,4}[零一二三四五六七八九十百千万两\d]/u.test(quote)) continue;
      result.push({text:quote,at:{para:index+1,quote},kind:'past_event',about:[],
        searchHints:quote.split(/[，、：；,]/u).filter(part=>part.length>3).slice(-4)});
      break;
    }
  }
  return result;
}

function sourceKey(s: Source) {
  return s.sourceType + ':' + s.sourceId;
}

function asResult(claim: Claim, reply: ReviewResult | undefined, labels: Map<string, Source>): CheckedClaim | null {
  if (reply?.verdict === 'not_a_claim') return null;
  // 提取时的人名错配是模型转述错误，不是正文的自相矛盾。
  if (reply && /(?:转述|提取|改写|复述).{0,14}(?:却说成|主[体语]错|错将|额外添加|与原段不符|写错|弄反|混淆)/u.test(reply.explanation)) return null;
  const current: CheckedClaim = {
    id: defaultUlid.next(), claim, verdict: 'not_found', explanation: '未能核实，核对结果缺失或编号重复。',
    evidence: [], fix: '',
  };
  if (!reply) return current;
  if (reply.verdict === 'not_found') return { ...current, explanation: reply.explanation };
  const evidence: Evidence[] = [];
  for (const ref of reply.sources) {
    let s = labels.get(ref.source);
    // 只在该条说法自己的原文白名单内复位引文，禁止从同批其他说法借用资料。
    if ((!s || !s.quote.includes(ref.quote)) && ref.quote.trim().length >= 8) {
      const own = [...labels.values()].filter(x => x.sourceType === 'chunk' && x.quote.includes(ref.quote));
      const locations = new Set(own.map(x => JSON.stringify([x.seq,
        x.para === null ? x.sourceId : x.para + x.quote.slice(0, x.quote.indexOf(ref.quote)).split('\n').length - 1])));
      if (locations.size === 1) s = own[0];
    }
    // 只允许本条认领的证据，不能引用另一条的 S 编号、提示前缀或账本转述充当原文。
    if (!s || !ref.quote.trim() || !s.quote.includes(ref.quote)) {
      return { ...current, explanation: '未能核实，前文引文与指定来源不匹配。' };
    }
    const offset = s.sourceType === 'chunk' ? s.quote.slice(0, s.quote.indexOf(ref.quote)).split('\n').length - 1 : 0;
    evidence.push({ sourceType: s.sourceType, sourceId: s.sourceId, seq: s.seq,
      para: s.para === null ? null : s.para + offset, quote: ref.quote });
  }
  if (!evidence.length) return { ...current, explanation: '未能核实，没有可以定位的前文引文。' };
  if (reply.verdict === 'contradicted' &&
      /未提及|没有提到|未(?:曾)?提到|未出现|没有任何|没有.{0,16}(?:描写|记载|记录|依据)|(?:缺乏|缺少|不足以|无法)(?:证明|判断|确定|依据|证据)|未找到|未检索到/u.test(reply.explanation) &&
      !/相反|互斥|不可能同时|明确(?:写|交代|说明|显示)|而非/u.test(reply.explanation)) {
    return { ...current, explanation: '未能核实，缺少记录本身不能证明前后矛盾。' };
  }
  return { ...current, verdict: reply.verdict, explanation: reply.explanation, evidence, fix: reply.fix };
}

export async function reviewClaims(opts: {
  db: SqliteDb; gateway: LlmGateway; bookId: string; chapterId: string; seq: number;
  body: string; jobId: string | null; signal: AbortSignal;
}): Promise<CheckedClaim[]> {
  const { db, gateway, bookId, chapterId, seq, body, jobId, signal } = opts;
  const asOf = Math.max(0, seq - 1);
  const lines = body.split('\n');
  const entities = queryEntities(db, bookId, asOf);
  const byCode = new Map(entities.map(e => [e.code, e]));
  const states = [...queryStatesAuthor(db, bookId, asOf), ...queryRelationsAuthor(db, bookId, asOf)];
  const first = !db.prepare("SELECT 1 FROM chapters WHERE book_id=? AND seq<? AND status='committed' LIMIT 1").get(bookId, seq);
  const roster = entities.map(e => [e.code, e.name, ...e.aliases.map(a => a.alias)].join(' '));
  if (first) roster.push('目前没有前章。开局已知资料如下', ...states.map(s => s.summary));
  const params = { role: 'checker' as const, bookId, chapterId, jobId, signal };
  const extracted = await gateway.callObject({
    ...params, promptId: 'extract_claims', schema: LlmClaims,
    vars: { roster: roster.join('\n') || '暂无', draft: numberParagraphs(body) },
  });
  const selected = selectClaims(extracted.claims, lines).map(claim=>{
    // 明确以某人物开头的引文，不得被提取器换成另一个人。保留原话和指向正确主语的检索。
    const name = entities.find(e=> e.name.length>1 && claim.at.quote.startsWith(e.name));
    if (!name || claim.text.includes(name.name)) return claim;
    const other = entities.find(e=>e.name.length>1 && claim.text.startsWith(e.name));
    if (!other || claim.at.quote.includes(other.name)) return claim;
    return {...claim, text:claim.at.quote, about:[name.code],searchHints:[name.name,...claim.searchHints.filter(h=>!h.includes(other.name))].slice(0,4)};
  });
  const claims = first ? selected : addExplicitRecalls(selected, lines);
  const config = getModelsSettings(db).roles.checker;
  const budget = Math.max(1024, (config?.contextWindow ?? 64000) - (config?.maxOutputTokens ?? 8192) - 2500);

  async function gather(claim: Claim, retry: boolean): Promise<Candidate> {
    const context = lines.slice(Math.max(0,claim.at.para - 2),claim.at.para + 1)
      .map((s,i) => i === (claim.at.para === 1 ? 0 : 1) ? '【本段】' + s : s).join(' / ');
    const subjects = entities.filter(e => claim.about.includes(e.code) ||
      (!claim.about.length && (claim.text.includes(e.name) || claim.at.quote.includes(e.name))));
    const ids = new Set(subjects.map(e => e.id));
    const sources: Source[] = states.filter(s =>
      (s.subject_key && ids.has(s.subject_key)) || (s.object_key && ids.has(s.object_key)))
      .sort((a, b) => b.seq - a.seq || b.ordinal - a.ordinal)
      .slice(0, 6).map(s => ({
        sourceType: 'event', sourceId: s.id, seq: s.seq, para: s.evidence_para, quote: s.evidence_quote || s.summary,
        text: (s.seq ? '第' + s.seq + '章' : '开局') + '记录：' + s.summary +
          (s.evidence_quote ? '，引文：' + s.evidence_quote : ''),
      }));
    const names = claim.about.flatMap(ref => {
      const e = byCode.get(ref);
      return e ? [e.name, ...e.aliases.map(a => a.alias)] : [];
    });
    const queries = retry ? [claim.text, ...names, claim.at.quote] : [...claim.searchHints, claim.at.quote];
    const hits = await searchBookMemory({ db, bookId, asOf, view: 'author',
      queries: [...new Set(queries.filter(q => q.trim()))].slice(0, 5), limit: 12 - sources.length });
    for (const chunk of hits.chunks) {
      const quote = chunk.expandedBody || chunk.body;
      sources.push({ sourceType: 'chunk', sourceId: String(chunk.chunkId), seq: chunk.seq,
        para: chunk.expandedBody ? Math.max(1, chunk.paraStart - 1) : chunk.paraStart,
        quote, text: '第' + chunk.seq + '章原文：' + quote });
    }
    return { claim, context, sources };
  }

  // 同一批共享原文，每条仍保留自己的白名单。二次检索也按批判定，无新依据时不重复请求。
  const result = new Map<Claim, CheckedClaim | null>();
  async function verify(pending: Candidate[], retry: boolean) {
    while (pending.length) {
      const sources = new Map<string, { label: string; source: Source }>();
      const prompts: string[] = [];
      const batch: Array<{ item: Candidate; labels: Map<string, Source> }> = [];
      let left = budget;
      while (pending.length && batch.length < 8) {
        const item = pending[0]!;
        const { claim, context } = item;
        const description = '第' + claim.at.para + '段「' + claim.at.quote + '」→ 只判断此说法：' + claim.text + '；原段：' + context;
        const base = estimateTokens(description) + 60;
        const extra = item.sources.reduce((n, s) => n + (sources.has(sourceKey(s)) ? 0 : estimateTokens(s.text) + 12), 0);
        if (batch.length && left < base + extra) break;
        pending.shift();
        left -= base;
        const labels = new Map<string, Source>();
        for (const source of item.sources) {
          const key = sourceKey(source);
          let entry = sources.get(key);
          if (!entry) {
            const cost = estimateTokens(source.text) + 12;
            if (cost > left && labels.size > 0) continue;
            left -= cost;
            entry = { label: 'S' + (sources.size + 1), source };
            sources.set(key, entry);
          }
          labels.set(entry.label, source);
        }
        prompts.push('[' + batch.length + '] ' + description + '；可引用：' + ([...labels.keys()].join('、') || '无'));
        batch.push({ item, labels });
      }
      const out = await gateway.callObject({
        ...params, promptId: 'verify_claims', schema: Review,
        vars: { claims: (first ? '没有前章，仅核对开局已确立的事实。\n' : '') +
          (retry ? '这是二次核对。重点找同一件事的反例，特别是数量、持有人、参与者和否定词。明确的往事不能因本章才回忆而跳过。\n' : '') + prompts.join('\n'),
          evidence: [...sources.values()].map(e => '[' + e.label + '] ' + e.source.text).join('\n') || '没有相关记录。' },
      });
      const again: Candidate[] = [];
      for (const [index, { item, labels }] of batch.entries()) {
        const verdicts = out.verdicts.filter(v => v.claimIndex === index);
        const reply = verdicts.length === 1 ? verdicts[0] : undefined;
        const line = lines[item.claim.at.para - 1]!;
        const explicit = historical.test(line) && firmRecall.test(line) && !generalMaxim(item.claim.at.quote);
        const response = reply?.verdict === 'not_a_claim' && explicit
          ? {...reply, verdict:'not_found' as const, explanation:'原段有明确的回指，未取得可以验证的前文依据。'} : reply;
        const verdict = asResult(item.claim, response, labels);
        // 没有前章时，新背景无需补前文。明确相反的开局记录仍然走原有阻断规则。
        if (first && verdict?.verdict === 'not_found' && reply?.verdict === 'not_found' && !explicit) {
          result.set(item.claim, null);
          continue;
        }
        if (verdict?.verdict === 'not_found' && !explicit && reply?.verdict === 'not_found' &&
            /(?:假设性|只是猜测|本场新动作|仅是提问|不是既往事实|只是当下|正在发生的动作)/u.test(reply.explanation)) {
          result.set(item.claim, null);
          continue;
        }
        result.set(item.claim, verdict);
        if (retry || verdict?.verdict !== 'not_found') continue;
        const alternate = await gather(item.claim, true);
        const old = new Set([...labels.values()].map(sourceKey));
        const fresh = alternate.sources.filter(s => !old.has(sourceKey(s)));
        if (reply?.verdict === 'not_found' && !fresh.length && !explicit) continue;
        // 失效引文需要重判，即使没有新材料，也给模型原始证据纠正编号。
        const known = [...labels.values()];
        again.push({ ...item, sources: [...known.filter(s => s.sourceType==='chunk'),
          ...fresh, ...known.filter(s => s.sourceType!=='chunk')].slice(0, 12) });
      }
      if (again.length) await verify(again, true);
    }
  }
  for (let i = 0; i < claims.length; i += 8) {
    await verify(await Promise.all(claims.slice(i, i + 8).map(c => gather(c, false))), false);
  }
  return [...result.values()].filter((x): x is CheckedClaim => x !== null);
}
