import { z } from 'zod';
import {
  BookSettings,
  CharacterProfile,
  LlmBookOutline,
  LlmChapterBeats,
  LlmConcepts,
  LlmUnitPlans,
  LlmWorldSetup,
} from '../../shared/contracts.js';
import { defaultUlid, systemClock, type Clock, type IdGenerator } from '../../shared/ids.js';
import { chapterPlanLocks, planTextConflict } from '../../shared/chapter-plan.js';
import { AppError } from '../errors.js';
import {
  allocateShortCode,
  recomputeFirstSeq,
  runRecomputeRevealed,
} from './memory-repo.js';
import { writeTx, type SqliteDb } from './connection.js';

export type ConceptInput = z.infer<typeof LlmConcepts>['concepts'][number];
export type WorldSetupInput = z.infer<typeof LlmWorldSetup>;
export type BookOutlineInput = z.infer<typeof LlmBookOutline>;
export type UnitPlansInput = z.infer<typeof LlmUnitPlans>;
export type ChapterBeatsInput = z.infer<typeof LlmChapterBeats>;

export interface CreateBookInput {
  title: string;
  keepTitle?: boolean;
  genre?: string;
  audience?: string;
  synopsis?: string;
  targetChars?: number;
}

export interface UpdateBookInput {
  title?: string;
  genre?: string;
  audience?: string;
  synopsis?: string;
  premise?: string;
  protagonistGoal?: string;
  endingDirection?: string;
  styleGuide?: string;
  settings?: Partial<z.infer<typeof BookSettings>>;
}

export interface ValidationOutcome<T> {
  ok: boolean;
  value?: T;
  errors?: string[];
}

function recordEditHistory(
  db: SqliteDb,
  bookId: string,
  tableName: string,
  rowId: string,
  before: unknown,
  after: unknown,
  clock: Clock,
  ids: IdGenerator,
): void {
  db.prepare(
    `INSERT INTO edit_history (id, book_id, table_name, row_id, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    ids.next(),
    bookId,
    tableName,
    rowId,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
    clock.nowIso(),
  );
}

export function getBookRow(db: SqliteDb, bookId: string): Record<string, unknown> {
  const row = db.prepare(`SELECT * FROM books WHERE id = ?`).get(bookId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    throw new AppError('NOT_FOUND', '找不到这本书。');
  }
  return row;
}

export function parseBookSettings(raw: string | null | undefined): z.infer<typeof BookSettings> {
  if (!raw) return BookSettings.parse({});
  try {
    return BookSettings.parse(JSON.parse(raw));
  } catch {
    return BookSettings.parse({});
  }
}

export function hasBookStartedWriting(db: SqliteDb, bookId: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS hit FROM chapters WHERE book_id = ? AND status <> 'planned' LIMIT 1`)
    .get(bookId) as { hit: number } | undefined;
  return Boolean(row);
}

function assertWizardUnlocked(db: SqliteDb, bookId: string): void {
  if (hasBookStartedWriting(db, bookId)) {
    throw new AppError(
      'INVALID_STATE',
      '本书已开始写作，不能重跑开书向导；请直接在大纲或故事记忆中逐项修改。',
    );
  }
}

export function createBook(
  db: SqliteDb,
  input: CreateBookInput,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): { id: string; title: string } {
  const title = input.title.trim();
  if (!title) {
    throw new AppError('VALIDATION', '请填写书名。');
  }
  const id = ids.next();
  const now = clock.nowIso();
  const settings = BookSettings.parse(
    input.targetChars ? { targetChars: input.targetChars } : {},
  );
  writeTx(db, () => {
    db.prepare(
      `INSERT INTO books (
        id, title, genre, audience, synopsis, settings_json, concept_json, setup_step, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'concept', ?, ?)`,
    ).run(
      id,
      title,
      (input.genre ?? '').trim(),
      (input.audience ?? '').trim(),
      (input.synopsis ?? '').trim(),
      JSON.stringify(settings),
      input.keepTitle ? JSON.stringify({ authorTitle: title }) : '{}',
      now,
      now,
    );
  });
  return { id, title };
}

export function updateBook(
  db: SqliteDb,
  bookId: string,
  patch: UpdateBookInput,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): Record<string, unknown> {
  return writeTx(db, () => {
    const before = getBookRow(db, bookId);
    const currentSettings = parseBookSettings(before.settings_json as string);
    const nextSettings = patch.settings
      ? BookSettings.parse({ ...currentSettings, ...patch.settings })
      : currentSettings;
    const now = clock.nowIso();
    db.prepare(
      `UPDATE books
       SET title = ?, genre = ?, audience = ?, synopsis = ?, premise = ?,
           protagonist_goal = ?, ending_direction = ?, style_guide = ?,
           settings_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.title !== undefined ? patch.title.trim() : (before.title as string),
      patch.genre !== undefined ? patch.genre.trim() : (before.genre as string),
      patch.audience !== undefined ? patch.audience.trim() : (before.audience as string),
      patch.synopsis !== undefined ? patch.synopsis.trim() : (before.synopsis as string),
      patch.premise !== undefined ? patch.premise.trim() : (before.premise as string),
      patch.protagonistGoal !== undefined
        ? patch.protagonistGoal.trim()
        : (before.protagonist_goal as string),
      patch.endingDirection !== undefined
        ? patch.endingDirection.trim()
        : (before.ending_direction as string),
      patch.styleGuide !== undefined ? patch.styleGuide : (before.style_guide as string),
      JSON.stringify(nextSettings),
      now,
      bookId,
    );
    const after = getBookRow(db, bookId);
    recordEditHistory(db, bookId, 'books', bookId, before, after, clock, ids);
    return after;
  });
}

/**
 * 开书第 2 步业务校验（供 AI 输出修复与手动接受共用）：
 * - 引用实体 key 必须存在
 * - 每个 secretAliases 必须有对应 secret.revealsAlias 指向它
 */
export function validateWorldSetup(setup: WorldSetupInput): ValidationOutcome<WorldSetupInput> {
  const errors: string[] = [];
  if (!setup.entities.length) errors.push('请至少提供一个用于开篇的人物。');
  const levels = setup.powerSystem.levels.map((lv) => lv.name.trim());
  if (new Set(levels).size !== levels.length) errors.push('同一体系里的等级名称不能重复。');
  const entityKeys = new Set<string>();
  for (const e of setup.entities) {
    if (entityKeys.has(e.key)) {
      errors.push(`人物/设定标识「${e.key}」重复，请确保每项唯一。`);
    }
    entityKeys.add(e.key);
  }

  for (const st of setup.initialStates) {
    if (!entityKeys.has(st.entityKey)) {
      errors.push(`初始状态引用了不存在的标识「${st.entityKey}」。`);
    }
    if (st.objectKey && !entityKeys.has(st.objectKey)) {
      errors.push(`初始状态目标引用了不存在的标识「${st.objectKey}」。`);
    }
  }

  for (const rel of setup.relations) {
    if (!entityKeys.has(rel.fromKey)) {
      errors.push(`人物关系起点引用了不存在的标识「${rel.fromKey}」。`);
    }
    if (!entityKeys.has(rel.toKey)) {
      errors.push(`人物关系终点引用了不存在的标识「${rel.toKey}」。`);
    }
  }

  const coveredAliases = new Set<string>();
  for (const s of setup.secrets) {
    for (const k of s.topicKeys) {
      if (!entityKeys.has(k)) {
        errors.push(`秘密「${s.text.slice(0, 12)}」的关联对象「${k}」不存在。`);
      }
    }
    for (const k of s.knownByKeys) {
      if (!entityKeys.has(k)) {
        errors.push(`秘密「${s.text.slice(0, 12)}」的知情人「${k}」不存在。`);
      }
    }
    if (s.revealsAlias) {
      if (!entityKeys.has(s.revealsAlias.entityKey)) {
        errors.push(`秘密揭晓的隐藏称呼引用了不存在的标识「${s.revealsAlias.entityKey}」。`);
      } else {
        coveredAliases.add(`${s.revealsAlias.entityKey}::${s.revealsAlias.alias}`);
      }
    }
  }

  for (const e of setup.entities) {
    for (const alias of e.secretAliases) {
      if (!alias.trim()) continue;
      if (!coveredAliases.has(`${e.key}::${alias}`)) {
        errors.push(
          `「${e.name}」的隐藏称呼「${alias}」缺少对应的秘密条目（revealsAlias: { entityKey: "${e.key}", alias: "${alias}" }）。`,
        );
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: setup };
}

export function acceptSetupConcepts(
  db: SqliteDb,
  bookId: string,
  input: {
    concept: ConceptInput;
    avoid?: string;
    scale?: string;
    genre?: string;
    audience?: string;
  },
  clock: Clock = systemClock,
): void {
  writeTx(db, () => {
    const book = getBookRow(db, bookId);
    assertWizardUnlocked(db, bookId);
    // 原始灵感仅存于作者资料，之后重选方向也不会拿上一次生成的简介替代它。
    const prior = JSON.parse(String(book.concept_json || '{}')) as Record<string, unknown>;
    const authorTitle = typeof prior.authorTitle === 'string' ? prior.authorTitle : '';
    const title = authorTitle || input.concept.title.trim() || (book.title as string);
    const conceptBlob = {
      ...input.concept,
      title,
      authorTitle,
      originalIdea: prior.originalIdea ?? book.synopsis,
      avoid: input.avoid ?? '',
      scale: input.scale ?? '',
      reconfirmAfter: ['world', 'style', 'outline'],
    };
    db.prepare(
      `UPDATE books
       SET title = ?, genre = ?, audience = ?, synopsis = ?,
           protagonist_goal = ?, concept_json = ?, setup_step = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      title,
      input.genre !== undefined ? input.genre.trim() : (book.genre as string),
      input.audience !== undefined ? input.audience.trim() : (book.audience as string),
      input.concept.logline.trim(),
      input.concept.desire.trim(),
      JSON.stringify(conceptBlob),
      'world',
      clock.nowIso(),
      bookId,
    );
  });
}

function clearSetupWorldData(db: SqliteDb, bookId: string): void {
  db.prepare(`DELETE FROM ledger_events WHERE book_id = ? AND seq = 0 AND origin = 'setup'`).run(bookId);
  db.prepare(`DELETE FROM entity_aliases WHERE book_id = ? AND entity_id IN (SELECT id FROM entities WHERE book_id = ? AND created_seq = 0)`).run(bookId, bookId);
  db.prepare(`DELETE FROM power_levels WHERE book_id = ?`).run(bookId);
  db.prepare(`DELETE FROM world_rules WHERE book_id = ? AND created_seq = 0`).run(bookId);
  db.prepare(`DELETE FROM propositions WHERE book_id = ? AND created_seq = 0`).run(bookId);
  db.prepare(`DELETE FROM style_samples WHERE book_id = ? AND entity_id IN (SELECT id FROM entities WHERE book_id = ? AND created_seq = 0)`).run(bookId, bookId);
  db.prepare(`DELETE FROM entities WHERE book_id = ? AND created_seq = 0`).run(bookId);
}

/**
 * 接受开书第 2 步世界与人物设定：
 * - 自动为手工提交时遗漏 revealsAlias 的隐藏称呼补建秘密命题，确保 CHECK (is_secret = 0 OR proposition_id IS NOT NULL) 永不失败
 * - authorOnly 写入 ledger_events.author_only
 * - secrets[].knownByKeys 写入 seq=0, author_only=1, kind='knowledge' 记录
 */
export function acceptSetupWorld(
  db: SqliteDb,
  bookId: string,
  rawSetup: WorldSetupInput,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): { entityCount: number; ruleCount: number; secretCount: number; eventCount: number } {
  const setup = LlmWorldSetup.parse(rawSetup);
  return writeTx(db, () => {
    getBookRow(db, bookId);
    assertWizardUnlocked(db, bookId);

    // 校验引用有效性；若仅有隐藏称呼缺秘密，自动补建一条秘密命题以便纯手工表单顺畅落库
    const entityKeySet = new Set(setup.entities.map((e) => e.key));
    for (const st of setup.initialStates) {
      if (!entityKeySet.has(st.entityKey)) {
        throw new AppError('VALIDATION', `初始状态引用了不存在的人物或物品（${st.entityKey}）。`);
      }
      if (st.objectKey && !entityKeySet.has(st.objectKey)) {
        throw new AppError('VALIDATION', `初始状态指向的对象不存在（${st.objectKey}）。`);
      }
    }
    for (const rel of setup.relations) {
      if (!entityKeySet.has(rel.fromKey) || !entityKeySet.has(rel.toKey)) {
        throw new AppError('VALIDATION', '人物关系中引用了不存在的人物。');
      }
    }

    const secrets = [...setup.secrets];
    const coveredSecretAliases = new Set(
      secrets
        .filter((s) => s.revealsAlias)
        .map((s) => `${s.revealsAlias!.entityKey}::${s.revealsAlias!.alias}`),
    );
    for (const e of setup.entities) {
      for (const alias of e.secretAliases) {
        const trimmed = alias.trim();
        if (!trimmed) continue;
        const k = `${e.key}::${trimmed}`;
        if (!coveredSecretAliases.has(k)) {
          secrets.push({
            text: `${e.name}就是“${trimmed}”`,
            truth: 'true',
            topicKeys: [e.key],
            knownByKeys: [e.key],
            revealsAlias: { entityKey: e.key, alias: trimmed },
          });
          coveredSecretAliases.add(k);
        }
      }
    }

    clearSetupWorldData(db, bookId);
    const now = clock.nowIso();

    db.prepare(
      `UPDATE books SET premise = ?, ending_direction = ?, setup_step = 'style', updated_at = ? WHERE id = ?`,
    ).run(setup.premise.trim(), setup.endingDirection.trim(), now, bookId);

    // 境界/等级表
    const systemName = setup.powerSystem.name.trim() || 'default';
    setup.powerSystem.levels.forEach((lv, idx) => {
      db.prepare(
        `INSERT INTO power_levels (id, book_id, system, rank, name, meaning, aliases_json)
         VALUES (?, ?, ?, ?, ?, ?, '[]')`,
      ).run(ids.next(), bookId, systemName, idx + 1, lv.name.trim(), lv.meaning.trim());
    });

    // 世界规则
    let ordinal = 1;
    let eventCount = 0;
    for (const rule of setup.rules) {
      const ruleId = ids.next();
      const ruleCode = allocateShortCode(db, bookId, 'R');
      db.prepare(
        `INSERT INTO world_rules (id, book_id, code, category, text, boundary, cost, author_only, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
      ).run(
        ruleId,
        bookId,
        ruleCode,
        rule.category.trim() || 'other',
        rule.text.trim(),
        rule.boundary.trim(),
        rule.cost.trim(),
        rule.authorOnly ? 1 : 0,
      );
      db.prepare(
        `INSERT INTO ledger_events (
          id, book_id, chapter_id, revision_id, seq, ordinal, kind,
          rule_id, rule_action, op, value_text, truth_status, time_mode,
          author_only, reader_knows_truth, summary, risk, status, origin, created_at, decided_at
        ) VALUES (?, ?, NULL, NULL, 0, ?, 'rule', ?, 'add', 'set', ?, 'fact', 'present', ?, 1, ?, 'low', 'confirmed', 'setup', ?, ?)`,
      ).run(
        ids.next(),
        bookId,
        ordinal++,
        ruleId,
        rule.text.trim(),
        rule.authorOnly ? 1 : 0,
        `规则：${rule.text.trim()}`,
        now,
        now,
      );
      eventCount += 1;
    }

    // 实体名录
    const entityIdByKey = new Map<string, string>();
    const entityNameByKey = new Map<string, string>();
    for (const e of setup.entities) {
      const entId = ids.next();
      const entCode = allocateShortCode(db, bookId, 'E');
      const profileJson = e.profile ? JSON.stringify(CharacterProfile.parse(e.profile)) : '{}';
      db.prepare(
        `INSERT INTO entities (
          id, book_id, code, type, name, tier, description, profile_json, secret_notes,
          first_seq, created_seq, is_provisional, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, ?, ?)`,
      ).run(
        entId,
        bookId,
        entCode,
        e.type,
        e.name.trim(),
        e.tier,
        e.description.trim(),
        profileJson,
        e.secretNotes.trim(),
        now,
        now,
      );
      entityIdByKey.set(e.key, entId);
      entityNameByKey.set(e.key, e.name.trim());

      for (const alias of e.aliases) {
        const trimmed = alias.trim();
        if (!trimmed || trimmed === e.name.trim()) continue;
        db.prepare(
          `INSERT OR IGNORE INTO entity_aliases (id, book_id, entity_id, alias, kind, is_secret, proposition_id, revealed_seq)
           VALUES (?, ?, ?, ?, 'nickname', 0, NULL, NULL)`,
        ).run(ids.next(), bookId, entId, trimmed);
      }
    }

    // 秘密命题 + 隐藏称呼 + seq=0 知情事件
    const aliasPropMap = new Map<string, string>();
    for (const sec of secrets) {
      const propId = ids.next();
      const propCode = allocateShortCode(db, bookId, 'P');
      const topicIds = sec.topicKeys
        .map((k) => entityIdByKey.get(k))
        .filter((v): v is string => Boolean(v));
      db.prepare(
        `INSERT INTO propositions (id, book_id, code, text, truth, is_secret, topic_entity_ids_json, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, ?, 1, ?, 0, 0)`,
      ).run(propId, bookId, propCode, sec.text.trim(), sec.truth, JSON.stringify(topicIds));

      if (sec.revealsAlias && entityIdByKey.has(sec.revealsAlias.entityKey)) {
        const entId = entityIdByKey.get(sec.revealsAlias.entityKey)!;
        const aliasName = sec.revealsAlias.alias.trim();
        if (aliasName) {
          db.prepare(
            `INSERT OR REPLACE INTO entity_aliases (id, book_id, entity_id, alias, kind, is_secret, proposition_id, revealed_seq)
             VALUES (?, ?, ?, ?, 'disguise', 1, ?, NULL)`,
          ).run(ids.next(), bookId, entId, aliasName, propId);
          aliasPropMap.set(`${sec.revealsAlias.entityKey}::${aliasName}`, propId);
        }
      }

      for (const holderKey of sec.knownByKeys) {
        const holderId = entityIdByKey.get(holderKey);
        if (!holderId) continue;
        const holderName = entityNameByKey.get(holderKey) ?? holderKey;
        db.prepare(
          `INSERT INTO ledger_events (
            id, book_id, chapter_id, revision_id, seq, ordinal, kind,
            subject_id, proposition_id, holder_kind, stance, learned_by,
            op, truth_status, time_mode, author_only, reader_knows_truth,
            summary, author_note, risk, status, origin, created_at, decided_at
          ) VALUES (?, ?, NULL, NULL, 0, ?, 'knowledge', ?, ?, 'character', 'knows', 'other', 'set', 'fact', 'present', 1, 1, ?, ?, 'low', 'confirmed', 'setup', ?, ?)`,
        ).run(
          ids.next(),
          bookId,
          ordinal++,
          holderId,
          propId,
          `${holderName}开局已知秘密：${sec.text.trim()}`,
          '开书秘密知情记录，仅作者可见',
          now,
          now,
        );
        eventCount += 1;
      }
    }

    // 初始状态
    for (const st of setup.initialStates) {
      const subId = entityIdByKey.get(st.entityKey)!;
      const objId = st.objectKey ? entityIdByKey.get(st.objectKey) ?? null : null;
      const subName = entityNameByKey.get(st.entityKey) ?? st.entityKey;
      db.prepare(
        `INSERT INTO ledger_events (
          id, book_id, chapter_id, revision_id, seq, ordinal, kind,
          subject_id, object_id, attribute, slot, op, value_text, value_num,
          truth_status, time_mode, author_only, reader_knows_truth,
          summary, risk, status, origin, created_at, decided_at
        ) VALUES (?, ?, NULL, NULL, 0, ?, 'state', ?, ?, ?, ?, 'set', ?, ?, 'fact', 'present', ?, 1, ?, 'low', 'confirmed', 'setup', ?, ?)`,
      ).run(
        ids.next(),
        bookId,
        ordinal++,
        subId,
        objId,
        st.attribute.trim(),
        st.slot.trim(),
        st.value.trim(),
        st.valueNum,
        st.authorOnly ? 1 : 0,
        `${subName}开局${st.attribute}${st.slot ? `（${st.slot}）` : ''}：${st.value.trim()}`,
        now,
        now,
      );
      eventCount += 1;
    }

    // 初始关系
    for (const rel of setup.relations) {
      const fromId = entityIdByKey.get(rel.fromKey)!;
      const toId = entityIdByKey.get(rel.toKey)!;
      const fromName = entityNameByKey.get(rel.fromKey) ?? rel.fromKey;
      const toName = entityNameByKey.get(rel.toKey) ?? rel.toKey;
      db.prepare(
        `INSERT INTO ledger_events (
          id, book_id, chapter_id, revision_id, seq, ordinal, kind,
          subject_id, object_id, attribute, op, value_text, value_num,
          truth_status, time_mode, author_only, reader_knows_truth,
          summary, risk, status, origin, created_at, decided_at
        ) VALUES (?, ?, NULL, NULL, 0, ?, 'relation', ?, ?, ?, 'set', ?, ?, 'fact', 'present', ?, 1, ?, 'low', 'confirmed', 'setup', ?, ?)`,
      ).run(
        ids.next(),
        bookId,
        ordinal++,
        fromId,
        toId,
        rel.attribute,
        rel.value.trim(),
        rel.score,
        rel.authorOnly ? 1 : 0,
        `${fromName}对${toName}：${rel.value.trim()}`,
        now,
        now,
      );
      eventCount += 1;
    }

    runRecomputeRevealed(db, bookId);
    recomputeFirstSeq(db, bookId);

    return {
      entityCount: setup.entities.length,
      ruleCount: setup.rules.length,
      secretCount: secrets.length,
      eventCount,
    };
  });
}

export function acceptSetupStyle(
  db: SqliteDb,
  bookId: string,
  input: {
    styleGuide: string;
    samples?: Array<{
      kind: 'narration' | 'dialogue' | 'action' | 'emotion' | 'humor';
      body: string;
      source?: 'author' | 'approved_ai' | 'final_chapter';
    }>;
  },
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): void {
  writeTx(db, () => {
    getBookRow(db, bookId);
    assertWizardUnlocked(db, bookId);
    const now = clock.nowIso();
    db.prepare(`UPDATE books SET style_guide = ?, setup_step = 'outline', updated_at = ? WHERE id = ?`).run(
      input.styleGuide.trim(),
      now,
      bookId,
    );
    if (input.samples && input.samples.length > 0) {
      // 重新选文风时保留作者收藏和过去的试写，只停用先前的 AI 试写样例。
      db.prepare(`UPDATE style_samples SET is_active = 0 WHERE book_id = ? AND source = 'approved_ai' AND entity_id IS NULL`).run(bookId);
      for (const s of input.samples) {
        const body = s.body.trim();
        if (!body) continue;
        db.prepare(
          `INSERT INTO style_samples (id, book_id, kind, entity_id, body, source, is_active, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, 1, ?)`,
        ).run(ids.next(), bookId, s.kind, body, s.source ?? 'approved_ai', now);
      }
    }
  });
}

export function acceptSetupOutline(
  db: SqliteDb,
  bookId: string,
  rawOutline: BookOutlineInput,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): { volumeIds: string[]; plotlineIds: string[]; threadIds: string[] } {
  const outline = LlmBookOutline.parse(rawOutline);
  return writeTx(db, () => {
    getBookRow(db, bookId);
    assertWizardUnlocked(db, bookId);

    // 清理旧的未开始大纲数据
    db.prepare(`DELETE FROM chapters WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM units WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM volumes WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM threads WHERE book_id = ? AND created_seq = 0`).run(bookId);
    db.prepare(`DELETE FROM plotlines WHERE book_id = ? AND created_seq = 0`).run(bookId);

    const volumeIds: string[] = [];
    outline.volumes.forEach((v, idx) => {
      const id = ids.next();
      volumeIds.push(id);
      db.prepare(
        `INSERT INTO volumes (id, book_id, idx, title, goal, gain_loss, end_state, outline, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', 'planned')`,
      ).run(id, bookId, idx + 1, v.title.trim(), v.goal.trim(), v.gainLoss.trim(), v.endState.trim());
    });

    const plotlineIds: string[] = [];
    for (const pl of outline.plotlines) {
      const id = ids.next();
      const code = allocateShortCode(db, bookId, 'L');
      plotlineIds.push(id);
      db.prepare(
        `INSERT INTO plotlines (id, book_id, code, title, kind, description, secret_notes, status, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0)`,
      ).run(id, bookId, code, pl.title.trim(), pl.kind, pl.description.trim(), pl.secretNotes.trim());
    }

    const threadIds: string[] = [];
    for (const th of outline.threads) {
      const id = ids.next();
      const code = allocateShortCode(db, bookId, 'F');
      threadIds.push(id);
      db.prepare(
        `INSERT INTO threads (
          id, book_id, code, type, title, description, secret_answer,
          importance, plant_volume_idx, resolve_volume_idx, is_provisional, created_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
      ).run(
        id,
        bookId,
        code,
        th.type,
        th.title.trim(),
        th.description.trim(),
        th.secretAnswer.trim(),
        th.importance,
        th.plantInVolume,
        th.resolveInVolume,
      );
    }

    db.prepare(`UPDATE books SET updated_at = ? WHERE id = ?`).run(clock.nowIso(), bookId);
    return { volumeIds, plotlineIds, threadIds };
  });
}

export function acceptUnitPlans(
  db: SqliteDb,
  volumeId: string,
  rawPlans: UnitPlansInput,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): { unitIds: string[]; newThreadIds: string[] } {
  const plans = LlmUnitPlans.parse(rawPlans);
  return writeTx(db, () => {
    const vol = db.prepare(`SELECT id, book_id, idx FROM volumes WHERE id = ?`).get(volumeId) as
      | { id: string; book_id: string; idx: number }
      | undefined;
    if (!vol) throw new AppError('NOT_FOUND', '找不到这一卷。');

    const startedInVol = db
      .prepare(
        `SELECT 1 AS hit FROM chapters c
         JOIN units u ON u.id = c.unit_id
         WHERE u.volume_id = ? AND c.status <> 'planned' LIMIT 1`,
      )
      .get(volumeId);
    if (startedInVol) {
      throw new AppError('INVALID_STATE', '这一卷已有章节开始写作，不能整卷覆盖单元计划；请直接编辑单个单元。');
    }

    db.prepare(`DELETE FROM chapters WHERE unit_id IN (SELECT id FROM units WHERE volume_id = ?)`).run(volumeId);
    db.prepare(`DELETE FROM units WHERE volume_id = ?`).run(volumeId);

    const maxIdxRow = db
      .prepare(`SELECT COALESCE(MAX(idx), 0) AS maxIdx FROM units WHERE book_id = ?`)
      .get(vol.book_id) as { maxIdx: number };
    let nextIdx = maxIdxRow.maxIdx + 1;

    const unitIds: string[] = [];
    const newThreadIds: string[] = [];
    for (const u of plans.units) {
      const unitId = ids.next();
      unitIds.push(unitId);
      const plantCodes = [...u.plantThreads];
      for (const nt of u.newThreads) {
        const thId = ids.next();
        const thCode = allocateShortCode(db, vol.book_id, 'F');
        newThreadIds.push(thId);
        plantCodes.push(thCode);
        db.prepare(
          `INSERT INTO threads (
            id, book_id, code, type, title, description, secret_answer,
            importance, plant_volume_idx, resolve_volume_idx, is_provisional, created_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0)`,
        ).run(
          thId,
          vol.book_id,
          thCode,
          nt.type,
          nt.title.trim(),
          nt.description.trim(),
          nt.secretAnswer.trim(),
          nt.importance,
          vol.idx,
        );
      }

      db.prepare(
        `INSERT INTO units (
          id, book_id, volume_id, idx, title, goal, obstacle, climax, outcome,
          payoff_plan_json, plant_threads_json, resolve_threads_json, est_chapters, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned')`,
      ).run(
        unitId,
        vol.book_id,
        volumeId,
        nextIdx++,
        u.title.trim(),
        u.goal.trim(),
        u.obstacle.trim(),
        u.climax.trim(),
        u.outcome.trim(),
        JSON.stringify(u.payoffPlan),
        JSON.stringify(plantCodes),
        JSON.stringify(u.resolveThreads),
        u.estChapters,
      );
    }

    db.prepare(`UPDATE books SET updated_at = ? WHERE id = ?`).run(clock.nowIso(), vol.book_id);
    return { unitIds, newThreadIds };
  });
}

export function acceptChapterBeats(
  db: SqliteDb,
  unitId: string,
  rawBeats: ChapterBeatsInput,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): { chapterIds: string[]; firstSeq: number; lastSeq: number } {
  const beats = LlmChapterBeats.parse(rawBeats);
  return writeTx(db, () => {
    const unit = db
      .prepare(
        `SELECT u.*, v.idx AS volume_idx, b.settings_json
         FROM units u
         JOIN volumes v ON v.id = u.volume_id
         JOIN books b ON b.id = u.book_id
         WHERE u.id = ?`,
      )
      .get(unitId) as
      | {
          id: string;
          book_id: string;
          volume_idx: number;
          resolve_threads_json: string;
          settings_json: string;
        }
      | undefined;
    if (!unit) throw new AppError('NOT_FOUND', '找不到这个剧情单元。');

    const startedInUnit = db
      .prepare(`SELECT 1 AS hit FROM chapters WHERE unit_id = ? AND status <> 'planned' LIMIT 1`)
      .get(unitId);
    if (startedInUnit) {
      throw new AppError('INVALID_STATE', '该单元已有章节开始写作，不能整单元重写章节列表；请逐章编辑。');
    }

    db.prepare(`DELETE FROM chapters WHERE unit_id = ?`).run(unitId);
    const maxSeqRow = db
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM chapters WHERE book_id = ?`)
      .get(unit.book_id) as { maxSeq: number };
    let nextSeq = maxSeqRow.maxSeq + 1;
    const firstSeq = nextSeq;
    const settings = parseBookSettings(unit.settings_json);
    const now = clock.nowIso();

    const chapterIds: string[] = [];
    for (const ch of beats.chapters) {
      const chId = ids.next();
      const seq = nextSeq++;
      // 前三章自动设为关键章（设计文档 14.1）
      const isKey = seq <= 3 ? 1 : ch.isKey ? 1 : 0;
      chapterIds.push(chId);
      db.prepare(
        `INSERT INTO chapters (
          id, book_id, unit_id, seq, title, beat, is_key, target_chars,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?)`,
      ).run(chId, unit.book_id, unitId, seq, ch.title.trim(), ch.beat.trim(), isKey, settings.targetChars, now, now);
    }
    const lastSeq = nextSeq - 1;

    // 伏笔分章时自动提议 due_from_seq / due_to_seq（不覆盖作者已手填的值）
    let resolveCodes: string[] = [];
    try {
      resolveCodes = JSON.parse(unit.resolve_threads_json) as string[];
    } catch {
      resolveCodes = [];
    }
    if (resolveCodes.length > 0) {
      const placeholders = resolveCodes.map(() => '?').join(',');
      db.prepare(
        `UPDATE threads
         SET due_from_seq = COALESCE(due_from_seq, ?),
             due_to_seq = COALESCE(due_to_seq, ?)
         WHERE book_id = ? AND code IN (${placeholders})`,
      ).run(firstSeq, lastSeq, unit.book_id, ...resolveCodes);
    }
    db.prepare(
      `UPDATE threads
       SET due_from_seq = COALESCE(due_from_seq, ?),
           due_to_seq = COALESCE(due_to_seq, ?)
       WHERE book_id = ? AND resolve_volume_idx = ?`,
    ).run(firstSeq, lastSeq, unit.book_id, unit.volume_idx);

    db.prepare(`UPDATE books SET setup_step = 'done', updated_at = ? WHERE id = ?`).run(
      now,
      unit.book_id,
    );
    return { chapterIds, firstSeq, lastSeq };
  });
}

// ───────────────────────────── 三级大纲增删改查、调序与撤销 ─────────────────────────────

export function getBookOutlineTree(db: SqliteDb, bookId: string) {
  const book = getBookRow(db, bookId);
  const volumes = db
    .prepare(`SELECT * FROM volumes WHERE book_id = ? ORDER BY idx ASC`)
    .all(bookId) as Array<Record<string, unknown>>;
  const units = db
    .prepare(`SELECT * FROM units WHERE book_id = ? ORDER BY idx ASC`)
    .all(bookId) as Array<Record<string, unknown>>;
  const chapters = db
    .prepare(
      `SELECT id, book_id, unit_id, seq, title, beat, is_key, target_chars, status,
              committed_at, published_at, confirmed_outline_id, updated_at
       FROM chapters WHERE book_id = ? ORDER BY seq ASC`,
    )
    .all(bookId) as Array<Record<string, unknown>>;
  const plotlines = db
    .prepare(`SELECT * FROM plotlines WHERE book_id = ? ORDER BY created_seq ASC, code ASC`)
    .all(bookId) as Array<Record<string, unknown>>;
  const threads = db
    .prepare(`SELECT * FROM threads WHERE book_id = ? AND is_provisional = 0 ORDER BY importance DESC, code ASC`)
    .all(bookId) as Array<Record<string, unknown>>;
  const undoCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM edit_history WHERE book_id = ?`)
    .get(bookId) as { cnt: number };

  const tree = volumes.map((v) => ({
    ...v,
    units: units
      .filter((u) => u.volume_id === v.id)
      .map((u) => ({
        ...u,
        payoffPlan: safeJson(u.payoff_plan_json as string, []),
        plantThreads: safeJson(u.plant_threads_json as string, []),
        resolveThreads: safeJson(u.resolve_threads_json as string, []),
        chapters: chapters
          .filter((c) => c.unit_id === u.id)
          .map((c) => ({
            ...c,
            isKey: Boolean(c.is_key),
            locked: c.status !== 'planned' || !!c.published_at,
            ...chapterPlanLocks(String(c.status), !!c.published_at, !!c.confirmed_outline_id),
          })),
      })),
  }));

  return {
    book: {
      id: book.id,
      title: book.title,
      genre: book.genre,
      synopsis: book.synopsis,
      setupStep: book.setup_step,
      hasStartedWriting: hasBookStartedWriting(db, bookId),
    },
    volumes: tree,
    plotlines,
    threads,
    canUndo: undoCountRow.cnt > 0,
  };
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function createVolume(
  db: SqliteDb,
  input: { bookId: string; title: string; goal?: string; gainLoss?: string; endState?: string },
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
) {
  return writeTx(db, () => {
    getBookRow(db, input.bookId);
    const maxRow = db
      .prepare(`SELECT COALESCE(MAX(idx), 0) AS m FROM volumes WHERE book_id = ?`)
      .get(input.bookId) as { m: number };
    const id = ids.next();
    db.prepare(
      `INSERT INTO volumes (id, book_id, idx, title, goal, gain_loss, end_state, outline, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', 'planned')`,
    ).run(
      id,
      input.bookId,
      maxRow.m + 1,
      input.title.trim(),
      (input.goal ?? '').trim(),
      (input.gainLoss ?? '').trim(),
      (input.endState ?? '').trim(),
    );
    const row = db.prepare(`SELECT * FROM volumes WHERE id = ?`).get(id);
    recordEditHistory(db, input.bookId, 'volumes', id, null, row, clock, ids);
    return row;
  });
}

export function updateVolume(
  db: SqliteDb,
  volumeId: string,
  patch: { title?: string; goal?: string; gainLoss?: string; endState?: string; status?: 'planned' | 'active' | 'done' },
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
) {
  return writeTx(db, () => {
    const before = db.prepare(`SELECT * FROM volumes WHERE id = ?`).get(volumeId) as Record<string, unknown> | undefined;
    if (!before) throw new AppError('NOT_FOUND', '找不到这一卷。');
    db.prepare(
      `UPDATE volumes SET title = ?, goal = ?, gain_loss = ?, end_state = ?, status = ? WHERE id = ?`,
    ).run(
      patch.title !== undefined ? patch.title.trim() : before.title,
      patch.goal !== undefined ? patch.goal.trim() : before.goal,
      patch.gainLoss !== undefined ? patch.gainLoss.trim() : before.gain_loss,
      patch.endState !== undefined ? patch.endState.trim() : before.end_state,
      patch.status ?? before.status,
      volumeId,
    );
    const after = db.prepare(`SELECT * FROM volumes WHERE id = ?`).get(volumeId);
    recordEditHistory(db, before.book_id as string, 'volumes', volumeId, before, after, clock, ids);
    return after;
  });
}

export function deleteVolume(db: SqliteDb, volumeId: string, clock: Clock = systemClock, ids: IdGenerator = defaultUlid) {
  writeTx(db, () => {
    const before = db.prepare(`SELECT * FROM volumes WHERE id = ?`).get(volumeId) as Record<string, unknown> | undefined;
    if (!before) throw new AppError('NOT_FOUND', '找不到这一卷。');
    const started = db
      .prepare(
        `SELECT 1 AS hit FROM chapters c JOIN units u ON u.id = c.unit_id WHERE u.volume_id = ? AND c.status <> 'planned' LIMIT 1`,
      )
      .get(volumeId);
    if (started) {
      throw new AppError('INVALID_STATE', '这一卷里有已经开始写作的章节，不能删除。');
    }
    db.prepare(`DELETE FROM chapters WHERE unit_id IN (SELECT id FROM units WHERE volume_id = ?)`).run(volumeId);
    db.prepare(`DELETE FROM volumes WHERE id = ?`).run(volumeId);
    recordEditHistory(db, before.book_id as string, 'volumes', volumeId, before, null, clock, ids);
  });
}

export function createUnit(
  db: SqliteDb,
  input: {
    volumeId: string;
    title: string;
    goal?: string;
    obstacle?: string;
    climax?: string;
    outcome?: string;
    estChapters?: number;
  },
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
) {
  return writeTx(db, () => {
    const vol = db.prepare(`SELECT id, book_id FROM volumes WHERE id = ?`).get(input.volumeId) as
      | { id: string; book_id: string }
      | undefined;
    if (!vol) throw new AppError('NOT_FOUND', '找不到这一卷。');
    const maxRow = db
      .prepare(`SELECT COALESCE(MAX(idx), 0) AS m FROM units WHERE book_id = ?`)
      .get(vol.book_id) as { m: number };
    const id = ids.next();
    db.prepare(
      `INSERT INTO units (id, book_id, volume_id, idx, title, goal, obstacle, climax, outcome, est_chapters, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned')`,
    ).run(
      id,
      vol.book_id,
      input.volumeId,
      maxRow.m + 1,
      input.title.trim(),
      (input.goal ?? '').trim(),
      (input.obstacle ?? '').trim(),
      (input.climax ?? '').trim(),
      (input.outcome ?? '').trim(),
      input.estChapters ?? 10,
    );
    const row = db.prepare(`SELECT * FROM units WHERE id = ?`).get(id);
    recordEditHistory(db, vol.book_id, 'units', id, null, row, clock, ids);
    return row;
  });
}

export function updateUnit(
  db: SqliteDb,
  unitId: string,
  patch: {
    title?: string;
    goal?: string;
    obstacle?: string;
    climax?: string;
    outcome?: string;
    estChapters?: number;
    status?: 'planned' | 'active' | 'done';
  },
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
) {
  return writeTx(db, () => {
    const before = db.prepare(`SELECT * FROM units WHERE id = ?`).get(unitId) as Record<string, unknown> | undefined;
    if (!before) throw new AppError('NOT_FOUND', '找不到这个剧情单元。');
    db.prepare(
      `UPDATE units SET title = ?, goal = ?, obstacle = ?, climax = ?, outcome = ?, est_chapters = ?, status = ? WHERE id = ?`,
    ).run(
      patch.title !== undefined ? patch.title.trim() : before.title,
      patch.goal !== undefined ? patch.goal.trim() : before.goal,
      patch.obstacle !== undefined ? patch.obstacle.trim() : before.obstacle,
      patch.climax !== undefined ? patch.climax.trim() : before.climax,
      patch.outcome !== undefined ? patch.outcome.trim() : before.outcome,
      patch.estChapters ?? before.est_chapters,
      patch.status ?? before.status,
      unitId,
    );
    const after = db.prepare(`SELECT * FROM units WHERE id = ?`).get(unitId);
    recordEditHistory(db, before.book_id as string, 'units', unitId, before, after, clock, ids);
    return after;
  });
}

export function deleteUnit(db: SqliteDb, unitId: string, clock: Clock = systemClock, ids: IdGenerator = defaultUlid) {
  writeTx(db, () => {
    const before = db.prepare(`SELECT * FROM units WHERE id = ?`).get(unitId) as Record<string, unknown> | undefined;
    if (!before) throw new AppError('NOT_FOUND', '找不到这个剧情单元。');
    const started = db
      .prepare(`SELECT 1 AS hit FROM chapters WHERE unit_id = ? AND status <> 'planned' LIMIT 1`)
      .get(unitId);
    if (started) {
      throw new AppError('INVALID_STATE', '这个单元里有已经开始写作的章节，不能删除。');
    }
    db.prepare(`DELETE FROM chapters WHERE unit_id = ?`).run(unitId);
    db.prepare(`DELETE FROM units WHERE id = ?`).run(unitId);
    recordEditHistory(db, before.book_id as string, 'units', unitId, before, null, clock, ids);
  });
}

export function createChapter(
  db: SqliteDb,
  input: { unitId: string; title?: string; beat?: string; isKey?: boolean; targetChars?: number },
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
) {
  return writeTx(db, () => {
    const unit = db
      .prepare(`SELECT u.id, u.book_id, b.settings_json FROM units u JOIN books b ON b.id = u.book_id WHERE u.id = ?`)
      .get(input.unitId) as { id: string; book_id: string; settings_json: string } | undefined;
    if (!unit) throw new AppError('NOT_FOUND', '找不到这个剧情单元。');
    const maxRow = db
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS m FROM chapters WHERE book_id = ?`)
      .get(unit.book_id) as { m: number };
    const seq = maxRow.m + 1;
    const settings = parseBookSettings(unit.settings_json);
    const id = ids.next();
    const now = clock.nowIso();
    const isKey = seq <= 3 ? 1 : input.isKey ? 1 : 0;
    db.prepare(
      `INSERT INTO chapters (id, book_id, unit_id, seq, title, beat, is_key, target_chars, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?)`,
    ).run(
      id,
      unit.book_id,
      input.unitId,
      seq,
      (input.title ?? `第 ${seq} 章`).trim(),
      (input.beat ?? '').trim(),
      isKey,
      input.targetChars ?? settings.targetChars,
      now,
      now,
    );
    const row = db.prepare(`SELECT * FROM chapters WHERE id = ?`).get(id);
    recordEditHistory(db, unit.book_id, 'chapters', id, null, row, clock, ids);
    return row;
  });
}

type ChapterPlanRow = Parameters<typeof planTextConflict>[0] & { book_id: string; is_key: number; target_chars: number };

function checkPlanText(row: ChapterPlanRow, patch: { title?: string; beat?: string }) {
  const conflict = planTextConflict(row, patch);
  if (conflict) throw new AppError(row.published_at ? 'PUBLISHED_LOCKED' : 'INVALID_STATE', conflict);
}

export function updateChapterPlan(
  db: SqliteDb,
  chapterId: string,
  patch: { title?: string; beat?: string; isKey?: boolean; targetChars?: number },
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
) {
  return writeTx(db, () => {
    const before = db.prepare(`SELECT * FROM chapters WHERE id = ?`).get(chapterId) as ChapterPlanRow | undefined;
    if (!before) throw new AppError('NOT_FOUND', '找不到这一章。');
    checkPlanText(before, patch);
    const now = clock.nowIso();
    db.prepare(
      `UPDATE chapters SET title = ?, beat = ?, is_key = ?, target_chars = ?, updated_at = ? WHERE id = ?`,
    ).run(
      patch.title !== undefined && patch.title !== before.title ? patch.title.trim() : before.title,
      patch.beat !== undefined && patch.beat !== before.beat ? patch.beat.trim() : before.beat,
      patch.isKey !== undefined ? (patch.isKey ? 1 : 0) : before.is_key,
      patch.targetChars !== undefined ? patch.targetChars : before.target_chars,
      now,
      chapterId,
    );
    const after = db.prepare(`SELECT * FROM chapters WHERE id = ?`).get(chapterId);
    recordEditHistory(db, before.book_id as string, 'chapters', chapterId, before, after, clock, ids);
    return after;
  });
}

export function deletePlannedChapter(
  db: SqliteDb,
  chapterId: string,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): void {
  writeTx(db, () => {
    const before = db.prepare(`SELECT * FROM chapters WHERE id = ?`).get(chapterId) as
      | { id: string; book_id: string; seq: number; status: string }
      | undefined;
    if (!before) throw new AppError('NOT_FOUND', '找不到这一章。');
    if (before.status !== 'planned') {
      throw new AppError('INVALID_STATE', `第 ${before.seq} 章已经开始写作，不能删除。`);
    }
    const laterStarted = db
      .prepare(`SELECT seq FROM chapters WHERE book_id = ? AND seq > ? AND status <> 'planned' LIMIT 1`)
      .get(before.book_id, before.seq) as { seq: number } | undefined;
    if (laterStarted) {
      throw new AppError(
        'INVALID_STATE',
        `后面的第 ${laterStarted.seq} 章已开始写作，删除第 ${before.seq} 章会打乱章号，请改用修改本章内容。`,
      );
    }

    db.prepare(`DELETE FROM chapters WHERE id = ?`).run(chapterId);
    // 重新紧缩后续未开始章节的 seq
    const rest = db
      .prepare(`SELECT id, seq FROM chapters WHERE book_id = ? AND seq > ? ORDER BY seq ASC`)
      .all(before.book_id, before.seq) as Array<{ id: string; seq: number }>;
    rest.forEach((r, i) => {
      db.prepare(`UPDATE chapters SET seq = ? WHERE id = ?`).run(before.seq + i, r.id);
    });
    recordEditHistory(db, before.book_id, 'chapters', chapterId, before, null, clock, ids);
  });
}

/**
 * 重排章节顺序：已离开 planned 状态的章节序号绝对禁止改变！
 */
export function reorderChapters(
  db: SqliteDb,
  bookId: string,
  orderedChapterIds: string[],
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): Array<{ id: string; seq: number }> {
  return writeTx(db, () => {
    getBookRow(db, bookId);
    const existing = db
      .prepare(`SELECT id, seq, status FROM chapters WHERE book_id = ? ORDER BY seq ASC`)
      .all(bookId) as Array<{ id: string; seq: number; status: string }>;
    if (existing.length !== orderedChapterIds.length) {
      throw new AppError('VALIDATION', '章节列表数量不一致，请刷新页面后再调整顺序。');
    }
    const byId = new Map(existing.map((e) => [e.id, e]));
    const seen = new Set<string>();
    for (let i = 0; i < orderedChapterIds.length; i++) {
      const id = orderedChapterIds[i]!;
      if (seen.has(id) || !byId.has(id)) {
        throw new AppError('VALIDATION', '章节列表包含重复或无效的章节。');
      }
      seen.add(id);
      const row = byId.get(id)!;
      const newSeq = i + 1;
      if (row.status !== 'planned' && row.seq !== newSeq) {
        throw new AppError(
          'INVALID_STATE',
          `第 ${row.seq} 章已经开始写作，章节序号已锁定，不能调整它的顺序。`,
        );
      }
    }

    const before = existing.map((e) => ({ id: e.id, seq: e.seq }));
    const now = clock.nowIso();
    // 使用临时大偏移量规避 UNIQUE(book_id, seq) 约束冲突
    const offset = existing.length + 10000;
    for (const row of existing) {
      db.prepare(`UPDATE chapters SET seq = ? WHERE id = ?`).run(row.seq + offset, row.id);
    }
    const after: Array<{ id: string; seq: number }> = [];
    orderedChapterIds.forEach((id, i) => {
      const seq = i + 1;
      db.prepare(`UPDATE chapters SET seq = ?, updated_at = ? WHERE id = ?`).run(seq, now, id);
      after.push({ id, seq });
    });

    recordEditHistory(db, bookId, 'chapters_order', bookId, before, after, clock, ids);
    return after;
  });
}

export function undoLastEdit(db: SqliteDb, bookId: string): { ok: boolean; undoneTable: string | null } {
  return writeTx(db, () => {
    const entry = db
      .prepare(`SELECT * FROM edit_history WHERE book_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(bookId) as
      | { id: string; table_name: string; row_id: string; before_json: string | null; after_json: string | null }
      | undefined;
    if (!entry) {
      return { ok: false, undoneTable: null };
    }

    if (entry.table_name === 'chapters_order' && entry.before_json) {
      const prev = JSON.parse(entry.before_json) as Array<{ id: string; seq: number }>;
      const offset = prev.length + 10000;
      for (const p of prev) {
        db.prepare(`UPDATE chapters SET seq = seq + ? WHERE id = ? AND book_id = ?`).run(offset, p.id, bookId);
      }
      for (const p of prev) {
        db.prepare(`UPDATE chapters SET seq = ? WHERE id = ? AND book_id = ?`).run(p.seq, p.id, bookId);
      }
    } else if (entry.table_name === 'chapters' && entry.after_json) {
      const current = db.prepare('SELECT * FROM chapters WHERE id = ? AND book_id = ?')
        .get(entry.row_id, bookId) as ChapterPlanRow | undefined;
      if (!current) throw new AppError('INVALID_STATE', '该章节已不存在，不能撤销。');
      if (!entry.before_json) {
        if (current.status !== 'planned' || current.published_at || current.confirmed_outline_id) {
          throw new AppError('INVALID_STATE', '该章已开始写作或已锁定，不能撤销新增章节。');
        }
        db.prepare('DELETE FROM chapters WHERE id = ?').run(entry.row_id);
      } else {
        // 只撤销这次大纲实际改过的字段，不能把之后的定稿、发布及正文版本一起回退。
        const before = JSON.parse(entry.before_json) as ChapterPlanRow;
        const after = JSON.parse(entry.after_json) as ChapterPlanRow;
        const title = before.title !== after.title ? before.title : current.title;
        const beat = before.beat !== after.beat ? before.beat : current.beat;
        checkPlanText(current, { title, beat });
        db.prepare('UPDATE chapters SET title=?, beat=?, is_key=?, target_chars=?, updated_at=? WHERE id=?')
          .run(title, beat, before.is_key !== after.is_key ? before.is_key : current.is_key,
            before.target_chars !== after.target_chars ? before.target_chars : current.target_chars,
            systemClock.nowIso(), entry.row_id);
      }
    } else if (['books', 'volumes', 'units', 'chapters'].includes(entry.table_name)) {
      const table = entry.table_name;
      const before = entry.before_json ? (JSON.parse(entry.before_json) as Record<string, unknown>) : null;
      if (before === null) {
        db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(entry.row_id);
      } else {
        const cols = Object.keys(before);
        const existing = db.prepare(`SELECT 1 AS hit FROM ${table} WHERE id = ?`).get(entry.row_id);
        if (existing) {
          const sets = cols.filter((c) => c !== 'id').map((c) => `${c} = ?`).join(', ');
          const vals = cols.filter((c) => c !== 'id').map((c) => before[c]);
          db.prepare(`UPDATE ${table} SET ${sets} WHERE id = ?`).run(...vals, entry.row_id);
        } else {
          const placeholders = cols.map(() => '?').join(', ');
          const vals = cols.map((c) => before[c]);
          db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`).run(...vals);
        }
      }
    }

    db.prepare(`DELETE FROM edit_history WHERE id = ?`).run(entry.id);
    return { ok: true, undoneTable: entry.table_name };
  });
}
