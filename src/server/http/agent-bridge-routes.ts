import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hono } from 'hono';
import { z } from 'zod';
import { AppError } from '../errors.js';
import type { AgentBridge, AgentBridgeTaskStatus } from '../llm/agent-bridge.js';
import { detectInstalledLocalClis } from '../llm/local-cli-model.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const VALID_STATUSES = new Set<AgentBridgeTaskStatus>([
  'pending',
  'claimed',
  'completed',
  'failed',
  'cancelled',
]);

function resolveMcpEntryPath(): string {
  // 编译后位于 dist/server/server/http/agent-bridge-routes.js -> ../mcp.js
  // 打包进 Electron app.asar 后，外部 node 需指向 app.asar.unpacked 里的独立文件。
  const raw = path.resolve(THIS_DIR, '..', 'mcp.js');
  const unpacked = raw.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  if (unpacked !== raw && fs.existsSync(unpacked)) {
    return unpacked;
  }
  return raw;
}

export function registerAgentBridgeRoutes(app: Hono, bridge: AgentBridge): void {
  app.get('/api/agent-bridge/status', (c) => {
    const mcpEntry = resolveMcpEntryPath();
    const localClis = detectInstalledLocalClis();
    const host = c.req.header('host') || '127.0.0.1:34567';
    const baseUrl = `http://${host}`;
    return c.json({
      ready: true,
      pendingCount: bridge.pendingCount(),
      localClis,
      mcpEntry,
      mcpConfigSnippet: {
        mcpServers: {
          'narrative-workbench': {
            command: 'node',
            args: [mcpEntry],
            env: {
              WORKBENCH_URL: baseUrl,
            },
          },
        },
      },
    });
  });

  app.get('/api/agent-bridge/tasks', (c) => {
    const raw = c.req.query('status');
    const statuses = raw
      ? raw
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is AgentBridgeTaskStatus => VALID_STATUSES.has(s as AgentBridgeTaskStatus))
      : undefined;
    return c.json({ tasks: bridge.listTasks(statuses) });
  });

  app.get('/api/agent-bridge/tasks/:id', (c) => {
    const task = bridge.getTask(c.req.param('id'));
    if (!task) throw new AppError('NOT_FOUND', '找不到该接力任务。');
    return c.json({ task });
  });

  app.post('/api/agent-bridge/tasks/:id/claim', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const body = z.object({ agentName: z.string().max(100).optional() }).parse(raw);
    const task = bridge.claim(c.req.param('id'), body.agentName);
    return c.json({ task });
  });

  app.post('/api/agent-bridge/tasks/:id/delta', async (c) => {
    const body = z.object({ delta: z.string() }).parse(await c.req.json());
    bridge.pushDelta(c.req.param('id'), body.delta);
    return c.json({ ok: true });
  });

  app.post('/api/agent-bridge/tasks/:id/complete', async (c) => {
    const body = z
      .object({
        text: z.string(),
        agentName: z.string().max(100).optional(),
      })
      .parse(await c.req.json());
    const task = bridge.complete(c.req.param('id'), body.text, body.agentName);
    return c.json({ task });
  });

  app.post('/api/agent-bridge/tasks/:id/fail', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const body = z.object({ message: z.string().max(500).optional() }).parse(raw);
    const task = bridge.fail(c.req.param('id'), body.message ?? '任务已取消。');
    return c.json({ task });
  });
}
