import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BookSettings } from '../../src/shared/contracts.js';
import { startWorkbenchServer } from '../../src/server/index.js';
import { handleJsonRpcMessage } from '../../src/server/mcp.js';
import {
  detectInstalledLocalClis,
  parseLocalCliModelSpec,
  resolveLocalCliBinary,
} from '../../src/server/llm/local-cli-model.js';
import { loadPrompt } from '../../src/server/llm/prompts.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function startTempServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-agent-bridge-test-'));
  const srv = await startWorkbenchServer({ port: 0, dataDir: dir, runtime: 'web', webDistDir: null });
  cleanups.push(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { srv, baseUrl: `http://127.0.0.1:${srv.port}` };
}

async function jsonReq<T>(baseUrl: string, method: string, urlPath: string, body?: unknown): Promise<T> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  if (!res.ok) {
    throw new Error(`${method} ${urlPath} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

describe('Desktop Agent Bridge, Local CLI & MCP Server', () => {
  it('supports keyless agent-bridge provider + MCP claim/submit full roundtrip', async () => {
    const { baseUrl } = await startTempServer();

    // 1. Register agent-bridge without API key and test connection (instant ok)
    const testRes = await jsonReq<{ ok: boolean; promptStructuredOk: boolean }>(baseUrl, 'POST', '/api/settings/test', {
      providerId: 'agent-bridge',
      model: 'desktop-agent',
      typeOverride: 'agent-bridge',
      baseURLOverride: null,
    });
    expect(testRes.ok).toBe(true);
    expect(testRes.promptStructuredOk).toBe(true);

    const savedProv = await jsonReq<{ provider: { id: string; type: string; hasKey: boolean } }>(
      baseUrl,
      'PUT',
      '/api/settings/providers',
      {
        id: 'agent-bridge',
        label: '桌面 Agent 接力',
        type: 'agent-bridge',
        baseURL: null,
      },
    );
    expect(savedProv.provider.type).toBe('agent-bridge');
    expect(savedProv.provider.hasKey).toBe(false);

    await jsonReq(baseUrl, 'PUT', '/api/settings/models', {
      applyToAllCore: {
        providerId: 'agent-bridge',
        model: 'desktop-agent',
        contextWindow: 200000,
        maxOutputTokens: 8192,
        temperature: null,
        structuredMode: 'prompt',
        priceInputPerM: null,
        priceOutputPerM: null,
      },
    });

    const sysStatus = await jsonReq<{ coreRolesConfigured: boolean; configuredRoleCount: number }>(
      baseUrl,
      'GET',
      '/api/system/status',
    );
    expect(sysStatus.coreRolesConfigured).toBe(true);
    expect(sysStatus.configuredRoleCount).toBe(6);

    // 2. Verify MCP initialize + tools/list + workbench_status
    const initResp = await handleJsonRpcMessage(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
      baseUrl,
    );
    expect(initResp?.result).toBeTruthy();

    const listToolsResp = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, baseUrl);
    const tools = (listToolsResp?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.some((t) => t.name === 'workbench_claim_bridge_task')).toBe(true);
    expect(tools.some((t) => t.name === 'workbench_submit_bridge_result')).toBe(true);

    // 3. Create book & trigger a real setup_concepts AI job routed through agent-bridge
    const { bookId } = await jsonReq<{ bookId: string }>(baseUrl, 'POST', '/api/books', {
      title: '接力测试书',
      genre: '悬疑',
      synopsis: '一把丢失的钥匙引出三代旧账',
    });

    const { jobId } = await jsonReq<{ jobId: string }>(baseUrl, 'POST', `/api/books/${bookId}/setup/concepts`, {
      idea: '一把丢失的钥匙引出三代旧账',
      genre: '悬疑',
    });

    // Wait until pending bridge task appears
    let pendingTaskId = '';
    for (let i = 0; i < 40; i++) {
      const listResp = await handleJsonRpcMessage(
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'workbench_list_bridge_tasks', arguments: {} } },
        baseUrl,
      );
      const parsed = JSON.parse(
        ((listResp?.result as { content: Array<{ text: string }> }).content[0]!.text),
      ) as { tasks: Array<{ id: string; promptId: string }> };
      if (parsed.tasks.length > 0) {
        pendingTaskId = parsed.tasks[0]!.id;
        expect(parsed.tasks[0]!.promptId).toBe('setup_concepts');
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(pendingTaskId).not.toBe('');

    // Claim via MCP
    const claimResp = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'workbench_claim_bridge_task',
          arguments: { taskId: pendingTaskId, agentName: 'Codex Desktop Test' },
        },
      },
      baseUrl,
    );
    const claimed = JSON.parse(
      ((claimResp?.result as { content: Array<{ text: string }> }).content[0]!.text),
    ) as { task: { status: string; claimedBy: string; expectsJson: boolean } };
    expect(claimed.task.status).toBe('claimed');
    expect(claimed.task.claimedBy).toBe('Codex Desktop Test');
    expect(claimed.task.expectsJson).toBe(true);

    // Submit valid LlmConcepts JSON via MCP
    const conceptsPayload = {
      concepts: [
        {
          title: '接力测试书',
          logline: '一把铜钥匙牵出三代当铺旧账。',
          protagonist: '周明',
          desire: '查清祖父失踪真相',
          coreConflict: '每次开锁都会触发旧账主上门索债',
          engine: '一锁一案串起百年家族秘史',
          differentiators: ['强规矩约束', '双视角信息差'],
          risks: ['前两章设定密度高'],
        },
        {
          title: '接力测试书',
          logline: '失踪钥匙背后的替身交易。',
          protagonist: '周明',
          desire: '拿回被典当的姓名',
          coreConflict: '真假继承人在七日内争夺暗账',
          engine: '七日倒计时与多方博弈',
          differentiators: ['强悬念钩子', '反套路主角'],
          risks: ['多线并行易分散焦点'],
        },
        {
          title: '接力测试书',
          logline: '雨夜旧锁匠的最后一张欠条。',
          protagonist: '周明',
          desire: '守住老铺不破规矩',
          coreConflict: '违禁之物入柜引发全城旧怨反扑',
          engine: '单元怪谈串联主线真相',
          differentiators: ['市井细节扎实', '代价清晰可验证'],
          risks: ['需要平衡单元节奏与主线推进'],
        },
      ],
    };

    const submitResp = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'workbench_submit_bridge_result',
          arguments: { taskId: pendingTaskId, text: JSON.stringify(conceptsPayload), agentName: 'Codex Desktop Test' },
        },
      },
      baseUrl,
    );
    expect((submitResp?.result as { isError: boolean }).isError).toBe(false);

    // Verify background setup_concepts job succeeded with our bridged concepts!
    let jobStatus = '';
    for (let i = 0; i < 40; i++) {
      const { job } = await jsonReq<{ job: { status: string } }>(baseUrl, 'GET', `/api/jobs/${jobId}`);
      jobStatus = job.status;
      if (['succeeded', 'failed'].includes(jobStatus)) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(jobStatus).toBe('succeeded');

    const setupState = await jsonReq<{ latestDrafts: { concepts: { output: { concepts: unknown[] } } | null } }>(
      baseUrl,
      'GET',
      `/api/books/${bookId}/setup`,
    );
    expect(setupState.latestDrafts.concepts?.output.concepts).toHaveLength(3);
  });

  it('rejects unsafe or missing local-cli binaries cleanly and exposes detection info', async () => {
    const { baseUrl } = await startTempServer();
    expect(resolveLocalCliBinary('codex; rm -rf /')).toBeNull();
    expect(resolveLocalCliBinary('/nonexistent/path/to/cli')).toBeNull();

    const detected = detectInstalledLocalClis();
    expect(detected.map((d) => d.kind)).toEqual(['codex', 'claude', 'gemini']);

    const probe = await jsonReq<{ ok: boolean; textOk: boolean; summary: string }>(
      baseUrl,
      'POST',
      '/api/settings/test',
      {
        providerId: 'missing-cli',
        model: 'default',
        typeOverride: 'local-cli',
        baseURLOverride: 'definitely-not-installed-cli-xyz',
      },
    );
    expect(probe.ok).toBe(false);
    expect(probe.textOk).toBe(false);
    expect(probe.summary).toContain('未找到 CLI 命令');
  });

  it('autoAfterDraft check under agent-bridge runs only local C01-C05 and does not auto-enqueue autofix patch tasks', async () => {
    const { baseUrl } = await startTempServer();

    await jsonReq(baseUrl, 'PUT', '/api/settings/providers', {
      id: 'agent-bridge',
      label: '桌面 Agent 接力',
      type: 'agent-bridge',
      baseURL: null,
    });
    await jsonReq(baseUrl, 'PUT', '/api/settings/models', {
      applyToAllCore: {
        providerId: 'agent-bridge',
        model: 'desktop-agent',
        contextWindow: 200000,
        maxOutputTokens: 8192,
        temperature: null,
        structuredMode: 'prompt',
        priceInputPerM: null,
        priceOutputPerM: null,
      },
    });

    const { bookId } = await jsonReq<{ bookId: string }>(baseUrl, 'POST', '/api/books', {
      title: '接力质检测试',
      genre: '悬疑',
      synopsis: '测试禁用词与自动检查不触发接力单',
    });
    await jsonReq(baseUrl, 'PATCH', `/api/books/${bookId}`, {
      settings: { forbiddenPhrases: ['五味杂陈'] },
    });
    const { volume } = await jsonReq<{ volume: { id: string } }>(baseUrl, 'POST', '/api/volumes', {
      bookId,
      title: '卷一',
    });
    const { unit } = await jsonReq<{ unit: { id: string } }>(baseUrl, 'POST', '/api/units', {
      volumeId: volume.id,
      title: '单元一',
    });
    const { chapter } = await jsonReq<{ chapter: { id: string } }>(baseUrl, 'POST', '/api/chapters', {
      unitId: unit.id,
      title: '第一章',
    });

    const pasted = await jsonReq<{ revision: { id: string } }>(
      baseUrl,
      'POST',
      `/api/chapters/${chapter.id}/paste-draft`,
      { body: '他心里五味杂陈，摸了摸袖中那把【待确认：是不是铜钥匙？】转身离开。' },
    );

    // choose-variant enqueues check_chapter with autoAfterDraft: true
    const chosen = await jsonReq<{ checkJobId: string | null }>(
      baseUrl,
      'POST',
      `/api/chapters/${chapter.id}/choose-variant`,
      { revisionId: pasted.revision.id },
    );
    expect(chosen.checkJobId).toBeTruthy();

    let status = '';
    for (let i = 0; i < 40; i++) {
      const { job } = await jsonReq<{ job: { status: string } }>(baseUrl, 'GET', `/api/jobs/${chosen.checkJobId}`);
      status = job.status;
      if (['succeeded', 'failed'].includes(status)) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(status).toBe('succeeded');

    // Wait briefly to confirm no autofix_chapter job was scheduled
    await new Promise((r) => setTimeout(r, 200));
    const { jobs } = await jsonReq<{ jobs: Array<{ type: string }> }>(baseUrl, 'GET', `/api/jobs?bookId=${bookId}`);
    expect(jobs.some((j) => j.type === 'autofix_chapter')).toBe(false);

    const { tasks } = await jsonReq<{ tasks: unknown[] }>(baseUrl, 'GET', '/api/agent-bridge/tasks');
    expect(tasks).toHaveLength(0);

    const { checkRuns, findings } = await jsonReq<{
      checkRuns: Array<{ checkId: string; status: string }>;
      findings: Array<{ check_id: string }>;
    }>(baseUrl, 'GET', `/api/chapters/${chapter.id}/findings`);
    expect(checkRuns.map((r) => r.checkId).sort()).toEqual(['C01', 'C02', 'C03', 'C04', 'C05']);
    expect(findings.some((f) => f.check_id === 'C05')).toBe(true);
    expect(findings.some((f) => f.check_id === 'C02')).toBe(true);
  });

  it('parses Codex local-cli reasoning effort defaults and book single-variant defaults', () => {
    expect(parseLocalCliModelSpec('default')).toEqual({ explicitModel: null, reasoningEffort: 'low' });
    expect(parseLocalCliModelSpec('default:medium')).toEqual({ explicitModel: null, reasoningEffort: 'medium' });
    expect(parseLocalCliModelSpec('gpt-5.4:high')).toEqual({ explicitModel: 'gpt-5.4', reasoningEffort: 'high' });
    expect(parseLocalCliModelSpec('gpt-5.4')).toEqual({ explicitModel: 'gpt-5.4', reasoningEffort: 'low' });

    const defaults = BookSettings.parse({});
    expect(defaults.keyChapterVariants).toBe(1);
    expect(defaults.sceneCountMin).toBe(1);
    expect(defaults.sceneCountMax).toBe(3);

    expect(loadPrompt('write_scene').variables).toEqual([
      'scene',
      'scene_chars',
      'writer_contract',
      'writer_packet',
      'written_scenes',
    ]);
    expect(loadPrompt('propose_outlines').variables).toEqual([
      'beat',
      'cliches',
      'debts',
      'delivery_brief',
      'expected_but_absent',
      'note',
      'planner_packet',
      'previous_tail',
      'recent_tropes',
      'review_feedback',
      'scene_max',
      'scene_min',
      'target_chars',
    ]);
    expect(loadPrompt('continue_scene').variables).toEqual([
      'remaining_chars',
      'scene',
      'scene_text',
      'writer_contract',
      'writer_packet',
    ]);
    expect(loadPrompt('fit_scene').variables).toEqual([
      'anchors',
      'bounds',
      'original_chars',
      'previous',
      'scene',
      'source',
      'target_chars',
      'writer_contract',
      'writer_packet',
    ]);
    expect(loadPrompt('setup_style').variables).toEqual(['author_samples', 'premise_public', 'scene']);
    expect(loadPrompt('plan_beats').variables).toEqual(['est_chapters', 'previous_end', 'threads', 'unit']);
  });
});
