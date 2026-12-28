import Database from 'better-sqlite3';
import { AppError } from '../errors.js';

export type SqliteDb = Database.Database;

/**
 * 打开 SQLite 数据库并配置必备 PRAGMA（设计文档 15 节）：
 * - foreign_keys = ON
 * - journal_mode = WAL
 * - busy_timeout = 5000
 */
export function openDatabase(dbPath: string): SqliteDb {
  try {
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    return db;
  } catch (err) {
    throw wrapStorageError(err);
  }
}

/**
 * 使用 BEGIN IMMEDIATE 执行写事务，避免并发写锁死锁，并把磁盘异常转化为可读错误。
 */
export function writeTx<T>(db: SqliteDb, fn: () => T): T {
  try {
    const runner = db.transaction(fn);
    return runner.immediate();
  } catch (err) {
    throw wrapStorageError(err);
  }
}

export function isStorageDisconnectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code ?? '');
  const msg = String((err as { message?: unknown }).message ?? '');
  return (
    code.startsWith('SQLITE_IOERR') ||
    code.startsWith('SQLITE_READONLY') ||
    code.startsWith('SQLITE_CANTOPEN') ||
    code === 'SQLITE_FULL' ||
    code === 'EIO' ||
    code === 'EROFS' ||
    code === 'ENOENT' ||
    /disk I\/O error|readonly database|unable to open database file/i.test(msg)
  );
}

export function wrapStorageError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  if (isStorageDisconnectError(err)) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return new AppError(
      'INTERNAL',
      '本地存储磁盘连接异常或空间不足，本次修改未能保存。如果你使用移动硬盘，请检查连接状态，并先将当前重要文字复制保存到别处。',
      { reason: rawMsg },
    );
  }
  return err;
}
