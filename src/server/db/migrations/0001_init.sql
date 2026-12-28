-- AI 长篇网文工作台 · 数据库结构（SQLite，第一版迁移 0001）
-- 用法：每个连接先执行 PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
--      建库时执行一次 PRAGMA journal_mode = WAL;
-- 约定：
--   id          TEXT，ULID，程序生成
--   code        给模型看的短编号，书内唯一（E1 人物等实体、P1 命题、F1 线索、L1 剧情线、R1 规则）
--   seq         全书章节序号，从 1 开始；0 表示“开书设定”
--   时间        TEXT，ISO 8601 UTC
--   *_json      TEXT，合法 JSON，读写时用 contracts.ts 里的 schema 校验
--   布尔        INTEGER 0/1

------------------------------------------------------------------ 一、书与大纲

CREATE TABLE books (
  id               TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  genre            TEXT NOT NULL DEFAULT '',
  audience         TEXT NOT NULL DEFAULT '',
  synopsis         TEXT NOT NULL DEFAULT '',            -- 可公开的简介，不含真相；提示词中的 premise_public
  concept_json     TEXT NOT NULL DEFAULT '{}',          -- 选定的立项方向 + 作者的 avoid、scale，仅作者视图
  code_counters_json TEXT NOT NULL DEFAULT '{}',        -- {"E":12,"P":3,...}，只增不减，保证短编号不复用
  premise          TEXT NOT NULL DEFAULT '',            -- 作者视角的故事前提，可含真相
  selling_points_json TEXT NOT NULL DEFAULT '[]',
  protagonist_goal TEXT NOT NULL DEFAULT '',
  ending_direction TEXT NOT NULL DEFAULT '',            -- 作者真相，禁止进入写作视图
  style_guide      TEXT NOT NULL DEFAULT '',            -- 文风说明，进入写作视图
  settings_json    TEXT NOT NULL DEFAULT '{}',          -- 见 contracts.ts BookSettings
  setup_step       TEXT NOT NULL DEFAULT 'concept'
                   CHECK (setup_step IN ('concept','world','style','outline','done')),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE volumes (
  id           TEXT PRIMARY KEY,
  book_id      TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  idx          INTEGER NOT NULL,
  title        TEXT NOT NULL,
  goal         TEXT NOT NULL DEFAULT '',
  gain_loss    TEXT NOT NULL DEFAULT '',                -- 本卷主角得到什么、失去什么
  end_state    TEXT NOT NULL DEFAULT '',
  outline      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','done')),
  UNIQUE (book_id, idx)
);

CREATE TABLE units (                                    -- 剧情单元，约 10～20 章
  id           TEXT PRIMARY KEY,
  book_id      TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  volume_id    TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  idx          INTEGER NOT NULL,                        -- 全书连续编号
  title        TEXT NOT NULL,
  goal         TEXT NOT NULL DEFAULT '',
  obstacle     TEXT NOT NULL DEFAULT '',
  climax       TEXT NOT NULL DEFAULT '',
  outcome      TEXT NOT NULL DEFAULT '',
  payoff_plan_json      TEXT NOT NULL DEFAULT '[]',
  plant_threads_json    TEXT NOT NULL DEFAULT '[]',
  resolve_threads_json  TEXT NOT NULL DEFAULT '[]',
  est_chapters INTEGER NOT NULL DEFAULT 12,
  status       TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','done')),
  UNIQUE (book_id, idx)
);

CREATE TABLE chapters (
  id                  TEXT PRIMARY KEY,
  book_id             TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  unit_id             TEXT NOT NULL REFERENCES units(id),
  seq                 INTEGER NOT NULL CHECK (seq >= 1),
  title               TEXT NOT NULL DEFAULT '',
  beat                TEXT NOT NULL DEFAULT '',         -- 一句话：发生什么、改变什么
  is_key              INTEGER NOT NULL DEFAULT 0,       -- 关键章：可多稿、可全书精读
  target_chars        INTEGER NOT NULL DEFAULT 3000,
  status              TEXT NOT NULL DEFAULT 'planned' CHECK (status IN (
                        'planned','outline_ready','outline_confirmed','questions_pending',
                        'ready_to_write','in_review','finalized','facts_review','committed')),
  planning_notes_json TEXT NOT NULL DEFAULT '{}',       -- contracts.ts PlanningNotes（旧账提醒等）
  extraction_report_json TEXT NOT NULL DEFAULT '{}',    -- contracts.ts ExtractionReport
  confirmed_outline_id TEXT REFERENCES outline_proposals(id),
  final_revision_id   TEXT REFERENCES chapter_revisions(id),
  committed_at        TEXT,
  published_at        TEXT,                             -- 非空 = 已发布，正文锁定
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE (book_id, seq)
);

CREATE TABLE outline_proposals (
  id            TEXT PRIMARY KEY,
  chapter_id    TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  batch_no      INTEGER NOT NULL,
  angle         TEXT NOT NULL CHECK (angle IN ('desire','cost','information_gap','author','mixed')),
  cliches_json  TEXT NOT NULL DEFAULT '[]',             -- 本批先排除的最容易猜到的走向
  pitch         TEXT NOT NULL DEFAULT '',
  contract_json TEXT NOT NULL,                          -- contracts.ts ChapterContract
  review_json   TEXT NOT NULL DEFAULT '{}',             -- 复查提醒，LlmProposalReview 中与本方案有关的部分
  source        TEXT NOT NULL CHECK (source IN ('ai','author','mixed')),
  status        TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','chosen','discarded')),
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_proposals_chapter ON outline_proposals(chapter_id, batch_no);

------------------------------------------------------------------ 二、正文版本

CREATE TABLE chapter_revisions (                        -- 只增不改
  id           TEXT PRIMARY KEY,
  chapter_id   TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  rev_no       INTEGER NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('draft','autofix','author','final')),
  variant      INTEGER NOT NULL DEFAULT 1,              -- 多稿时的第几稿
  parent_id    TEXT REFERENCES chapter_revisions(id),
  body         TEXT NOT NULL,                           -- 规范化后的纯文本，见设计文档 5.2
  char_count   INTEGER NOT NULL,
  body_sha256  TEXT NOT NULL,
  meta_json    TEXT NOT NULL DEFAULT '{}',              -- 场景边界、生成参数
  created_at   TEXT NOT NULL,
  UNIQUE (chapter_id, rev_no)
);
CREATE TRIGGER trg_revisions_immutable BEFORE UPDATE ON chapter_revisions
BEGIN SELECT RAISE(ABORT, 'chapter_revisions is append-only'); END;

CREATE TABLE chapter_workspaces (                       -- 作者正在编辑的稿子，自动保存
  chapter_id        TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
  base_revision_id  TEXT NOT NULL REFERENCES chapter_revisions(id),
  body              TEXT NOT NULL,
  version           INTEGER NOT NULL DEFAULT 1,         -- 乐观锁，每次保存 +1
  updated_at        TEXT NOT NULL
);

CREATE TABLE scene_drafts (                             -- 写作任务的中间产物，用于断点续写
  id           TEXT PRIMARY KEY,
  job_id       TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  chapter_id   TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  variant      INTEGER NOT NULL DEFAULT 1,
  scene_idx    INTEGER NOT NULL,
  body         TEXT NOT NULL,
  char_count   INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  UNIQUE (job_id, variant, scene_idx)
);

------------------------------------------------------------------ 三、故事记忆：名录

CREATE TABLE entities (
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('character','location','item','faction','skill','other')),
  name          TEXT NOT NULL,
  tier          TEXT NOT NULL DEFAULT 'secondary' CHECK (tier IN ('core','important','secondary','minor')),
  description   TEXT NOT NULL DEFAULT '',               -- 一句话公开描述，不得暗示真相
  profile_json  TEXT NOT NULL DEFAULT '{}',             -- 人物见 contracts.ts CharacterProfile
  secret_notes  TEXT NOT NULL DEFAULT '',               -- 作者真相，禁止进入写作视图
  first_seq     INTEGER,                                -- 首次在正文出场
  created_seq   INTEGER NOT NULL DEFAULT 0,             -- 由哪章建立；0 = 开书设定
  merged_into   TEXT REFERENCES entities(id),           -- 合并后指向保留的实体
  is_provisional INTEGER NOT NULL DEFAULT 0,             -- 1 = 随待确认的变化一起暂存，入库时转正或删除
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (book_id, code)
);
CREATE INDEX idx_entities_book_name ON entities(book_id, name);

CREATE TABLE entity_aliases (
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  entity_id     TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  alias         TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'name' CHECK (kind IN ('name','title','nickname','disguise')),
  is_secret     INTEGER NOT NULL DEFAULT 0,             -- 1 = “这个称呼就是他”还没向读者揭开
  proposition_id TEXT REFERENCES propositions(id),      -- is_secret=1 时必填：读者知道这个命题 = 身份揭开
  revealed_seq  INTEGER,                                -- 在哪章揭开；NULL = 尚未。由账本重新计算得出，不手工设置
  CHECK (is_secret = 0 OR proposition_id IS NOT NULL),
  UNIQUE (book_id, alias, entity_id)
);
CREATE INDEX idx_aliases_lookup ON entity_aliases(book_id, alias);

CREATE TABLE attribute_defs (                           -- 状态字段登记表；内置行 book_id 为 NULL
  id            TEXT PRIMARY KEY,
  book_id       TEXT REFERENCES books(id) ON DELETE CASCADE,
  key           TEXT NOT NULL,
  label         TEXT NOT NULL,
  applies_to_json TEXT NOT NULL,                        -- ["character"]
  uses_slot     INTEGER NOT NULL DEFAULT 0,             -- 1 = 可同时有多条，用 slot 区分
  default_risk  TEXT NOT NULL DEFAULT 'medium' CHECK (default_risk IN ('low','medium','high')),
  guidance      TEXT NOT NULL DEFAULT ''                -- 给提取模型的说明
);
CREATE UNIQUE INDEX idx_attribute_key ON attribute_defs(COALESCE(book_id,''), key);

CREATE TABLE power_levels (                             -- 境界/等级顺序，用来发现倒退
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  system        TEXT NOT NULL DEFAULT 'default',
  rank          INTEGER NOT NULL,
  name          TEXT NOT NULL,
  meaning       TEXT NOT NULL DEFAULT '',               -- 能做到什么、做不到什么
  aliases_json  TEXT NOT NULL DEFAULT '[]',
  UNIQUE (book_id, system, rank),
  UNIQUE (book_id, system, name)
);

CREATE TABLE world_rules (
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'other',
  text          TEXT NOT NULL,                          -- 最初的表述；后来的修改在账本中，见 queries.sql rules
  boundary      TEXT NOT NULL DEFAULT '',               -- 什么情况算违反
  cost          TEXT NOT NULL DEFAULT '',               -- 使用代价
  author_only   INTEGER NOT NULL DEFAULT 0,
  is_provisional INTEGER NOT NULL DEFAULT 0,             -- 1 = 随待确认的变化一起暂存，入库时转正或删除
  created_seq   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (book_id, code)
);

CREATE TABLE propositions (                             -- “可以被知道的一件事”，用于知情范围
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  text          TEXT NOT NULL,                          -- 完整陈述句
  truth         TEXT NOT NULL CHECK (truth IN ('true','false','unknown')),
  is_secret     INTEGER NOT NULL DEFAULT 0,             -- 1 = 需要主动提醒“谁还不知道”
  topic_entity_ids_json TEXT NOT NULL DEFAULT '[]',
  is_provisional INTEGER NOT NULL DEFAULT 0,             -- 1 = 随待确认的变化一起暂存，入库时转正或删除
  created_seq   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (book_id, code)
);

CREATE TABLE plotlines (                                -- 把零散事件串起来的剧情线
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  title         TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('goal','conflict','relationship','mystery','growth')),
  description   TEXT NOT NULL DEFAULT '',               -- 可公开的描述
  secret_notes  TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','done')),
  created_seq   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (book_id, code)
);

CREATE TABLE threads (                                  -- 伏笔账本
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('foreshadow','promise','question','appointment','debt','subplot')),
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',               -- 读者目前能看到的样子
  secret_answer TEXT NOT NULL DEFAULT '',               -- 谜底，禁止进入写作视图
  importance    INTEGER NOT NULL DEFAULT 2 CHECK (importance BETWEEN 1 AND 3),  -- 3 最重要
  plant_volume_idx   INTEGER,                           -- 开书时只知道卷；分章后由作者或程序换算成章
  resolve_volume_idx INTEGER,
  due_from_seq  INTEGER,
  due_to_seq    INTEGER,
  plotline_id   TEXT REFERENCES plotlines(id),
  is_provisional INTEGER NOT NULL DEFAULT 0,             -- 1 = 随待确认的变化一起暂存，入库时转正或删除
  created_seq   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (book_id, code)
);
-- 线索的开/收状态不存字段，由 ledger_events 中 kind='thread' 的最后一条推出。

------------------------------------------------------------------ 四、故事记忆：变化账本

CREATE TABLE ledger_events (
  id               TEXT PRIMARY KEY,
  book_id          TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id       TEXT REFERENCES chapters(id),        -- seq=0 时为 NULL
  revision_id      TEXT REFERENCES chapter_revisions(id),
  seq              INTEGER NOT NULL CHECK (seq >= 0),
  ordinal          INTEGER NOT NULL,                    -- 同一章内的先后
  kind             TEXT NOT NULL CHECK (kind IN ('state','resource','relation','knowledge','thread','rule','event')),

  subject_id       TEXT REFERENCES entities(id),        -- 谁/什么发生变化；knowledge 时是知情者
  object_id        TEXT REFERENCES entities(id),        -- relation 的对方；state 值为实体时也填
  attribute        TEXT,                                -- state/relation 的字段名
  slot             TEXT NOT NULL DEFAULT '',            -- 同字段多条时的区分，如 injury 的“左臂”
  op               TEXT NOT NULL DEFAULT 'set' CHECK (op IN ('set','clear','delta')),
  value_text       TEXT,                                -- kind='rule' 时存修改后的规则或例外的文字
  value_num        REAL,

  proposition_id   TEXT REFERENCES propositions(id),
  holder_kind      TEXT CHECK (holder_kind IN ('character','reader')),
  stance           TEXT CHECK (stance IN ('knows','suspects','believes_false','forgot')),
  learned_by       TEXT CHECK (learned_by IN ('witnessed','told','inferred','other')),

  thread_id        TEXT REFERENCES threads(id),
  thread_action    TEXT CHECK (thread_action IN ('plant','advance','mislead','resolve','abandon')),
  rule_id          TEXT REFERENCES world_rules(id),
  rule_action      TEXT CHECK (rule_action IN ('add','amend','exception')),

  truth_status     TEXT NOT NULL DEFAULT 'fact'
                   CHECK (truth_status IN ('fact','claim','rumor','lie','dream','uncertain')),
  time_mode        TEXT NOT NULL DEFAULT 'present'
                   CHECK (time_mode IN ('present','past','future','unreal')),
  story_day        INTEGER,                             -- 故事第几天；不知道就 NULL，禁止猜
  story_time_text  TEXT NOT NULL DEFAULT '',
  expires_text     TEXT NOT NULL DEFAULT '',            -- “三日后解”
  expires_story_day INTEGER,

  author_only      INTEGER NOT NULL DEFAULT 0,          -- 1 = 正文还没告诉读者
  reader_knows_truth INTEGER NOT NULL DEFAULT 1,        -- 0 = 这是谎言/误会，但读者此时还不知道
  subject_surface  TEXT NOT NULL DEFAULT '',            -- 正文对主语的称呼，如“黑袍人”；用本名时留空
  object_surface   TEXT NOT NULL DEFAULT '',            -- 正文对宾语的称呼
  summary          TEXT NOT NULL,                       -- 一句话，只写读者此时能看到的样子
  author_note      TEXT NOT NULL DEFAULT '',            -- 真相说明，仅作者视图
  evidence_quote   TEXT NOT NULL DEFAULT '',            -- 原文逐字片段；origin=setup/author 可空
  evidence_para    INTEGER,                             -- 段号，从 1 开始

  risk             TEXT NOT NULL DEFAULT 'medium' CHECK (risk IN ('low','medium','high')),
  risk_reasons_json TEXT NOT NULL DEFAULT '[]',
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','confirmed','rejected','superseded')),
  origin           TEXT NOT NULL CHECK (origin IN ('setup','extracted','author','backfill')),
  supersedes_id    TEXT REFERENCES ledger_events(id),
  created_at       TEXT NOT NULL,
  decided_at       TEXT,

  CHECK (seq = 0 OR chapter_id IS NOT NULL),
  CHECK (kind NOT IN ('state','resource') OR (subject_id IS NOT NULL AND attribute IS NOT NULL)),
  CHECK (kind <> 'relation'  OR (subject_id IS NOT NULL AND object_id IS NOT NULL AND attribute IS NOT NULL)),
  CHECK (kind <> 'knowledge' OR (proposition_id IS NOT NULL AND holder_kind IS NOT NULL AND stance IS NOT NULL
                                 AND (holder_kind = 'reader' OR subject_id IS NOT NULL))),
  CHECK (kind <> 'thread'    OR (thread_id IS NOT NULL AND thread_action IS NOT NULL)),
  CHECK (kind <> 'rule'      OR (rule_id IS NOT NULL AND rule_action IS NOT NULL)),
  CHECK (op <> 'delta'       OR (kind = 'resource' AND value_num IS NOT NULL)),
  CHECK (origin NOT IN ('extracted','backfill') OR evidence_quote <> '')
);
CREATE INDEX idx_ledger_state     ON ledger_events(book_id, kind, subject_id, attribute, slot, seq, ordinal);
CREATE INDEX idx_ledger_object    ON ledger_events(book_id, object_id, seq);
CREATE INDEX idx_ledger_chapter   ON ledger_events(chapter_id, status);
CREATE INDEX idx_ledger_thread    ON ledger_events(thread_id, seq, ordinal) WHERE thread_id IS NOT NULL;
CREATE INDEX idx_ledger_knowledge ON ledger_events(proposition_id, subject_id, seq, ordinal) WHERE proposition_id IS NOT NULL;

-- 内容不可改，只能改状态。更正 = 新增一条并把旧的标为 superseded。
-- 待确认（pending）的条目允许作者直接修改内容。
-- 只有 status、supersedes_id、decided_at、risk、risk_reasons_json 不在此列。
CREATE TRIGGER trg_ledger_immutable BEFORE UPDATE OF
  book_id, chapter_id, revision_id, seq, ordinal, kind, subject_id, object_id, attribute, slot, op,
  value_text, value_num, proposition_id, holder_kind, stance, learned_by, thread_id, thread_action, rule_id,
  rule_action, truth_status, time_mode, story_day, story_time_text, expires_text, expires_story_day,
  author_only, reader_knows_truth, subject_surface, object_surface, summary, author_note,
  evidence_quote, evidence_para, origin, created_at
ON ledger_events WHEN OLD.status <> 'pending'
BEGIN SELECT RAISE(ABORT, 'confirmed ledger events are immutable'); END;

-- 已确认的变化，并把被合并的实体换成保留的实体。所有查询都读这个视图，不直接读表。
-- 实体被合并时，旧实体的名字当作当时的称呼（合并后仍可能需要保密）。
CREATE VIEW v_ledger AS
SELECT l.*,
       COALESCE(es.merged_into, l.subject_id) AS subject_key,
       COALESCE(eo.merged_into, l.object_id)  AS object_key,
       CASE WHEN l.subject_surface <> '' THEN l.subject_surface
            WHEN es.merged_into IS NOT NULL THEN es.name ELSE '' END AS subject_called,
       CASE WHEN l.object_surface <> '' THEN l.object_surface
            WHEN eo.merged_into IS NOT NULL THEN eo.name ELSE '' END AS object_called
FROM ledger_events l
LEFT JOIN entities es ON es.id = l.subject_id
LEFT JOIN entities eo ON eo.id = l.object_id
WHERE l.status = 'confirmed';

CREATE TABLE event_plotlines (
  event_id     TEXT NOT NULL REFERENCES ledger_events(id) ON DELETE CASCADE,
  plotline_id  TEXT NOT NULL REFERENCES plotlines(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, plotline_id)
);

CREATE TABLE event_participants (                       -- kind='event' 的参与者与在场者
  event_id     TEXT NOT NULL REFERENCES ledger_events(id) ON DELETE CASCADE,
  entity_id    TEXT NOT NULL REFERENCES entities(id),
  role         TEXT NOT NULL DEFAULT 'participant' CHECK (role IN ('participant','witness','location','item')),
  surface_name TEXT NOT NULL DEFAULT '',                -- 正文对他的称呼；用本名时留空
  PRIMARY KEY (event_id, entity_id, role)
);
CREATE INDEX idx_participants_entity ON event_participants(entity_id);

CREATE TABLE chapter_digests (                          -- 每章摘要与节奏标签
  chapter_id        TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
  revision_id       TEXT NOT NULL REFERENCES chapter_revisions(id),
  seq               INTEGER NOT NULL,
  digest_json       TEXT NOT NULL,                      -- contracts.ts ChapterDigest
  created_at        TEXT NOT NULL
);

------------------------------------------------------------------ 五、检索

CREATE TABLE text_chunks (                              -- 只收录已入库章节的定稿
  id           INTEGER PRIMARY KEY,                     -- 用整数，作为全文索引的 rowid
  book_id      TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id   TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  revision_id  TEXT NOT NULL REFERENCES chapter_revisions(id),
  seq          INTEGER NOT NULL,
  para_start   INTEGER NOT NULL,
  para_end     INTEGER NOT NULL,
  body         TEXT NOT NULL
);
CREATE INDEX idx_chunks_book_seq ON text_chunks(book_id, seq);

-- tokens 存双字切分后的文本（见设计文档 7.2）。SQLite 自带 trigram 搜不到两字词，禁止使用。
CREATE VIRTUAL TABLE chunk_fts USING fts5(tokens, tokenize = 'unicode61');

CREATE TABLE chunk_embeddings (
  chunk_id     INTEGER NOT NULL REFERENCES text_chunks(id) ON DELETE CASCADE,
  model        TEXT NOT NULL,
  dims         INTEGER NOT NULL,
  vector       BLOB NOT NULL,                           -- Float32Array，小端，已归一化
  PRIMARY KEY (chunk_id, model)
);

CREATE TABLE wiki_sections (                            -- 每页按卷分节；旧卷的节冻结
  id           TEXT PRIMARY KEY,
  book_id      TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page_kind    TEXT NOT NULL CHECK (page_kind IN ('entity','relationship','plotline')),
  page_key     TEXT NOT NULL,                           -- 实体 id；"idA|idB"（按 id 排序）；剧情线 id
  view         TEXT NOT NULL CHECK (view IN ('author','writer')),
  volume_id    TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  seq_from     INTEGER NOT NULL,
  seq_to       INTEGER NOT NULL,
  body_md      TEXT NOT NULL,
  input_hash   TEXT NOT NULL,                           -- 输入事件集合 + 提示词版本的哈希
  is_stale     INTEGER NOT NULL DEFAULT 0,
  built_at     TEXT NOT NULL,
  UNIQUE (page_kind, page_key, view, volume_id)
);

------------------------------------------------------------------ 六、每章流程的记录

CREATE TABLE context_packets (                          -- 每次给模型的材料，留档可查
  id             TEXT PRIMARY KEY,
  chapter_id     TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  purpose        TEXT NOT NULL CHECK (purpose IN ('planner','writer','checker')),
  as_of_seq      INTEGER NOT NULL,
  rendered       TEXT NOT NULL,
  est_tokens     INTEGER NOT NULL,
  dropped_json   TEXT NOT NULL DEFAULT '[]',            -- 因超预算被舍弃的条目
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_packets_chapter ON context_packets(chapter_id, purpose, created_at);

CREATE TABLE context_items (
  packet_id      TEXT NOT NULL REFERENCES context_packets(id) ON DELETE CASCADE,
  ord            INTEGER NOT NULL,                      -- 对应材料里的编号 [S1] [S2] …
  section        TEXT NOT NULL,
  source_type    TEXT NOT NULL CHECK (source_type IN
                 ('event','chunk','digest','wiki','thread','rule','proposition','entity','outline','sample','preference','answer','revision')),
  source_id      TEXT NOT NULL,
  body           TEXT NOT NULL,
  reason         TEXT NOT NULL DEFAULT '',              -- 为什么放进来，界面上展示
  PRIMARY KEY (packet_id, ord)
);
CREATE INDEX idx_context_source ON context_items(source_type, source_id);

CREATE TABLE questions (                                -- 需要作者回答的问题
  id             TEXT PRIMARY KEY,
  chapter_id     TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  source         TEXT NOT NULL CHECK (source IN ('prepare','draft_marker')),
  revision_id    TEXT REFERENCES chapter_revisions(id), -- 以下三项仅 draft_marker 使用
  para           INTEGER,
  marker_text    TEXT NOT NULL DEFAULT '',              -- 标记原文，用来在工作区重新定位
  question       TEXT NOT NULL,
  why            TEXT NOT NULL DEFAULT '',
  options_json   TEXT NOT NULL DEFAULT '[]',
  is_blocking    INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','dismissed','stale')),
  answer         TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_questions_chapter ON questions(chapter_id, status);

CREATE TABLE claims (                                   -- 正文中涉及前文的说法及核对结果
  id             TEXT PRIMARY KEY,
  chapter_id     TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  revision_id    TEXT NOT NULL REFERENCES chapter_revisions(id),
  text           TEXT NOT NULL,
  quote          TEXT NOT NULL,
  para           INTEGER NOT NULL,
  verdict        TEXT NOT NULL CHECK (verdict IN ('supported','contradicted','not_found')),
  explanation    TEXT NOT NULL DEFAULT '',
  evidence_json  TEXT NOT NULL DEFAULT '[]',            -- contracts.ts EvidenceRef[]
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_claims_revision ON claims(revision_id);

CREATE TABLE check_runs (                               -- 每项检查是否真的跑成功
  id             TEXT PRIMARY KEY,
  chapter_id     TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  revision_id    TEXT NOT NULL REFERENCES chapter_revisions(id),
  job_id         TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  check_id       TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('succeeded','failed','skipped')),
  error_code     TEXT,
  error_message  TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_check_runs_chapter ON check_runs(chapter_id, check_id, created_at);

CREATE TABLE findings (                                 -- 所有检查发现的问题
  id             TEXT PRIMARY KEY,
  chapter_id     TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  revision_id    TEXT NOT NULL REFERENCES chapter_revisions(id),
  check_id       TEXT NOT NULL,                         -- 见设计文档 9.1
  category       TEXT NOT NULL,
  severity       TEXT NOT NULL CHECK (severity IN ('blocker','warning','info')),
  message        TEXT NOT NULL,
  quote          TEXT NOT NULL DEFAULT '',
  para           INTEGER,
  evidence_json  TEXT NOT NULL DEFAULT '[]',
  suggestion     TEXT NOT NULL DEFAULT '',
  autofixable    INTEGER NOT NULL DEFAULT 0,
  claim_id       TEXT REFERENCES claims(id),
  status         TEXT NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open','fixed','ignored','accepted_new','intentional','stale')),
  resolution_note TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_findings_chapter ON findings(chapter_id, status);

------------------------------------------------------------------ 七、文风与偏好

CREATE TABLE style_samples (
  id             TEXT PRIMARY KEY,
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('narration','dialogue','action','emotion','humor')),
  entity_id      TEXT REFERENCES entities(id),          -- 对白样例属于哪个人物
  body           TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('author','approved_ai','final_chapter')),
  is_active      INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL
);

CREATE TABLE preferences (
  id             TEXT PRIMARY KEY,
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  category       TEXT NOT NULL CHECK (category IN ('wording','sentence','dialogue','pacing','description','content','other')),
  rule           TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','active','rejected','retired')),
  source         TEXT NOT NULL CHECK (source IN ('learned','author')),
  support_chapters_json TEXT NOT NULL DEFAULT '[]',     -- 支持它的章节 seq
  examples_json  TEXT NOT NULL DEFAULT '[]',            -- [{before, after, seq}]
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE health_reports (
  id             TEXT PRIMARY KEY,
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  scope          TEXT NOT NULL CHECK (scope IN ('unit','volume')),
  scope_id       TEXT NOT NULL,
  seq_from       INTEGER NOT NULL,
  seq_to         INTEGER NOT NULL,
  metrics_json   TEXT NOT NULL,
  audit_json     TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

------------------------------------------------------------------ 八、任务与系统

CREATE TABLE jobs (
  id             TEXT PRIMARY KEY,
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id     TEXT REFERENCES chapters(id) ON DELETE CASCADE,
  type           TEXT NOT NULL,                         -- 见设计文档 10.1
  params_json    TEXT NOT NULL DEFAULT '{}',
  status         TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','interrupted')),
  progress_json  TEXT NOT NULL DEFAULT '{}',
  error_code     TEXT,
  error_message  TEXT,
  created_at     TEXT NOT NULL,
  started_at     TEXT,
  finished_at    TEXT
);
CREATE INDEX idx_jobs_status ON jobs(status, created_at);
-- 同一本书同一时间只允许一个改动正文或账本的任务（下列后台任务除外）
CREATE UNIQUE INDEX idx_jobs_one_active ON jobs(book_id)
  WHERE status IN ('queued','running') AND type NOT IN ('rebuild_wiki','health_check','post_commit');

CREATE TABLE job_steps (                                -- 已完成步骤的结果，重启后跳过
  job_id         TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  step_key       TEXT NOT NULL,
  input_hash     TEXT NOT NULL,
  output_json    TEXT NOT NULL,
  finished_at    TEXT NOT NULL,
  PRIMARY KEY (job_id, step_key)
);

CREATE TABLE llm_calls (
  id             TEXT PRIMARY KEY,
  job_id         TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  book_id        TEXT REFERENCES books(id) ON DELETE CASCADE,
  role           TEXT NOT NULL,
  prompt_id      TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  input_tokens   INTEGER,
  cached_tokens  INTEGER,
  output_tokens  INTEGER,
  duration_ms    INTEGER,
  status         TEXT NOT NULL CHECK (status IN ('ok','repaired','failed','cancelled')),
  error_code     TEXT,
  request_text   TEXT,                                  -- 只保留最近 N 条，见设计文档 11.6
  response_text  TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_llm_calls_book ON llm_calls(book_id, created_at);

CREATE TABLE edit_history (                             -- 大纲、设定等手工修改的撤销记录
  id             TEXT PRIMARY KEY,
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  table_name     TEXT NOT NULL,
  row_id         TEXT NOT NULL,
  before_json    TEXT,
  after_json     TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_edit_history_row ON edit_history(table_name, row_id, created_at);

CREATE TABLE app_settings (
  key            TEXT PRIMARY KEY,
  value_json     TEXT NOT NULL
);

------------------------------------------------------------------ 九、内置数据

INSERT INTO attribute_defs (id, book_id, key, label, applies_to_json, uses_slot, default_risk, guidance) VALUES
 ('attr_alive',     NULL, 'alive',     '生死',   '["character"]', 0, 'high',   '只在明确死亡或复活时记录；取值 alive / dead'),
 ('attr_realm',     NULL, 'realm',     '境界',   '["character"]', 0, 'medium', '取值必须是境界表中的名称'),
 ('attr_injury',    NULL, 'injury',    '伤病',   '["character"]', 1, 'medium', 'slot 写部位或病名；痊愈时 op=clear'),
 ('attr_condition', NULL, 'condition', '临时状态','["character"]', 1, 'medium', '中毒、易容、封印等；有期限时填写 expires_text'),
 ('attr_location',  NULL, 'location',  '所在地', '["character","item"]', 0, 'low', '本章结束时所在地点；object 填地点实体'),
 ('attr_holder',    NULL, 'holder',    '持有者', '["item"]', 0, 'medium', '重要物品现在在谁手里；object 填人物实体'),
 ('attr_item_state',NULL, 'item_state','物品状态','["item"]', 0, 'medium', '完好、损坏、耗尽、认主等'),
 ('attr_skill',     NULL, 'skill',     '技能',   '["character"]', 1, 'medium', 'slot 写功法或技能名，value 写掌握程度'),
 ('attr_identity',  NULL, 'identity',  '公开身份','["character"]', 1, 'medium', '职位、头衔、公开身份；卸任时 op=clear'),
 ('attr_faction',   NULL, 'faction',   '所属势力','["character"]', 0, 'medium', 'object 填势力实体'),
 ('attr_goal',      NULL, 'goal',      '当前目标','["character","faction"]', 0, 'low', '驱动后续行动的目标改变时才记录'),
 ('attr_appearance',NULL, 'appearance','外貌特征','["character"]', 1, 'low', '会被后文提到的固定特征，如断指、疤痕'),
 ('attr_age',       NULL, 'age',       '年龄',   '["character"]', 0, 'low', '正文明确给出时才记录，value_num 填岁数'),
 ('attr_amount',    NULL, 'amount',    '数量',   '["character","faction"]', 1, 'low', 'kind=resource 专用；slot 写货币或资源名');
