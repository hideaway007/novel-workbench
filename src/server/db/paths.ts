import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * 解析项目根目录（兼容源码 `src/server/db` 与编译产物 `dist/server/server/db` 及 Electron ASAR unpacked）。
 */
export function resolveProjectRoot(): string {
  const envRoot = process.env.WORKBENCH_PROJECT_ROOT;
  if (envRoot && fs.existsSync(envRoot)) {
    return path.resolve(envRoot);
  }
  let dir = THIS_DIR;
  for (let i = 0; i < 6; i++) {
    const hasPkg = fs.existsSync(path.join(dir, 'package.json'));
    const hasPrompts = fs.existsSync(path.join(dir, 'prompts'));
    const hasUnpackedPrompts = fs.existsSync(path.join(dir.replace('app.asar', 'app.asar.unpacked'), 'prompts'));
    const hasWebDist = fs.existsSync(path.join(dir, 'dist', 'web', 'index.html'));
    if (hasPkg && (hasPrompts || hasUnpackedPrompts || hasWebDist)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export function resolvePromptsDir(): string {
  const root = resolveProjectRoot();
  const unpacked = root.replace('app.asar', 'app.asar.unpacked');
  if (unpacked !== root && fs.existsSync(path.join(unpacked, 'prompts'))) {
    return path.join(unpacked, 'prompts');
  }
  return path.join(root, 'prompts');
}

export function resolveFixturesDir(): string {
  const root = resolveProjectRoot();
  const unpacked = root.replace('app.asar', 'app.asar.unpacked');
  if (unpacked !== root && fs.existsSync(path.join(unpacked, 'fixtures'))) {
    return path.join(unpacked, 'fixtures');
  }
  return path.join(root, 'fixtures');
}

export function resolveMigrationsDir(): string {
  const direct = path.join(THIS_DIR, 'migrations');
  if (fs.existsSync(direct)) {
    return direct;
  }
  return path.join(resolveProjectRoot(), 'src', 'server', 'db', 'migrations');
}

export function resolveQueriesSqlPath(): string {
  const direct = path.resolve(THIS_DIR, '..', 'memory', 'queries.sql');
  if (fs.existsSync(direct)) {
    return direct;
  }
  return path.join(resolveProjectRoot(), 'src', 'server', 'memory', 'queries.sql');
}

export function resolveWebDistDir(): string | null {
  const root = resolveProjectRoot();
  const candidate = path.join(root, 'dist', 'web');
  return fs.existsSync(path.join(candidate, 'index.html')) ? candidate : null;
}

export function resolveDataDir(override?: string): string {
  const dir = override
    ? path.resolve(override)
    : process.env.WORKBENCH_DATA_DIR
      ? path.resolve(process.env.WORKBENCH_DATA_DIR)
      : path.resolve(process.cwd(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  return dir;
}

export function resolveDbPath(dataDir: string): string {
  return path.join(dataDir, 'workbench.sqlite');
}

export function resolveSecretsPath(dataDir: string): string {
  return path.join(dataDir, 'secrets.json');
}

export function resolveBackupsDir(dataDir: string): string {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
