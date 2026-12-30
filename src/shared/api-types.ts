import { z } from 'zod';
import { ModelConfig, ModelRole, ProviderConfig } from './contracts.js';

export const ProviderType = ProviderConfig.shape.type;
export type ProviderType = z.infer<typeof ProviderType>;

export const ProviderUpsertBody = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  label: z.string().min(1).max(64),
  type: ProviderType,
  baseURL: z.string().trim().nullable(),
  /** 留空表示保持原有密钥不变；传入新字符串则覆盖写入 secrets.json (0600) */
  apiKey: z.string().optional(),
  clearKey: z.boolean().optional(),
});
export type ProviderUpsertBody = z.infer<typeof ProviderUpsertBody>;

export const ProviderPreset = z.object({
  id: z.string(),
  label: z.string(),
  type: ProviderType,
  baseURL: z.string().nullable(),
  recommendedModel: z.string(),
  contextWindow: z.number().int(),
  maxOutputTokens: z.number().int(),
  requiresKey: z.boolean(),
  note: z.string(),
});
export type ProviderPreset = z.infer<typeof ProviderPreset>;

export const ModelsSettings = z.object({
  roles: z.record(ModelRole, ModelConfig.nullable()),
  concurrency: z.number().int().min(1).max(16).default(4),
});
export type ModelsSettings = z.infer<typeof ModelsSettings>;

export const ModelsUpdateBody = z.object({
  roles: z.record(ModelRole, ModelConfig.nullable()).optional(),
  concurrency: z.number().int().min(1).max(16).optional(),
  /** 可选：将同一个配置一键应用到六个核心文本角色（不含 embedder） */
  applyToAllCore: ModelConfig.optional(),
});
export type ModelsUpdateBody = z.infer<typeof ModelsUpdateBody>;

export const TestModelBody = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  /** 若用户尚未保存服务商密钥，可在测试时临时传入，后端绝不回显或写入日志 */
  apiKeyOverride: z.string().optional(),
  baseURLOverride: z.string().nullable().optional(),
  typeOverride: ProviderType.optional(),
});
export type TestModelBody = z.infer<typeof TestModelBody>;

export const TestModelResult = z.object({
  ok: z.boolean(),
  textOk: z.boolean(),
  latencyMs: z.number().int(),
  textError: z.string().nullable(),
  nativeStructuredOk: z.boolean(),
  promptStructuredOk: z.boolean(),
  recommendedStructuredMode: z.enum(['native', 'prompt']),
  summary: z.string(),
});
export type TestModelResult = z.infer<typeof TestModelResult>;

export const BackupInfo = z.object({
  name: z.string(),
  sizeBytes: z.number().int(),
  createdAt: z.string(),
  reason: z.string(),
});
export type BackupInfo = z.infer<typeof BackupInfo>;

export const SystemStatus = z.object({
  appName: z.string(),
  version: z.string(),
  runtime: z.enum(['web', 'desktop']),
  dataDir: z.string(),
  dbPath: z.string(),
  dbSizeBytes: z.number().int(),
  backupCount: z.number().int(),
  latestBackupAt: z.string().nullable(),
  coreRolesConfigured: z.boolean(),
  configuredRoleCount: z.number().int(),
  writerModel: z.string().nullable().optional(),
  writerProviderId: z.string().nullable().optional(),
  writerProviderLabel: z.string().nullable().optional(),
  writerProviderType: ProviderType.nullable().optional(),
  activeBridgeAgent: z.string().nullable().optional(),
  interruptedJobCount: z.number().int(),
  runningJobCount: z.number().int(),
});
export type SystemStatus = z.infer<typeof SystemStatus>;

export const BookSummary = z.object({
  id: z.string(),
  title: z.string(),
  genre: z.string(),
  synopsis: z.string(),
  setupStep: z.enum(['concept', 'world', 'style', 'outline', 'done']),
  chapterCount: z.number().int(),
  committedCount: z.number().int(),
  latestSeq: z.number().int().nullable(),
  latestTitle: z.string().nullable(),
  updatedAt: z.string(),
});
export type BookSummary = z.infer<typeof BookSummary>;

export const JobSummary = z.object({
  id: z.string(),
  bookId: z.string(),
  chapterId: z.string().nullable(),
  type: z.string(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']),
  progress: z.record(z.string(), z.unknown()),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type JobSummary = z.infer<typeof JobSummary>;

export const UiTheme = z.enum(['system', 'light', 'sepia', 'dark']);
export type UiTheme = z.infer<typeof UiTheme>;

export const ReaderFont = z.enum(['serif', 'kai', 'sans']);
export type ReaderFont = z.infer<typeof ReaderFont>;

export const ReadingPreferences = z.object({
  theme: UiTheme.default('system'),
  font: ReaderFont.default('serif'),
  fontSize: z.number().int().min(15).max(24).default(18),
  lineHeight: z.number().min(1.5).max(2.4).default(1.9),
  indentFirstLine: z.boolean().default(false),
  maxLineWidthEm: z.number().int().min(28).max(48).default(40),
});
export type ReadingPreferences = z.infer<typeof ReadingPreferences>;
