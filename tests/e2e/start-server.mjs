import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { startWorkbenchServer } from '../../dist/server/server/index.js';
import { TRACK_SPARKS } from '../../dist/server/shared/starter-sparks.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-e2e-'));
const wuxia = TRACK_SPARKS[0];

function makeUsage(inp = 80, out = 60) {
  return {
    inputTokens: { total: inp, noCache: inp, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: out, text: out, reasoning: 0 },
  };
}

function makeContract(title) {
  return {
    title,
    summary: '主角来到旧巷追查线索，发现一处关键破绽。',
    change: '主角确认了新的怀疑方向',
    price: '消耗了一次人情机会',
    scenes: [
      {
        idx: 1,
        pov: { entity: 'E1', as: '' },
        location: '旧巷',
        characters: [{ entity: 'E1', as: '' }],
        goal: '查找线索',
        conflict: '夜色昏暗且无人肯说实话',
        turn: '发现门框上的刻痕',
        directives: ['节奏紧凑，多写细节'],
        targetChars: 300,
      },
    ],
    hook: { type: 'reveal', text: '门后传来一声轻响' },
    payoffs: ['reveal'],
    threads: [],
    entities: ['E1'],
    newEntities: [],
    expectedChanges: [],
    reveals: [],
    forbidden: ['不许提前揭晓幕后黑手'],
    authorNotes: '测试备注，严禁给写手',
  };
}

function replyForPrompt(promptId, opts) {
  const promptText = JSON.stringify(opts.prompt);
  if (promptId === 'creative_task') return '映在窗上的不是灯，是一座正在驶近的船。';
  if (promptId === 'assist') {
    if (promptText.includes('和作者讨论创作问题')) return promptText.includes('先让她核对日期') ? '这次再增加一处反证。' : '先让她核对日期，再安排电话响起。';
    if (promptText.includes('将选段扩写')) return '灯忽然灭了，门缝里却漏出一线光。';
    return '电话响了。';
  }
  if (promptId === 'setup_concepts') {
    return JSON.stringify({ concepts: wuxia.concepts });
  }
  if (promptId === 'setup_world') {
    return JSON.stringify(wuxia.world);
  }
  if (promptId === 'setup_style') {
    return JSON.stringify({ trials: wuxia.styles });
  }
  if (promptId === 'setup_outline') {
    return JSON.stringify(wuxia.outline);
  }
  if (promptId === 'plan_units') {
    return JSON.stringify(wuxia.units);
  }
  if (promptId === 'plan_beats') {
    return JSON.stringify(wuxia.beats);
  }
  if (promptId === 'old_debts') return JSON.stringify({ debts: [] });
  if (promptId === 'cliches') {
    return JSON.stringify({
      cliches: [
        { text: '反派自爆', why: '俗套' },
        { text: '天降高人', why: '生硬' },
        { text: '误会秒解', why: '平淡' },
      ],
    });
  }
  if (promptId === 'propose_outlines') {
    return JSON.stringify({
      proposals: [
        { angle: 'desire', pitch: '主角主动试探旧巷掌柜', contract: makeContract('旧巷试探') },
        { angle: 'cost', pitch: '主角冒雨强行查证', contract: makeContract('雨夜追索') },
        { angle: 'information_gap', pitch: '主角借假消息引蛇出洞', contract: makeContract('以假乱真') },
      ],
    });
  }
  if (promptId === 'review_proposals') return JSON.stringify({ sameAs: [], leaks: [], clicheHits: [] });
  if (promptId === 'dependency_plan') {
    return JSON.stringify({ extraEntities: [], extraThreads: [], propositions: [], queries: [], sceneTypes: ['action'] });
  }
  if (promptId === 'gap_analysis') return JSON.stringify({ gaps: [] });
  if (promptId === 'gap_check') return JSON.stringify({ resolved: true, sources: [], why: '已核对' });
  if (promptId === 'segment_read') return JSON.stringify({ relevant: [], conflicts: [] });
  if (promptId === 'fragment_safety') return JSON.stringify({ fragments: [] });
  if (promptId === 'extract_claims') return JSON.stringify({ claims: [] });
  if (promptId === 'verify_claims') return JSON.stringify({ verdicts: [] });
  if (promptId === 'check_state' || promptId === 'check_knowledge' || promptId === 'check_rules' || promptId === 'check_contract') {
    return JSON.stringify({ issues: [] });
  }
  if (promptId === 'blind_reader') {
    return JSON.stringify({ guessed: [], skimmed: [], confused: [], hooked: [], wouldContinue: 'yes', reason: '悬念清晰' });
  }
  if (promptId === 'extract_facts') {
    if (promptText.includes('新鲜刻痕')) {
      return JSON.stringify({
        newEntities: [],
        newPropositions: [],
        newThreads: [],
        events: [
          {
            kind: 'state',
            subject: 'E1',
            attribute: 'injury',
            slot: '指尖',
            op: 'set',
            value: '划破',
            valueNum: null,
            object: null,
            expiresText: '',
            evidence: { para: 1, quote: '新鲜刻痕' },
            summary: '陆沉指尖被刻痕划破',
            authorNote: '',
            readerKnowsTruth: true,
            surfaceNames: [],
            truthStatus: 'fact',
            timeMode: 'present',
            storyTimeText: '',
            storyDay: null,
            plotlines: [],
          },
        ],
      });
    }
    return JSON.stringify({ newEntities: [], newPropositions: [], newThreads: [], events: [] });
  }
  if (promptId === 'complete_facts') {
    return JSON.stringify({
      missingEvents: { newEntities: [], newPropositions: [], newThreads: [], events: [] },
      expectedButAbsent: [],
    });
  }
  if (promptId === 'digest') {
    return JSON.stringify({
      summary: '陆沉在旧巷发现刻痕，留下新的悬念。',
      keyEvents: ['发现刻痕'],
      presentEntities: ['E1'],
      storyTimeText: '夜里',
      storyDayStart: 1,
      storyDayEnd: 1,
      hookType: 'reveal',
      payoffs: ['reveal'],
      conflictType: 'intrigue',
      openingType: 'action',
      endingType: 'cliffhanger',
      pace: 'medium',
      dominantEmotion: '警惕',
      trope: '暗查线索',
    });
  }
  if (promptId === 'wiki_section') {
    return JSON.stringify({ sentences: [{ text: '陆沉在旧巷发现了新线索。', sources: ['S1'] }] });
  }
  if (promptId === 'learn_preferences') return JSON.stringify({ candidates: [] });
  if (promptId === 'rewrite_selection') {
    return JSON.stringify({ options: [{ text: '夜风掠过青石板，门后忽然响起极轻的敲击声。', note: '更有画面感' }, { text: '门后有轻微的敲击声。', note: '删减环境描写' }] });
  }
  if (promptId === 'write_scene') {
    return '夜色漫过旧巷，陆沉停在半掩的木门前，指尖轻轻拂过门框上的新鲜刻痕。';
  }
  if (promptId === 'continue_scene') {
    return '屋檐滴水落在青石板上，巷尾的灯笼忽然晃了一下。';
  }
  if (promptText.includes('ping') || promptText.includes('结构化')) {
    return JSON.stringify({ ok: true, echo: 'ping' });
  }
  return '已连通';
}

const mockModel = new MockLanguageModelV4({
  provider: 'e2e-mock',
  modelId: 'e2e-mock-v1',
  doGenerate: async (opts) => {
    const wb = opts.providerOptions?.workbench ?? {};
    const promptId = typeof wb.promptId === 'string' ? wb.promptId : 'unknown';
    const text = replyForPrompt(promptId, opts);
    return {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: makeUsage(40, Math.max(10, text.length)),
      warnings: [],
    };
  },
  doStream: async (opts) => {
    const wb = opts.providerOptions?.workbench ?? {};
    const promptId = typeof wb.promptId === 'string' ? wb.promptId : 'unknown';
    const text = replyForPrompt(promptId, opts);
    const parts = [
      { type: 'text-start', id: 'txt-1' },
      { type: 'text-delta', id: 'txt-1', delta: text },
      { type: 'text-end', id: 'txt-1' },
      { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: makeUsage(40, text.length) },
    ];
    return { stream: simulateReadableStream({ chunks: parts, chunkDelayInMs: 0, initialDelayInMs: 0 }) };
  },
});

const started = await startWorkbenchServer({
  port: 3499,
  dataDir: tmpDir,
  modelResolver: () => mockModel,
});

const cleanup = async () => {
  await started.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(0);
};

process.on('SIGINT', () => void cleanup());
process.on('SIGTERM', () => void cleanup());
