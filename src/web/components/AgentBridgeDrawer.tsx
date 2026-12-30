import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Check, Copy, Send, X } from 'lucide-react';
import { useState } from 'react';
import { api, type AgentBridgeTaskView } from '../api/client';
import { Modal } from '../studio/common';
import { useUiStore } from '../store/ui';

const PROMPT_LABELS: Record<string, string> = {
  setup_concepts: '开书 · 构思方向',
  setup_world: '开书 · 人物与世界设定',
  setup_style: '开书 · 试写三种文风',
  setup_outline: '开书 · 三卷全书大纲',
  plan_units: '开书 · 拆分剧情单元',
  plan_beats: '开书 · 编排章节看点',
  cliches: '细纲 · 排查俗套走向',
  propose_outlines: '细纲 · 生成三套方案',
  review_proposals: '细纲 · 审校防泄密',
  dependency_plan: '备料 · 分析需查前文',
  gap_analysis: '备料 · 检查资料缺口',
  gap_check: '备料 · 复核缺口证据',
  old_debts: '备料 · 梳理前文伏笔',
  fragment_safety: '备料 · 校验片段防泄密',
  write_scene: '写正文 · 撰写场景',
  continue_scene: '写正文 · 续写补足篇幅',
  fit_scene: '写正文 · 调整场景字数',
  rewrite_selection: '改写 · 选段润色',
  assist: '写作助手 · 生成候选',
  extract_facts: '记忆 · 提取本章变化',
  complete_facts: '记忆 · 查漏补缺',
  digest: '记忆 · 生成本章摘要',
  check_state: '检查 · 状态连贯',
  check_knowledge: '检查 · 知情不泄密',
  check_rules: '检查 · 规则边界',
  check_contract: '检查 · 细纲完成度',
  extract_claims: '检查 · 拆解前文说法',
  verify_claims: '检查 · 核对前文证据',
  blind_reader: '检查 · 陌生读者视角',
  patch: '修稿 · 生成局部修补',
  wiki_section: '百科 · 归纳人物与剧情',
  health_audit: '体检 · 全书节奏分析',
};

function labelForPrompt(promptId: string): string {
  return PROMPT_LABELS[promptId] ?? promptId;
}

function formatPromptBundle(task: AgentBridgeTaskView): string {
  return [
    `【叙事工坊接力任务 · ${labelForPrompt(task.promptId)}${task.expectsJson ? ' · 请严格只输出 JSON' : ''}】`,
    task.instructions ? `\n=== 系统要求 ===\n${task.instructions}` : '',
    `\n=== 任务正文 ===\n${task.prompt}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function AgentBridgeDrawer() {
  const demo = typeof window !== 'undefined' && Boolean(window.__STANDALONE_HTML__);
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>('');
  const [replyText, setReplyText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const tasksQuery = useQuery({
    queryKey: ['agent-bridge-tasks'],
    queryFn: () => api.listAgentBridgeTasks('pending,claimed'),
    enabled: !demo,
    refetchInterval: (q) => ((q.state.data?.tasks.length ?? 0) > 0 || open ? 2000 : 5000),
  });

  const completeMutation = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) =>
      api.completeAgentBridgeTask(id, text, '手动回传'),
    onSuccess: () => {
      setReplyText('');
      void queryClient.invalidateQueries({ queryKey: ['agent-bridge-tasks'] });
      pushToast('已回传给工作台，任务继续执行。', 'ok');
    },
    onError: (err) => {
      pushToast(err instanceof Error ? err.message : '回传失败，请检查内容。', 'error');
    },
  });

  const failMutation = useMutation({
    mutationFn: (id: string) => api.failAgentBridgeTask(id, '用户在接力面板取消了该任务。'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['agent-bridge-tasks'] });
      pushToast('已取消该接力任务。', 'info');
    },
  });

  if (demo) return null;
  const tasks = tasksQuery.data?.tasks ?? [];
  if (tasks.length === 0 && !open) return null;

  const activeTask = tasks.find((t) => t.id === selectedId) ?? tasks[0] ?? null;

  const copyPrompt = async (task: AgentBridgeTaskView) => {
    try {
      await navigator.clipboard.writeText(formatPromptBundle(task));
      setCopiedId(task.id);
      pushToast('已复制完整提示词（已自动剥离未揭晓秘密），可粘贴给任意桌面 AI。', 'ok');
      setTimeout(() => setCopiedId((prev) => (prev === task.id ? null : prev)), 2000);
    } catch {
      pushToast('复制失败，请手动选中下方提示词复制。', 'error');
    }
  };

  return (
    <>
      {tasks.length > 0 && (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-2.5 text-[13px]"
          style={{
            backgroundColor: 'var(--accent-soft, rgba(160, 100, 40, 0.09))',
            borderColor: 'var(--border)',
            color: 'var(--text-primary)',
          }}
        >
          <div className="flex items-center gap-2">
            <Bot size={15} strokeWidth={1.6} style={{ color: 'var(--accent)' }} />
            <span>
              {activeTask?.claimedBy ? (
                <>
                  <strong>{activeTask.claimedBy}</strong> 正在处理：<strong>{labelForPrompt(activeTask.promptId)}</strong>
                  {tasks.length > 1 ? `（另有 ${tasks.length - 1} 项排队）` : ''}
                </>
              ) : (
                <>
                  <strong>已暂停等待桌面 Agent 接单（未自动调模型）</strong>：
                  <strong>{activeTask ? labelForPrompt(activeTask.promptId) : ''}</strong>
                  {tasks.length > 1 ? ` 等 ${tasks.length} 项` : ''}
                  {' · 请喊 T3 Code / Codex 桌面端接单，或点右侧手动回传'}
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="rounded-md px-3 py-1 text-[12.5px] font-medium transition-opacity hover:opacity-90"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              查看 / 手动回传
            </button>
          </div>
        </div>
      )}

      {open && (
        <Modal title="桌面 Agent 接力队列（免 API）" close={() => setOpen(false)}>
          {tasks.length === 0 ? (
            <div className="space-y-2 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
              <p>当前没有待处理的接力任务。</p>
              <p>当模型服务商选为「桌面 Agent 接力」时，工作台的所有生成请求会自动出现在这里。</p>
            </div>
          ) : (
            <div className="space-y-4 text-[13px]">
              {tasks.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {tasks.map((t, idx) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(t.id);
                        setReplyText('');
                      }}
                      className="rounded-md border px-2.5 py-1 text-[12px]"
                      style={{
                        borderColor: activeTask?.id === t.id ? 'var(--accent)' : 'var(--border)',
                        backgroundColor: activeTask?.id === t.id ? 'var(--bg-canvas)' : 'transparent',
                        color: 'var(--text-primary)',
                      }}
                    >
                      #{idx + 1} {labelForPrompt(t.promptId)}
                    </button>
                  ))}
                </div>
              )}

              {activeTask && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    <span>
                      任务：<strong>{labelForPrompt(activeTask.promptId)}</strong>（<code>{activeTask.role}</code>）
                      {activeTask.expectsJson ? ' · 需输出合法 JSON' : ' · 纯文本正文'}
                      {activeTask.claimedBy ? ` · 领取方：${activeTask.claimedBy}` : ' · 待领取'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyPrompt(activeTask)}
                      className="nw-btn-secondary inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px]"
                    >
                      {copiedId === activeTask.id ? <Check size={13} /> : <Copy size={13} />}
                      {copiedId === activeTask.id ? '已复制提示词' : '一键复制完整提示词'}
                    </button>
                  </div>

                  <details className="rounded-md border p-2.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}>
                    <summary className="cursor-pointer text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      展开查看本次发送给桌面 Agent 的防泄密提示词（约 {(activeTask.instructions.length + activeTask.prompt.length).toLocaleString()} 字）
                    </summary>
                    <pre
                      className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11.5px] leading-relaxed"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {formatPromptBundle(activeTask)}
                    </pre>
                  </details>

                  <label className="block space-y-1.5">
                    <span className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      如果未通过 MCP 自动回传，可直接把桌面 AI 的回复粘贴到这里：
                    </span>
                    <textarea
                      rows={8}
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder={activeTask.expectsJson ? '粘贴模型返回的 JSON 对象…' : '粘贴模型生成的正文内容…'}
                      className="w-full rounded-md border p-3 font-mono text-[12.5px] leading-relaxed outline-none"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </label>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => failMutation.mutate(activeTask.id)}
                      disabled={failMutation.isPending}
                      className="nw-btn-secondary inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-[12.5px]"
                      style={{ color: 'var(--danger)' }}
                    >
                      <X size={13} />取消任务
                    </button>
                    <button
                      type="button"
                      onClick={() => completeMutation.mutate({ id: activeTask.id, text: replyText })}
                      disabled={completeMutation.isPending || !replyText.trim()}
                      className="nw-btn-primary inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-40"
                    >
                      <Send size={13} />回传给工作台
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
