import crypto from 'node:crypto';
import fs from 'node:fs';
import { toBigramText } from '../../shared/bigram.js';
import { defaultUlid, systemClock, type Clock, type IdGenerator } from '../../shared/ids.js';
import { chunkNormalizedBody, countChars, normalizeBody } from '../../shared/text.js';
import { writeTx, type SqliteDb } from './connection.js';

export interface MiniBookFixture {
  book: { title: string; genre: string };
  power_levels: string[];
  entities: Array<{
    code: string;
    type: 'character' | 'location' | 'item' | 'faction' | 'skill' | 'other';
    name: string;
    tier: 'core' | 'important' | 'secondary' | 'minor';
    aliases?: string[];
    secret_aliases?: Array<{ alias: string; proposition: string }>;
    secret_notes?: string;
  }>;
  propositions: Array<{
    code: string;
    text: string;
    truth: 'true' | 'false' | 'unknown';
    is_secret: boolean;
    topics?: string[];
    created_seq?: number;
  }>;
  threads: Array<{
    code: string;
    type: 'foreshadow' | 'promise' | 'question' | 'appointment' | 'debt' | 'subplot';
    title: string;
    secret_answer?: string;
    importance: number;
    due_from_seq?: number;
    due_to_seq?: number;
    created_seq?: number;
  }>;
  plotlines: Array<{
    code: string;
    kind: 'goal' | 'conflict' | 'relationship' | 'mystery' | 'growth';
    title: string;
    description?: string;
  }>;
  chapters: Array<{ seq: number; title: string; body: string }>;
  events: Array<{
    seq: number;
    kind: 'state' | 'resource' | 'relation' | 'knowledge' | 'thread' | 'rule' | 'event';
    subject?: string;
    object?: string;
    subject_surface?: string;
    object_surface?: string;
    attribute?: string;
    slot?: string;
    op?: 'set' | 'clear' | 'delta';
    value_text?: string;
    value_num?: number;
    proposition?: string;
    holder_kind?: 'character' | 'reader';
    stance?: 'knows' | 'suspects' | 'believes_false' | 'forgot';
    learned_by?: 'witnessed' | 'told' | 'inferred' | 'other';
    thread?: string;
    thread_action?: 'plant' | 'advance' | 'mislead' | 'resolve' | 'abandon';
    truth_status?: 'fact' | 'claim' | 'rumor' | 'lie' | 'dream' | 'uncertain';
    time_mode?: 'present' | 'past' | 'future' | 'unreal';
    story_day?: number;
    expires_text?: string;
    author_only?: boolean;
    reader_knows_truth?: boolean;
    author_note?: string;
    quote?: string;
    para?: number;
    summary: string;
    origin?: 'setup' | 'extracted' | 'author' | 'backfill';
    participants?: string[];
    witnesses?: string[];
    location?: string;
    plotlines?: string[];
  }>;
}

export interface ImportedMiniBook {
  bookId: string;
  volumeId: string;
  unitId: string;
  chapterIds: Map<number, string>;
  entityIds: Map<string, string>;
  propositionIds: Map<string, string>;
  threadIds: Map<string, string>;
  plotlineIds: Map<string, string>;
}

export function loadMiniBookFixture(fixturePath: string): MiniBookFixture {
  return JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as MiniBookFixture;
}

/**
 * 将 `fixtures/mini-book.json` 完整导入数据库（阶段 1 验收项 1，阶段 2 将继续复用）。
 */
export function importMiniBook(
  db: SqliteDb,
  fixture: MiniBookFixture,
  options: { clock?: Clock; ids?: IdGenerator } = {},
): ImportedMiniBook {
  const clock = options.clock ?? systemClock;
  const ids = options.ids ?? defaultUlid;
  const now = clock.nowIso();

  return writeTx(db, () => {
    const bookId = ids.next();
    const counters = {
      E: fixture.entities.length,
      P: fixture.propositions.length,
      F: fixture.threads.length,
      L: fixture.plotlines.length,
      R: 0,
    };

    db.prepare(
      `INSERT INTO books (id, title, genre, synopsis, code_counters_json, setup_step, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'done', ?, ?)`,
    ).run(
      bookId,
      fixture.book.title,
      fixture.book.genre,
      '测试用最小长篇样本（第 1～5 章已定稿）。',
      JSON.stringify(counters),
      now,
      now,
    );

    const volumeId = ids.next();
    db.prepare(
      `INSERT INTO volumes (id, book_id, idx, title, goal, status) VALUES (?, ?, 1, '第一卷', '测试卷', 'active')`,
    ).run(volumeId, bookId);

    const unitId = ids.next();
    db.prepare(
      `INSERT INTO units (id, book_id, volume_id, idx, title, goal, est_chapters, status)
       VALUES (?, ?, ?, 1, '玉佩疑云', '测试单元', 10, 'active')`,
    ).run(unitId, bookId, volumeId);

    const insertPower = db.prepare(
      `INSERT INTO power_levels (id, book_id, system, rank, name, meaning) VALUES (?, ?, 'default', ?, ?, '')`,
    );
    fixture.power_levels.forEach((name, idx) => {
      insertPower.run(ids.next(), bookId, idx + 1, name);
    });

    const entityIds = new Map<string, string>();
    const insertEntity = db.prepare(
      `INSERT INTO entities (id, book_id, code, type, name, tier, description, secret_notes, created_seq, is_provisional, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, 0, 0, ?, ?)`,
    );
    for (const ent of fixture.entities) {
      const id = ids.next();
      entityIds.set(ent.code, id);
      insertEntity.run(id, bookId, ent.code, ent.type, ent.name, ent.tier, ent.secret_notes ?? '', now, now);
    }

    const propositionIds = new Map<string, string>();
    const insertProp = db.prepare(
      `INSERT INTO propositions (id, book_id, code, text, truth, is_secret, topic_entity_ids_json, is_provisional, created_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );
    for (const prop of fixture.propositions) {
      const id = ids.next();
      propositionIds.set(prop.code, id);
      const topicIds = (prop.topics ?? []).map((code) => entityIds.get(code)!).filter(Boolean);
      insertProp.run(
        id,
        bookId,
        prop.code,
        prop.text,
        prop.truth,
        prop.is_secret ? 1 : 0,
        JSON.stringify(topicIds),
        prop.created_seq ?? 0,
      );
    }

    const insertAlias = db.prepare(
      `INSERT INTO entity_aliases (id, book_id, entity_id, alias, kind, is_secret, proposition_id, revealed_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    );
    for (const ent of fixture.entities) {
      const eid = entityIds.get(ent.code)!;
      for (const alias of ent.aliases ?? []) {
        insertAlias.run(ids.next(), bookId, eid, alias, 'name', 0, null);
      }
      for (const sa of ent.secret_aliases ?? []) {
        const pid = propositionIds.get(sa.proposition);
        if (!pid) {
          throw new Error(`秘密称呼 ${sa.alias} 引用的命题 ${sa.proposition} 不存在`);
        }
        insertAlias.run(ids.next(), bookId, eid, sa.alias, 'disguise', 1, pid);
      }
    }

    const threadIds = new Map<string, string>();
    const insertThread = db.prepare(
      `INSERT INTO threads (id, book_id, code, type, title, secret_answer, importance, due_from_seq, due_to_seq, is_provisional, created_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );
    for (const th of fixture.threads) {
      const id = ids.next();
      threadIds.set(th.code, id);
      insertThread.run(
        id,
        bookId,
        th.code,
        th.type,
        th.title,
        th.secret_answer ?? '',
        th.importance,
        th.due_from_seq ?? null,
        th.due_to_seq ?? null,
        th.created_seq ?? 0,
      );
    }

    const plotlineIds = new Map<string, string>();
    const insertPlotline = db.prepare(
      `INSERT INTO plotlines (id, book_id, code, title, kind, description, status, created_seq)
       VALUES (?, ?, ?, ?, ?, ?, 'active', 0)`,
    );
    for (const pl of fixture.plotlines) {
      const id = ids.next();
      plotlineIds.set(pl.code, id);
      insertPlotline.run(id, bookId, pl.code, pl.title, pl.kind, pl.description ?? '');
    }

    const chapterIds = new Map<number, string>();
    const revisionIds = new Map<number, string>();
    const insertChapter = db.prepare(
      `INSERT INTO chapters (id, book_id, unit_id, seq, title, beat, is_key, target_chars, status, committed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', 0, 3000, 'committed', ?, ?, ?)`,
    );
    const insertRevision = db.prepare(
      `INSERT INTO chapter_revisions (id, chapter_id, rev_no, kind, variant, body, char_count, body_sha256, meta_json, created_at)
       VALUES (?, ?, 1, 'final', 1, ?, ?, ?, '{}', ?)`,
    );
    const updateFinalRev = db.prepare(`UPDATE chapters SET final_revision_id = ? WHERE id = ?`);
    const insertChunk = db.prepare(
      `INSERT INTO text_chunks (book_id, chapter_id, revision_id, seq, para_start, para_end, body)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = db.prepare(`INSERT INTO chunk_fts (rowid, tokens) VALUES (?, ?)`);

    for (const ch of fixture.chapters) {
      const chId = ids.next();
      const revId = ids.next();
      const body = normalizeBody(ch.body);
      const sha = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
      chapterIds.set(ch.seq, chId);
      revisionIds.set(ch.seq, revId);

      insertChapter.run(chId, bookId, unitId, ch.seq, ch.title, now, now, now);
      insertRevision.run(revId, chId, body, countChars(body), sha, now);
      updateFinalRev.run(revId, chId);

      const chunks = chunkNormalizedBody(body);
      for (const slice of chunks) {
        const res = insertChunk.run(bookId, chId, revId, ch.seq, slice.paraStart, slice.paraEnd, slice.body);
        const rowId = Number(res.lastInsertRowid);
        insertFts.run(rowId, toBigramText(slice.body));
      }
    }

    const insertEvent = db.prepare(
      `INSERT INTO ledger_events (
        id, book_id, chapter_id, revision_id, seq, ordinal, kind,
        subject_id, object_id, attribute, slot, op, value_text, value_num,
        proposition_id, holder_kind, stance, learned_by,
        thread_id, thread_action, rule_id, rule_action,
        truth_status, time_mode, story_day, expires_text,
        author_only, reader_knows_truth, subject_surface, object_surface,
        summary, author_note, evidence_quote, evidence_para,
        risk, risk_reasons_json, status, origin, created_at, decided_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, NULL, NULL,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        'medium', '[]', 'confirmed', ?, ?, ?
      )`,
    );
    const insertPart = db.prepare(
      `INSERT INTO event_participants (event_id, entity_id, role, surface_name) VALUES (?, ?, ?, '')`,
    );
    const insertEventPlotline = db.prepare(
      `INSERT INTO event_plotlines (event_id, plotline_id) VALUES (?, ?)`,
    );

    const seqOrdinals = new Map<number, number>();
    for (const ev of fixture.events) {
      const evId = ids.next();
      const ord = (seqOrdinals.get(ev.seq) ?? 0) + 1000;
      seqOrdinals.set(ev.seq, ord);

      const chId = ev.seq === 0 ? null : chapterIds.get(ev.seq) ?? null;
      const revId = ev.seq === 0 ? null : revisionIds.get(ev.seq) ?? null;
      const origin = ev.origin ?? (ev.seq === 0 ? 'setup' : 'extracted');

      insertEvent.run(
        evId,
        bookId,
        chId,
        revId,
        ev.seq,
        ord,
        ev.kind,
        ev.subject ? entityIds.get(ev.subject) ?? null : null,
        ev.object ? entityIds.get(ev.object) ?? null : null,
        ev.attribute ?? null,
        ev.slot ?? '',
        ev.op ?? 'set',
        ev.value_text ?? null,
        ev.value_num ?? null,
        ev.proposition ? propositionIds.get(ev.proposition) ?? null : null,
        ev.holder_kind ?? null,
        ev.stance ?? null,
        ev.learned_by ?? null,
        ev.thread ? threadIds.get(ev.thread) ?? null : null,
        ev.thread_action ?? null,
        ev.truth_status ?? 'fact',
        ev.time_mode ?? 'present',
        ev.story_day ?? null,
        ev.expires_text ?? '',
        ev.author_only ? 1 : 0,
        ev.reader_knows_truth === false ? 0 : 1,
        ev.subject_surface ?? '',
        ev.object_surface ?? '',
        ev.summary,
        ev.author_note ?? '',
        ev.quote ?? '',
        ev.para ?? null,
        origin,
        now,
        now,
      );

      for (const p of ev.participants ?? []) {
        const eid = entityIds.get(p);
        if (eid) insertPart.run(evId, eid, 'participant');
      }
      for (const w of ev.witnesses ?? []) {
        const eid = entityIds.get(w);
        if (eid) insertPart.run(evId, eid, 'witness');
      }
      if (ev.location) {
        const eid = entityIds.get(ev.location);
        if (eid) insertPart.run(evId, eid, 'location');
      }
      for (const plCode of ev.plotlines ?? []) {
        const plId = plotlineIds.get(plCode);
        if (plId) insertEventPlotline.run(evId, plId);
      }
    }

    // 使用 queries.sql 的 recompute_revealed 口径计算隐藏身份揭开章
    db.prepare(
      `UPDATE entity_aliases SET revealed_seq = (
        SELECT MIN(l.seq) FROM v_ledger l
        WHERE l.proposition_id = entity_aliases.proposition_id AND l.kind = 'knowledge'
          AND l.holder_kind = 'reader' AND l.stance = 'knows' AND l.truth_status = 'fact')
      WHERE book_id = ? AND is_secret = 1`,
    ).run(bookId);

    return {
      bookId,
      volumeId,
      unitId,
      chapterIds,
      entityIds,
      propositionIds,
      threadIds,
      plotlineIds,
    };
  });
}
