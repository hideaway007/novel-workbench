import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const SERVER_INFO = {
  name: 'narrative-workbench',
  version: '0.2.0',
};

const DEFAULT_CANDIDATE_URLS = [
  'http://127.0.0.1:34567', // 叙事工坊 Mac 桌面版默认端口
  'http://127.0.0.1:3456',  // 叙事工坊本机网页版默认端口
];

let cachedBaseUrl: string | null = null;

async function probeWorkbench(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/api/system/status`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { appName?: string };
    return data.appName === '叙事工坊';
  } catch {
    return false;
  }
}

export async function resolveWorkbenchUrl(explicitUrl?: string): Promise<string> {
  const envUrl = explicitUrl || process.env.WORKBENCH_URL;
  if (envUrl?.trim()) {
    return envUrl.trim().replace(/\/+$/, '');
  }
  if (cachedBaseUrl && (await probeWorkbench(cachedBaseUrl))) {
    return cachedBaseUrl;
  }
  for (const candidate of DEFAULT_CANDIDATE_URLS) {
    if (await probeWorkbench(candidate)) {
      cachedBaseUrl = candidate;
      return candidate;
    }
  }
  throw new Error(
    '未检测到运行中的《叙事工坊》本地服务（已探测 127.0.0.1:34567 与 127.0.0.1:3456）。请先打开 叙事工坊.app 或本机网页版，或在环境变量中指定 WORKBENCH_URL。',
  );
}

async function wbFetch(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  urlPath: string,
  body?: unknown,
  explicitUrl?: string,
): Promise<unknown> {
  const base = await resolveWorkbenchUrl(explicitUrl);
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  const payload = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg =
      typeof payload === 'object' && payload !== null && 'error' in payload
        ? String((payload as { error?: { message?: string } }).error?.message || JSON.stringify(payload))
        : String(payload);
    throw new Error(`叙事工坊接口 ${method} ${urlPath} 失败（HTTP ${res.status}）：${msg}`);
  }
  return payload;
}

async function waitForJob(jobId: string, timeoutMs = 20_000, explicitUrl?: string): Promise<unknown> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = (await wbFetch('GET', `/api/jobs/${encodeURIComponent(jobId)}`, undefined, explicitUrl)) as {
      job: { status: string };
    };
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(res.job.status)) {
      return res.job;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`等待后台任务 ${jobId} 超时。`);
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'workbench_status',
    description: '查看运行中的《叙事工坊》服务状态、当前书库路径、模型配置和待接力任务数。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'workbench_list_books',
    description: '列出《叙事工坊》书架上的全部作品及进度摘要。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'workbench_get_outline',
    description: '获取指定书籍的完整卷纲、单元、章节列表、剧情线与伏笔。',
    inputSchema: {
      type: 'object',
      properties: { bookId: { type: 'string', description: '书籍 ID' } },
      required: ['bookId'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_get_chapter',
    description: '读取指定章节的细纲合同、工作区正文、版本号和最新质量检查发现。',
    inputSchema: {
      type: 'object',
      properties: { chapterId: { type: 'string', description: '章节 ID' } },
      required: ['chapterId'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_get_writer_packet',
    description: '生成并获取指定章节的「防泄密写手视图材料包」（自动剥离未揭晓秘密、隐藏别名和作者私有备注），供外部桌面 Agent 写正文使用。',
    inputSchema: {
      type: 'object',
      properties: { chapterId: { type: 'string', description: '章节 ID' } },
      required: ['chapterId'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_save_draft',
    description: '把写好的章节正文直接写入《叙事工坊》工作区（首次入稿自动切至审阅态，已有草稿则保存新版快照），可选自动运行本地 C01–C05 质检。',
    inputSchema: {
      type: 'object',
      properties: {
        chapterId: { type: 'string', description: '章节 ID' },
        body: { type: 'string', description: '章节正文纯文本（段落间用单个换行分隔）' },
        runLocalChecks: { type: 'boolean', description: '保存后是否立即跑本地免 API 质检（C01–C05），默认 true' },
      },
      required: ['chapterId', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_run_local_checks',
    description: '零 API 费用运行指定章节的本地 5 项质检（C01 字数、C02 待确认标记、C03 退化、C04 AI 句式、C05 禁用词/疲劳词）并返回问题列表。',
    inputSchema: {
      type: 'object',
      properties: { chapterId: { type: 'string', description: '章节 ID' } },
      required: ['chapterId'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_record_fact',
    description: '向指定书籍的故事记忆账本补录一条带正文逐字引文校验的事实（state / resource / relation / knowledge / thread / rule / event）。',
    inputSchema: {
      type: 'object',
      properties: {
        bookId: { type: 'string', description: '书籍 ID' },
        seq: { type: 'integer', description: '章节序号（从 1 开始，开书设定填 0）' },
        authorOnly: { type: 'boolean', description: '是否仅作者视图可见，默认 false' },
        event: { type: 'object', description: '符合 LlmExtractedEvent 契约的事件对象' },
      },
      required: ['bookId', 'seq', 'event'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_list_bridge_tasks',
    description: '列出《叙事工坊》中正在等待桌面 Agent 接力完成的任务（当工作台设置为「桌面 Agent 接力」模式时，用户在界面点击开书/细纲/写正文/改写/提取/检查后会产生任务）。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description: '逗号分隔的状态筛选，默认 "pending,claimed"；传 "all" 查看全部近期任务',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_claim_bridge_task',
    description: '领取一个待接力任务，获取防泄密后的完整 system instructions、prompt 和是否需要返回 JSON 的要求。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '接力任务 ID' },
        agentName: { type: 'string', description: '当前 Agent 标识，如 "Codex Desktop" 或 "Gemini Neon"' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_submit_bridge_result',
    description: '提交接力任务的生成结果（纯文本或合法 JSON 字符串），立刻解除《叙事工坊》界面等待并自动完成后续校验与入库。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '接力任务 ID' },
        text: { type: 'string', description: '完整回复内容（若 expectsJson=true，请只返回严格 JSON）' },
        agentName: { type: 'string', description: '当前 Agent 标识' },
      },
      required: ['taskId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_fail_bridge_task',
    description: '取消或标记某个接力任务失败，让《叙事工坊》界面立即退出等待状态。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '接力任务 ID' },
        message: { type: 'string', description: '失败或取消原因说明' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
];

export async function handleToolCall(
  name: string,
  args: Record<string, unknown> = {},
  explicitUrl?: string,
): Promise<unknown> {
  switch (name) {
    case 'workbench_status': {
      const [status, bridge] = await Promise.all([
        wbFetch('GET', '/api/system/status', undefined, explicitUrl),
        wbFetch('GET', '/api/agent-bridge/status', undefined, explicitUrl),
      ]);
      return { workbenchUrl: await resolveWorkbenchUrl(explicitUrl), status, bridge };
    }
    case 'workbench_list_books':
      return wbFetch('GET', '/api/books', undefined, explicitUrl);
    case 'workbench_get_outline': {
      const bookId = String(args.bookId ?? '');
      return wbFetch('GET', `/api/books/${encodeURIComponent(bookId)}/outline`, undefined, explicitUrl);
    }
    case 'workbench_get_chapter': {
      const chapterId = String(args.chapterId ?? '');
      const [detail, findings] = await Promise.all([
        wbFetch('GET', `/api/chapters/${encodeURIComponent(chapterId)}`, undefined, explicitUrl),
        wbFetch('GET', `/api/chapters/${encodeURIComponent(chapterId)}/findings`, undefined, explicitUrl),
      ]);
      return { ...(detail as Record<string, unknown>), ...(findings as Record<string, unknown>) };
    }
    case 'workbench_get_writer_packet': {
      const chapterId = String(args.chapterId ?? '');
      return wbFetch('POST', `/api/chapters/${encodeURIComponent(chapterId)}/packet/adjust`, {}, explicitUrl);
    }
    case 'workbench_save_draft': {
      const chapterId = String(args.chapterId ?? '');
      const body = String(args.body ?? '');
      const runChecks = args.runLocalChecks !== false;
      const cur = (await wbFetch('GET', `/api/chapters/${encodeURIComponent(chapterId)}`, undefined, explicitUrl)) as {
        chapter: { status: string };
        workspace: { version: number } | null;
      };
      let saved: unknown;
      if (!cur.workspace || !['in_review', 'finalized', 'facts_review', 'committed'].includes(cur.chapter.status)) {
        saved = await wbFetch('POST', `/api/chapters/${encodeURIComponent(chapterId)}/paste-draft`, { body }, explicitUrl);
      } else {
        await wbFetch(
          'PUT',
          `/api/chapters/${encodeURIComponent(chapterId)}/workspace`,
          { body, version: cur.workspace.version },
          explicitUrl,
        );
        saved = await wbFetch('POST', `/api/chapters/${encodeURIComponent(chapterId)}/revisions`, { body }, explicitUrl);
      }
      if (!runChecks) return { saved };
      const checkEnq = (await wbFetch(
        'POST',
        `/api/chapters/${encodeURIComponent(chapterId)}/check`,
        { checks: ['C01', 'C02', 'C03', 'C04', 'C05'] },
        explicitUrl,
      )) as { jobId: string };
      await waitForJob(checkEnq.jobId, 20_000, explicitUrl);
      const findings = await wbFetch('GET', `/api/chapters/${encodeURIComponent(chapterId)}/findings`, undefined, explicitUrl);
      return { saved, checks: findings };
    }
    case 'workbench_run_local_checks': {
      const chapterId = String(args.chapterId ?? '');
      const checkEnq = (await wbFetch(
        'POST',
        `/api/chapters/${encodeURIComponent(chapterId)}/check`,
        { checks: ['C01', 'C02', 'C03', 'C04', 'C05'] },
        explicitUrl,
      )) as { jobId: string };
      const job = await waitForJob(checkEnq.jobId, 20_000, explicitUrl);
      const findings = await wbFetch('GET', `/api/chapters/${encodeURIComponent(chapterId)}/findings`, undefined, explicitUrl);
      return { job, ...(findings as Record<string, unknown>) };
    }
    case 'workbench_record_fact': {
      const bookId = String(args.bookId ?? '');
      const seq = Number(args.seq ?? 0);
      const authorOnly = Boolean(args.authorOnly);
      return wbFetch(
        'POST',
        `/api/books/${encodeURIComponent(bookId)}/ledger`,
        { seq, authorOnly, acknowledgedWarnings: [], event: args.event },
        explicitUrl,
      );
    }
    case 'workbench_list_bridge_tasks': {
      const status = typeof args.status === 'string' && args.status.trim() ? args.status.trim() : 'pending,claimed';
      const qs = status === 'all' ? '' : `?status=${encodeURIComponent(status)}`;
      return wbFetch('GET', `/api/agent-bridge/tasks${qs}`, undefined, explicitUrl);
    }
    case 'workbench_claim_bridge_task': {
      const taskId = String(args.taskId ?? '');
      const agentName = typeof args.agentName === 'string' ? args.agentName : 'desktop-agent';
      return wbFetch(
        'POST',
        `/api/agent-bridge/tasks/${encodeURIComponent(taskId)}/claim`,
        { agentName },
        explicitUrl,
      );
    }
    case 'workbench_submit_bridge_result': {
      const taskId = String(args.taskId ?? '');
      const text = String(args.text ?? '');
      const agentName = typeof args.agentName === 'string' ? args.agentName : undefined;
      return wbFetch(
        'POST',
        `/api/agent-bridge/tasks/${encodeURIComponent(taskId)}/complete`,
        { text, agentName },
        explicitUrl,
      );
    }
    case 'workbench_fail_bridge_task': {
      const taskId = String(args.taskId ?? '');
      const message = typeof args.message === 'string' ? args.message : '桌面 Agent 已取消任务。';
      return wbFetch(
        'POST',
        `/api/agent-bridge/tasks/${encodeURIComponent(taskId)}/fail`,
        { message },
        explicitUrl,
      );
    }
    default:
      throw new Error(`未知工具：${name}`);
  }
}

export async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  explicitUrl?: string,
): Promise<Record<string, unknown> | null> {
  // Notifications have no id and require no response
  if (msg.id === undefined) {
    return null;
  }

  try {
    switch (msg.method) {
      case 'initialize': {
        const clientVersion =
          typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2024-11-05';
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: clientVersion,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
          },
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id: msg.id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id: msg.id, result: { tools: MCP_TOOLS } };
      case 'tools/call': {
        const toolName = String(msg.params?.name ?? '');
        const toolArgs =
          msg.params?.arguments && typeof msg.params.arguments === 'object'
            ? (msg.params.arguments as Record<string, unknown>)
            : {};
        try {
          const data = await handleToolCall(toolName, toolArgs, explicitUrl);
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
              isError: false,
            },
          };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
              isError: true,
            },
          };
        }
      }
      default:
        return {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        };
    }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    };
  }
}

export function startMcpStdioServer(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      return;
    }
    void handleJsonRpcMessage(parsed).then((resp) => {
      if (resp) {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      }
    });
  });
}

const isDirectMain =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectMain) {
  startMcpStdioServer();
}
