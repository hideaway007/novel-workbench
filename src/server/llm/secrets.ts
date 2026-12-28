import fs from 'node:fs';
import path from 'node:path';
import { resolveSecretsPath } from '../db/paths.js';

export interface SecretsStore {
  hasKey(providerId: string): boolean;
  getKey(providerId: string): string | null;
  setKey(providerId: string, apiKey: string): void;
  deleteKey(providerId: string): void;
  redact(input: string): string;
  getFilePath(): string;
}

/**
 * 密钥保险箱：
 * - 密钥独立保存于 `<dataDir>/secrets.json`，强制权限 `0600`（原子替换写入）
 * - 对外只暴露 `hasKey`，`getKey` 仅供模型网关内部发起请求时使用
 * - `redact` 将全部已存密钥（长度 >= 4）替换为 `[REDACTED]`
 */
export function createSecretsStore(dataDir: string): SecretsStore {
  const filePath = resolveSecretsPath(dataDir);

  function readAll(): Record<string, string> {
    if (!fs.existsSync(filePath)) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === 'string' && v.length > 0) {
          out[k] = v;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  function writeAll(data: Record<string, string>): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, filePath);
    fs.chmodSync(filePath, 0o600);
  }

  return {
    hasKey(providerId: string): boolean {
      const map = readAll();
      return typeof map[providerId] === 'string' && map[providerId]!.length > 0;
    },
    getKey(providerId: string): string | null {
      const map = readAll();
      return map[providerId] ?? null;
    },
    setKey(providerId: string, apiKey: string): void {
      const trimmed = apiKey.trim();
      if (!trimmed) return;
      const map = readAll();
      map[providerId] = trimmed;
      writeAll(map);
    },
    deleteKey(providerId: string): void {
      const map = readAll();
      if (!(providerId in map)) return;
      delete map[providerId];
      writeAll(map);
    },
    redact(input: string): string {
      if (!input) return input;
      const map = readAll();
      let result = input;
      // 按长度降序替换，防止短前缀先截断
      const secrets = Object.values(map)
        .filter((v) => v.length >= 4)
        .sort((a, b) => b.length - a.length);
      for (const secret of secrets) {
        if (result.includes(secret)) {
          result = result.split(secret).join('[REDACTED]');
        }
      }
      return result;
    },
    getFilePath(): string {
      return filePath;
    },
  };
}
