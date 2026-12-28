import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

const url = process.env.WORKBENCH_URL ?? 'http://127.0.0.1:5173';
const apiHealthUrl = process.env.WORKBENCH_API_URL ?? 'http://127.0.0.1:3456/api/system/status';

function waitForUrl(targetUrl, timeoutMs = 20000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(targetUrl, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`等待本地服务超时: ${targetUrl}`));
        } else {
          setTimeout(attempt, 300);
        }
      });
    };
    attempt();
  });
}

async function main() {
  const devProc = spawn(process.execPath, ['scripts/dev.mjs'], {
    stdio: 'inherit',
    env: process.env,
  });

  await Promise.all([waitForUrl(apiHealthUrl), waitForUrl(url)]);

  const electronBin = path.resolve(
    'node_modules/.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  );
  // 剥离宿主环境可能注入的 ELECTRON_RUN_AS_NODE，避免 Electron 退化为纯 Node 进程
  const electronEnv = {
    ...process.env,
    WORKBENCH_DEV_URL: url,
  };
  delete electronEnv.ELECTRON_RUN_AS_NODE;

  const electronProc = spawn(electronBin, ['dist/desktop/main.js'], {
    stdio: 'inherit',
    env: electronEnv,
  });

  const cleanup = () => {
    if (!electronProc.killed) electronProc.kill('SIGTERM');
    if (!devProc.killed) devProc.kill('SIGTERM');
  };

  electronProc.on('exit', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
