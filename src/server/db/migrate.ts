import fs from 'node:fs';
import path from 'node:path';
import { systemClock, type Clock } from '../../shared/ids.js';
import { createBackup } from './backup.js';
import { writeTx, type SqliteDb } from './connection.js';
import { resolveMigrationsDir } from './paths.js';

export interface MigrationResult {
  applied: number[];
  currentVersion: number;
  preMigrationBackup: string | null;
}

/**
 * 执行 `src/server/db/migrations/NNNN_name.sql`：
 * - 用 `PRAGMA user_version` 记录版本
 * - 若有待执行迁移且已有表数据，先用 `VACUUM INTO` 自动备份
 * - 每个迁移在单独 `BEGIN IMMEDIATE` 事务中执行
 * - 严格忽略以 `.` 开头的隐藏文件（包括 macOS 在移动硬盘生成的 `._*`）
 */
export function runMigrations(
  db: SqliteDb,
  dataDir: string,
  options: { migrationsDir?: string; clock?: Clock } = {},
): MigrationResult {
  const migrationsDir = options.migrationsDir ?? resolveMigrationsDir();
  const clock = options.clock ?? systemClock;
  const currentVersion = Number(db.pragma('user_version', { simple: true }) ?? 0);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((name) => !name.startsWith('.') && /^\d{4}_.+\.sql$/.test(name))
    .sort();

  const pending = files
    .map((file) => ({
      file,
      version: Number(file.slice(0, 4)),
    }))
    .filter((m) => m.version > currentVersion);

  if (pending.length === 0) {
    return { applied: [], currentVersion, preMigrationBackup: null };
  }

  let preMigrationBackup: string | null = null;
  const existingTables = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .get() as { cnt: number };
  if (existingTables.cnt > 0) {
    const backup = createBackup(db, dataDir, `pre-migrate-v${currentVersion}`, clock);
    preMigrationBackup = backup.name;
  }

  const applied: number[] = [];
  for (const mig of pending) {
    const sql = fs.readFileSync(path.join(migrationsDir, mig.file), 'utf8');
    writeTx(db, () => {
      db.exec(sql);
      db.pragma(`user_version = ${mig.version}`);
    });
    applied.push(mig.version);
  }

  return {
    applied,
    currentVersion: pending[pending.length - 1]!.version,
    preMigrationBackup,
  };
}
