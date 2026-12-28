import fs from 'node:fs';
import path from 'node:path';
import type { BackupInfo } from '../../shared/api-types.js';
import { systemClock, type Clock } from '../../shared/ids.js';
import type { SqliteDb } from './connection.js';
import { wrapStorageError } from './connection.js';
import { resolveBackupsDir } from './paths.js';

const MAX_BACKUPS = 14;
const BACKUP_FILE_RE = /^workbench-(\d{8}T\d{6}Z)-([a-z0-9_-]+)\.sqlite$/;

function formatCompactUtc(iso: string): string {
  return iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function parseBackupTimestamp(compact: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(compact);
  if (!m) return new Date().toISOString();
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
}

function sanitizeReason(reason: string): string {
  const cleaned = reason.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '');
  return cleaned || 'manual';
}

function sqlStringLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

/**
 * 列出最近的数据库快照备份（自动忽略 macOS 在移动硬盘生成的 `._*` 文件）。
 */
export function listBackups(dataDir: string): BackupInfo[] {
  const backupsDir = resolveBackupsDir(dataDir);
  const files = fs
    .readdirSync(backupsDir)
    .filter((name) => !name.startsWith('.') && name.endsWith('.sqlite'));

  const items: BackupInfo[] = [];
  for (const name of files) {
    const fullPath = path.join(backupsDir, name);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      const m = BACKUP_FILE_RE.exec(name);
      items.push({
        name,
        sizeBytes: stat.size,
        createdAt: m ? parseBackupTimestamp(m[1]!) : stat.mtime.toISOString(),
        reason: m ? m[2]! : 'backup',
      });
    } catch {
      // 忽略读取瞬间被删除的文件
    }
  }

  return items.sort((a, b) => b.name.localeCompare(a.name));
}

/**
 * 使用 `VACUUM INTO` 创建一致性备份，并仅保留最近 14 份。
 */
export function createBackup(
  db: SqliteDb,
  dataDir: string,
  reason = 'manual',
  clock: Clock = systemClock,
  maxKeep = MAX_BACKUPS,
): BackupInfo {
  const backupsDir = resolveBackupsDir(dataDir);
  const iso = clock.nowIso();
  const stamp = formatCompactUtc(iso);
  const safeReason = sanitizeReason(reason);

  let fileName = `workbench-${stamp}-${safeReason}.sqlite`;
  let targetPath = path.join(backupsDir, fileName);
  let suffix = 1;
  while (fs.existsSync(targetPath)) {
    fileName = `workbench-${stamp}-${safeReason}-${suffix}.sqlite`;
    targetPath = path.join(backupsDir, fileName);
    suffix += 1;
  }

  try {
    db.exec(`VACUUM INTO ${sqlStringLiteral(targetPath)};`);
    const stat = fs.statSync(targetPath);

    const all = listBackups(dataDir);
    if (all.length > maxKeep) {
      for (const stale of all.slice(maxKeep)) {
        try {
          fs.unlinkSync(path.join(backupsDir, stale.name));
        } catch {
          // 清理失败不影响当前备份
        }
      }
    }

    return {
      name: fileName,
      sizeBytes: stat.size,
      createdAt: iso,
      reason: safeReason,
    };
  } catch (err) {
    throw wrapStorageError(err);
  }
}

/**
 * 每天首次启动时自动创建一份快照（若今天尚无任何 `daily` 备份且数据库非空）。
 */
export function ensureDailyBackup(
  db: SqliteDb,
  dataDir: string,
  clock: Clock = systemClock,
): BackupInfo | null {
  const tableCount = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .get() as { cnt: number };
  if (tableCount.cnt === 0) return null;

  const today = clock.nowIso().slice(0, 10);
  const existing = listBackups(dataDir);
  const hasToday = existing.some((item) => item.createdAt.slice(0, 10) === today && item.reason.startsWith('daily'));
  if (hasToday) return null;

  return createBackup(db, dataDir, 'daily', clock);
}
