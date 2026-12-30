import type { z } from 'zod';
import type {
  BackupInfo,
  BookSummary,
  JobSummary,
  ModelsSettings,
  ModelsUpdateBody,
  ProviderPreset,
  ProviderUpsertBody,
  SystemStatus,
  TestModelBody,
  TestModelResult,
} from '../../shared/api-types';
import type { ProviderConfig } from '../../shared/contracts';

export interface AgentBridgeTaskView {
  id: string;
  status: 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled';
  role: string;
  promptId: string;
  model: string;
  instructions: string;
  prompt: string;
  expectsJson: boolean;
  createdAt: string;
  claimedBy: string | null;
  claimedAt: string | null;
  completedAt: string | null;
  responsePreview: string | null;
  errorMessage: string | null;
}

export interface AgentBridgeStatus {
  ready: boolean;
  pendingCount: number;
  localClis: Array<{ kind: 'codex' | 'claude' | 'gemini'; command: string; resolvedPath: string | null; installed: boolean }>;
  mcpEntry: string;
  mcpConfigSnippet: {
    mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
  };
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;

  constructor(code: string, message: string, status: number, details: unknown = null) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

declare global {
  interface Window {
    __STANDALONE_HTML__?: boolean;
    __WORKBENCH_STANDALONE_API__?: (path: string, init?: RequestInit) => Promise<unknown>;
    __WORKBENCH_STANDALONE_STREAM__?: (
      jobId: string,
      handlers: { onText: (delta: string) => void; onFinished: () => void },
    ) => () => void;
    __WORKBENCH_STANDALONE_EXPORT__?: (bookId: string, format: 'txt' | 'md', titles: boolean, options?: {from:number;to:number;indent:boolean}) => void;
    __WORKBENCH_STANDALONE_RESET__?: () => void;
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  if (typeof window !== 'undefined' && typeof window.__WORKBENCH_STANDALONE_API__ === 'function') {
    return (await window.__WORKBENCH_STANDALONE_API__(path, init)) as T;
  }
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const errObj = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiClientError(
      errObj?.code ?? 'INTERNAL',
      errObj?.message ?? `请求失败（状态码 ${res.status}）`,
      res.status,
      errObj?.details ?? null,
    );
  }
  return payload as T;
}

export function createJobEventStream(
  jobId: string,
  handlers: {
    onText: (delta: string) => void;
    onDraft?: (variant: number, body: string) => void;
    onFinished: () => void;
  },
): () => void {
  if (typeof window !== 'undefined' && typeof window.__WORKBENCH_STANDALONE_STREAM__ === 'function') {
    return window.__WORKBENCH_STANDALONE_STREAM__(jobId, handlers);
  }
  const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
  // 整章写作的同一条流会依次写多稿。重连先收已落盘场次，不能再和断线前的缓存拼接。
  const parts = new Map<number, string>();
  let current = 0;
  let replace = '';
  if (handlers.onDraft) {
    es.addEventListener('open', () => {
      parts.clear();
      current = 0;
      replace = '';
    });
    es.addEventListener('progress', (ev) => {
      try {
        const { step } = JSON.parse((ev as MessageEvent).data) as { step?: string };
        if (step?.startsWith('scene_replace:')) replace = step;
      } catch {
        // 进度包无效不影响正文事件。
      }
    });
  }
  es.addEventListener('text', (ev) => {
    try {
      const { delta, variant, scene } = JSON.parse((ev as MessageEvent).data) as {
        delta?: string; variant?: number; scene?: number;
      };
      if (!delta) return;
      if (handlers.onDraft && variant != null && scene != null) {
        if (current !== variant) {
          current = variant;
          parts.clear();
        }
        const reset = replace === `scene_replace:${variant}:${scene}`;
        parts.set(scene, reset ? delta : (parts.get(scene) ?? '') + delta);
        if (reset) replace = '';
        handlers.onDraft(variant, Array.from(parts.values()).join('\n'));
      } else {
        handlers.onText(delta);
      }
    } catch {
      // ignore
    }
  });
  es.addEventListener('finished', () => {
    es.close();
    handlers.onFinished();
  });
  return () => es.close();
}

const request = apiFetch;

export const api = {
  getSystemStatus: () => request<SystemStatus>('/api/system/status'),
  listBooks: () => request<{ books: BookSummary[] }>('/api/books'),
  listPresets: () => request<{ presets: ProviderPreset[] }>('/api/settings/provider-presets'),
  listProviders: () =>
    request<{ providers: Array<z.infer<typeof ProviderConfig>> }>('/api/settings/providers'),
  upsertProvider: (body: ProviderUpsertBody) =>
    request<{ provider: z.infer<typeof ProviderConfig> }>('/api/settings/providers', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteProvider: (id: string) =>
    request<{ ok: boolean }>(`/api/settings/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getModels: () => request<ModelsSettings>('/api/settings/models'),
  updateModels: (body: ModelsUpdateBody) =>
    request<ModelsSettings>('/api/settings/models', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  testModel: (body: TestModelBody) =>
    request<TestModelResult>('/api/settings/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getUiPrefs: () => request<{ prefs: import('../../shared/api-types').ReadingPreferences }>('/api/settings/ui-prefs'),
  updateUiPrefs: (patch: Partial<import('../../shared/api-types').ReadingPreferences>) =>
    request<{ prefs: import('../../shared/api-types').ReadingPreferences }>('/api/settings/ui-prefs', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  listBackups: () => request<{ backups: BackupInfo[]; dataDir: string }>('/api/settings/backups'),
  createBackup: () =>
    request<{ backup: BackupInfo; backups: BackupInfo[] }>('/api/settings/backups', {
      method: 'POST',
    }),
  listJobs: (status?: string) =>
    request<{ jobs: JobSummary[] }>(
      status ? `/api/jobs?status=${encodeURIComponent(status)}` : '/api/jobs',
    ),
  resumeJob: (id: string) =>
    request<{ job: JobSummary }>(`/api/jobs/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    }),
  cancelJob: (id: string) =>
    request<{ job: JobSummary }>(`/api/jobs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),

  // ── 故事记忆与检索（阶段 2） ──
  importDemoMiniBook: () =>
    request<{ bookId: string; title: string }>('/api/books/demo-mini-book', {
      method: 'POST',
    }),
  getBookDetail: (bookId: string) =>
    request<{
      book: { id: string; title: string; genre: string };
      maxCommittedSeq: number;
      chapters: Array<{
        id: string;
        seq: number;
        title: string;
        status: string;
        isKey: number;
        targetChars: number;
        committedAt: string | null;
        publishedAt: string | null;
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}`),
  deleteBook: (bookId: string, confirmTitle: string) =>
    request<{ ok: boolean }>(`/api/books/${encodeURIComponent(bookId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmTitle }),
    }),
  getChapterText: (bookId: string, seq: number) =>
    request<{
      chapter: { id: string; seq: number; title: string; status: string; revisionId: string | null };
      paragraphs: string[];
      charCount: number;
    }>(`/api/books/${encodeURIComponent(bookId)}/chapters/${seq}/text`),
  getEntities: (bookId: string, asOf: number, view: 'author' | 'writer') =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      entities: Array<{
        id: string;
        code?: string;
        name: string;
        type: string;
        tier: string;
        description: string;
        profile_json?: string;
        secret_notes?: string;
        first_seq?: number | null;
        aliases: Array<
          | string
          | {
              id: string;
              alias: string;
              kind: string;
              is_secret: number;
              revealed_seq: number | null;
            }
        >;
        role?: string | null;
        speechHabits?: string[];
        speechSamples?: string[];
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/entities?asOf=${asOf}&view=${view}`),
  mergeEntity: (sourceId: string, targetEntityId: string, aliasIsSecret: boolean) =>
    request<{ sourceId: string; finalTargetId: string; secretPropositionId: string | null }>(
      `/api/entities/${encodeURIComponent(sourceId)}/merge`,
      {
        method: 'POST',
        body: JSON.stringify({ targetEntityId, aliasIsSecret }),
      },
    ),
  getBookState: (bookId: string, asOf: number, view: 'author' | 'writer', entityId?: string) =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      states: Array<{
        id: string;
        groupKey: string;
        subjectId: string | null;
        subjectMask: string;
        attribute: string;
        attributeLabel: string;
        slot: string;
        value: string;
        seq: number;
        para: number | null;
        quote: string;
        summary: string;
        expiresText: string;
        authorOnly: boolean;
      }>;
      relations: Array<{
        id: string;
        from: string;
        to: string;
        fromId: string | null;
        toId: string | null;
        attribute: string;
        value: string;
        score: number | null;
        seq: number;
        para: number | null;
        quote: string;
        summary: string;
        authorOnly: boolean;
      }>;
      resources: Array<{
        subjectKey: string;
        subjectMask: string;
        ownerName: string;
        resource: string;
        amount: number;
        unknownInitial: boolean;
        lastSeq: number;
        lastEventId: string;
        lastQuote: string;
        lastPara: number | null;
      }>;
    }>(
      `/api/books/${encodeURIComponent(bookId)}/state?asOf=${asOf}&view=${view}${entityId ? `&entity=${encodeURIComponent(entityId)}` : ''}`,
    ),
  getKnowledgeMatrix: (bookId: string, asOf: number, view: 'author' | 'writer') =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      characters: Array<{ id: string; code: string; name: string }>;
      rows: Array<{
        proposition: {
          id: string;
          code: string;
          text: string;
          truth?: string;
          isSecret: boolean;
          createdSeq: number;
        };
        holders: Record<string, { stance: string; label: string; seq: number | null }>;
        reader: { stance: string; label: string; seq: number | null };
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/knowledge?asOf=${asOf}&view=${view}`),
  getThreads: (bookId: string, asOf: number, view: 'author' | 'writer') =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      threads: Array<{
        id: string;
        code: string;
        type: string;
        title: string;
        description: string;
        secret_answer: string;
        importance: number;
        due_from_seq: number | null;
        due_to_seq: number | null;
        state: 'planned' | 'open' | 'resolved' | 'abandoned';
        last_action: string | null;
        lastActionLabel: string | null;
        last_seq: number | null;
        is_overdue: boolean;
        is_stale_long: boolean;
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/threads?asOf=${asOf}&view=${view}`),
  getRules: (bookId: string, asOf: number, view: 'author' | 'writer') =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      powerLevels: Array<{ id: string; system: string; rank: number; name: string; meaning: string }>;
      rules: Array<{
        id: string;
        code: string;
        category: string;
        text: string;
        current_text: string;
        boundary: string;
        cost: string;
        author_only: number;
        exceptions: Array<{ eventId: string; seq: number; para: number | null; valueText: string; quote: string; summary: string }>;
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/rules?asOf=${asOf}&view=${view}`),
  getTimeline: (bookId: string, asOf: number, view: 'author' | 'writer') =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      events: Array<{
        id: string;
        seq: number;
        ordinal: number;
        kind: string;
        truthLabel: string;
        timeMode: string;
        storyDay: number | null;
        summary: string;
        authorNote: string;
        authorOnly: boolean;
        quote: string;
        para: number | null;
        origin: string;
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/timeline?asOf=${asOf}&view=${view}`),
  getHistory: (
    bookId: string,
    asOf: number,
    view: 'author' | 'writer',
    params: { subjectId?: string; attribute?: string; slot?: string; propositionId?: string; threadId?: string },
  ) => {
    const sp = new URLSearchParams({ asOf: String(asOf), view });
    if (params.subjectId) sp.set('subjectId', params.subjectId);
    if (params.attribute) sp.set('attribute', params.attribute);
    if (params.slot !== undefined) sp.set('slot', params.slot);
    if (params.propositionId) sp.set('propositionId', params.propositionId);
    if (params.threadId) sp.set('threadId', params.threadId);
    return request<{
      history: Array<{
        id: string;
        seq: number;
        kind: string;
        op: string;
        valueText: string | null;
        summary: string;
        truthLabel: string;
        authorNote: string;
        authorOnly: boolean;
        quote: string;
        para: number | null;
        origin: string;
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/history?${sp.toString()}`);
  },
  searchBook: (bookId: string, q: string, asOf: number, view: 'author' | 'writer') =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      usedVector: boolean;
      chunks: Array<{
        chunkId: number;
        chapterId: string;
        seq: number;
        paraStart: number;
        paraEnd: number;
        body: string;
        expandedBody: string;
        score: number;
        matchedBy: Array<'fts' | 'vector'>;
      }>;
      events: Array<{
        eventId: string;
        seq: number;
        para: number | null;
        quote: string;
        summary: string;
        label: string;
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/search?q=${encodeURIComponent(q)}&asOf=${asOf}&view=${view}`),
  getWikiPages: (bookId: string, asOf: number, view: 'author' | 'writer') =>
    request<{
      asOf: number;
      view: 'author' | 'writer';
      pages: Array<{
        pageKind: 'entity' | 'relationship' | 'plotline';
        pageKey: string;
        title: string;
        view: 'author' | 'writer';
        sectionCount: number;
        latestSeqTo: number | null;
        hasStale: boolean;
      }>;
    }>(`/api/books/${encodeURIComponent(bookId)}/wiki?asOf=${asOf}&view=${view}`),
  getWikiDetail: (
    bookId: string,
    kind: 'entity' | 'relationship' | 'plotline',
    key: string,
    asOf: number,
    view: 'author' | 'writer',
  ) =>
    request<{
      notice: string | null;
      sections: Array<{
        id: string;
        volumeIdx: number;
        volumeTitle: string;
        seqFrom: number;
        seqTo: number;
        sentences: Array<{ text: string; seqs: number[] }>;
        isStale: boolean;
        builtAt: string;
      }>;
    }>(
      `/api/books/${encodeURIComponent(bookId)}/wiki/${kind}/${encodeURIComponent(key)}?asOf=${asOf}&view=${view}`,
    ),
  rebuildWiki: (bookId: string) =>
    request<{ jobId: string }>(`/api/books/${encodeURIComponent(bookId)}/wiki/rebuild`, {
      method: 'POST',
    }),
  supersedeEvent: (eventId: string) =>
    request<{ supersededId: string }>(`/api/ledger/${encodeURIComponent(eventId)}/supersede`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getAgentBridgeStatus: () => request<AgentBridgeStatus>('/api/agent-bridge/status'),
  listAgentBridgeTasks: (status?: string) =>
    request<{ tasks: AgentBridgeTaskView[] }>(
      `/api/agent-bridge/tasks${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),
  completeAgentBridgeTask: (taskId: string, text: string, agentName?: string) =>
    request<{ task: AgentBridgeTaskView }>(`/api/agent-bridge/tasks/${encodeURIComponent(taskId)}/complete`, {
      method: 'POST',
      body: JSON.stringify({ text, agentName }),
    }),
  failAgentBridgeTask: (taskId: string, message?: string) =>
    request<{ task: AgentBridgeTaskView }>(`/api/agent-bridge/tasks/${encodeURIComponent(taskId)}/fail`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatLocalTime(iso: string | null): string {
  if (!iso) return '尚无记录';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}
