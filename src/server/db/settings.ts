import { z } from 'zod';
import {
  ModelsSettings,
  ReadingPreferences,
  type ModelsUpdateBody,
  type ProviderUpsertBody,
} from '../../shared/api-types.js';
import { ModelConfig, ModelRole, ProviderConfig } from '../../shared/contracts.js';
import { AppError } from '../errors.js';
import type { SecretsStore } from '../llm/secrets.js';
import { writeTx, type SqliteDb } from './connection.js';

const KEY_PROVIDERS = 'providers';
const KEY_MODELS = 'models';
const KEY_UI_PREFS = 'ui_prefs';

const StoredProviderSchema = z.object({
  id: z.string(),
  label: z.string(),
  type: ProviderConfig.shape.type,
  baseURL: z.string().nullable(),
});
export type StoredProvider = z.infer<typeof StoredProviderSchema>;

// 已存密钥只交给原服务地址。修改接收方时须提供该接收方的密钥。
export function sameReceiver(a: StoredProvider, b: StoredProvider): boolean {
  const root = (p: StoredProvider) => (p.baseURL ?? '').trim().replace(/\/+$/, '');
  return a.type === b.type && root(a) === root(b);
}

export function needsCredential(provider: StoredProvider): boolean {
  if (provider.type === 'local-cli' || provider.type === 'agent-bridge') return false;
  if (provider.type !== 'openai-compatible') return true;
  if (!provider.baseURL) return false;
  try {
    return !['localhost', '127.0.0.1', '[::1]'].includes(new URL(provider.baseURL).hostname);
  } catch {
    return true;
  }
}

const CORE_ROLES: Array<z.infer<typeof ModelRole>> = [
  'planner',
  'writer',
  'extractor',
  'checker',
  'reader',
  'wiki',
];

function emptyRolesRecord(): Record<z.infer<typeof ModelRole>, z.infer<typeof ModelConfig> | null> {
  return {
    planner: null,
    writer: null,
    extractor: null,
    checker: null,
    reader: null,
    wiki: null,
    embedder: null,
  };
}

function readSetting<T>(db: SqliteDb, key: string): T | null {
  const row = db.prepare(`SELECT value_json FROM app_settings WHERE key = ?`).get(key) as
    | { value_json: string }
    | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

function writeSetting(db: SqliteDb, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO app_settings (key, value_json) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
  ).run(key, JSON.stringify(value));
}

export function listStoredProviders(db: SqliteDb): StoredProvider[] {
  const raw = readSetting<unknown>(db, KEY_PROVIDERS);
  const parsed = z.array(StoredProviderSchema).safeParse(raw);
  return parsed.success ? parsed.data : [];
}

/**
 * 面向接口的供应商列表：只返回 `hasKey`，绝不包含任何密钥内容。
 */
export function listProvidersPublic(
  db: SqliteDb,
  secrets: SecretsStore,
): Array<z.infer<typeof ProviderConfig>> {
  return listStoredProviders(db).map((p) => ({
    id: p.id,
    label: p.label,
    type: p.type,
    baseURL: p.baseURL,
    hasKey: secrets.hasKey(p.id),
  }));
}

export function upsertProvider(
  db: SqliteDb,
  secrets: SecretsStore,
  body: ProviderUpsertBody,
): z.infer<typeof ProviderConfig> {
  const providers = listStoredProviders(db);
  const record: StoredProvider = {
    id: body.id,
    label: body.label,
    type: body.type,
    baseURL: body.baseURL && body.baseURL.length > 0 ? body.baseURL : null,
  };

  const idx = providers.findIndex((p) => p.id === body.id);
  if (idx >= 0 && !sameReceiver(providers[idx]!, record) && secrets.hasKey(body.id)
      && !body.clearKey && !body.apiKey?.trim()) {
    throw new AppError('VALIDATION', '接收地址或接口类型已改变，请重新填写对应密钥或先清除旧密钥。旧密钥不会发送给新地址。');
  }
  if (idx >= 0) {
    providers[idx] = record;
  } else {
    providers.push(record);
  }

  // 密钥单独存入 secrets.json (0600)。保险箱不可写时不提交新接收方。
  writeTx(db, () => {
    writeSetting(db, KEY_PROVIDERS, providers);
    if (body.clearKey) {
      secrets.deleteKey(body.id);
    } else if (body.apiKey?.trim()) {
      secrets.setKey(body.id, body.apiKey.trim());
    }
  });

  return {
    ...record,
    hasKey: secrets.hasKey(body.id),
  };
}

export function deleteProvider(db: SqliteDb, secrets: SecretsStore, id: string): void {
  const providers = listStoredProviders(db);
  const next = providers.filter((p) => p.id !== id);
  if (next.length === providers.length) {
    throw new AppError('NOT_FOUND', `未找到服务商 ${id}。`);
  }

  const models = getModelsSettings(db);
  let changedModels = false;
  for (const role of ModelRole.options) {
    if (models.roles[role]?.providerId === id) {
      models.roles[role] = null;
      changedModels = true;
    }
  }

  writeTx(db, () => {
    writeSetting(db, KEY_PROVIDERS, next);
    if (changedModels) {
      writeSetting(db, KEY_MODELS, models);
    }
  });
  secrets.deleteKey(id);
}

export function getModelsSettings(db: SqliteDb): ModelsSettings {
  const raw = readSetting<unknown>(db, KEY_MODELS);
  const base = emptyRolesRecord();
  if (!raw || typeof raw !== 'object') {
    return { roles: base, concurrency: 4 };
  }
  const parsed = ModelsSettings.safeParse(raw);
  if (parsed.success) {
    return {
      roles: { ...base, ...parsed.data.roles },
      concurrency: parsed.data.concurrency,
    };
  }
  return { roles: base, concurrency: 4 };
}

/** 运行中的旧桌面端可能打开着未提交作品。预置的连接只在新版启动时接管空白分工。 */
export function activateStagedConnection(db: SqliteDb, secrets: SecretsStore): void {
  const key = 'verified_connection_on_start';
  const value = readSetting<unknown>(db, key);
  if (!value) return;
  const staged = z.object({provider:StoredProviderSchema,config:ModelConfig}).safeParse(value);
  writeTx(db, () => {
    if (staged.success) {
      const {provider,config}=staged.data;
      const p=listStoredProviders(db).find(item=>item.id===config.providerId);
      const current=getModelsSettings(db);
      if (p && p.id===provider.id && sameReceiver(p,provider) && secrets.hasKey(p.id)
          && CORE_ROLES.every(role=>current.roles[role]===null)) {
        for(const role of CORE_ROLES) current.roles[role]=config;
        writeSetting(db, KEY_MODELS, current);
      }
    }
    db.prepare('DELETE FROM app_settings WHERE key=?').run(key);
  });
}

export function updateModelsSettings(db: SqliteDb, body: ModelsUpdateBody): ModelsSettings {
  const current = getModelsSettings(db);
  const nextRoles = { ...current.roles };

  if (body.roles) {
    for (const role of ModelRole.options) {
      if (role in body.roles) {
        nextRoles[role] = body.roles[role] ?? null;
      }
    }
  }

  if (body.applyToAllCore) {
    for (const role of CORE_ROLES) {
      nextRoles[role] = body.applyToAllCore;
    }
  }

  const providers = new Set(listStoredProviders(db).map((p) => p.id));
  for (const role of ModelRole.options) {
    const cfg = nextRoles[role];
    if (cfg && !providers.has(cfg.providerId)) {
      throw new AppError('VALIDATION', `角色 ${role} 引用的服务商「${cfg.providerId}」尚未配置。`);
    }
  }

  const next: ModelsSettings = {
    roles: nextRoles,
    concurrency: body.concurrency ?? current.concurrency,
  };

  writeTx(db, () => {
    writeSetting(db, KEY_MODELS, next);
  });

  return next;
}

export function getCoreRolesStatus(db: SqliteDb, secrets?: SecretsStore): {
  coreRolesConfigured: boolean;
  configuredRoleCount: number;
} {
  const settings = getModelsSettings(db);
  const providers = listStoredProviders(db);
  const configured = CORE_ROLES.filter((role) => {
    const config = settings.roles[role];
    const p = providers.find(item => item.id === config?.providerId);
    return Boolean(config?.model.trim() && p && (!secrets || !needsCredential(p) || secrets.hasKey(p.id)));
  }).length;
  return {
    coreRolesConfigured: configured === CORE_ROLES.length,
    configuredRoleCount: configured,
  };
}

export function getUiPrefs(db: SqliteDb): ReadingPreferences {
  const raw = readSetting<unknown>(db, KEY_UI_PREFS);
  const parsed = ReadingPreferences.safeParse(raw ?? {});
  return parsed.success ? parsed.data : ReadingPreferences.parse({});
}

export function updateUiPrefs(db: SqliteDb, patch: Partial<ReadingPreferences>): ReadingPreferences {
  const current = getUiPrefs(db);
  const next = ReadingPreferences.parse({ ...current, ...patch });
  writeTx(db, () => {
    writeSetting(db, KEY_UI_PREFS, next);
  });
  return next;
}
