-- 旧账没有当时的单价，保留 NULL。不同角色、供应商或日期的调用分别计价。
ALTER TABLE llm_calls ADD COLUMN price_input_per_m REAL;
ALTER TABLE llm_calls ADD COLUMN price_output_per_m REAL;
ALTER TABLE llm_calls ADD COLUMN chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
CREATE INDEX idx_llm_calls_job ON llm_calls(job_id);
CREATE INDEX idx_llm_calls_book_chapter ON llm_calls(book_id,chapter_id);

-- 工作稿与聊天从不参与故事记忆检索。原始候选只写一次，手改稿独立保存。
CREATE TABLE writing_assists (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  source_revision_id TEXT UNIQUE REFERENCES chapter_revisions(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('continue','expand','rewrite','chat','draft')),
  instruction TEXT NOT NULL,
  request_json TEXT NOT NULL,
  context_json TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '',
  edited TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  applied TEXT,
  prior_revision_id TEXT REFERENCES chapter_revisions(id) ON DELETE SET NULL,
  applied_version INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_assists_book ON writing_assists(book_id,created_at DESC);
CREATE INDEX idx_assists_thread ON writing_assists(chapter_id,thread_id,created_at);
CREATE UNIQUE INDEX idx_single_assist_job ON writing_assists(job_id) WHERE mode <> 'draft';

-- 旧整章稿也能在历史中找回。只索引能对应到本章任务的稿件，正文依旧只存于不可变版本。
CREATE VIEW generated_drafts AS
  SELECT 'draft-'||r.id AS id, j.book_id, r.chapter_id, j.id AS job_id, r.id AS source_revision_id,
    j.id AS thread_id, 'draft' AS mode,
    CASE WHEN j.type='expand_chapter' THEN '整章补足' ELSE '按细纲写作 · 第 '||r.variant||' 稿' END AS instruction,
    '{}' AS request_json, '{}' AS context_json, r.created_at
  FROM chapter_revisions r JOIN jobs j ON j.chapter_id=r.chapter_id AND
    j.id=CASE WHEN json_valid(r.meta_json) THEN json_extract(r.meta_json,'$.jobId') END
  JOIN chapters c ON c.id=r.chapter_id AND c.book_id=j.book_id
  WHERE r.kind='draft' AND j.type IN ('draft_chapter','expand_chapter');
INSERT INTO writing_assists
  (id,book_id,chapter_id,job_id,source_revision_id,thread_id,mode,instruction,request_json,context_json,created_at)
  SELECT * FROM generated_drafts;
CREATE TRIGGER trg_archive_draft AFTER INSERT ON chapter_revisions WHEN NEW.kind='draft'
BEGIN
  INSERT INTO writing_assists
    (id,book_id,chapter_id,job_id,source_revision_id,thread_id,mode,instruction,request_json,context_json,created_at)
    SELECT * FROM generated_drafts WHERE source_revision_id=NEW.id;
END;

CREATE TABLE writing_notes (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_writing_notes_book ON writing_notes(book_id,created_at DESC);

CREATE VIEW writing_usage AS
  SELECT l.*, j.type AS task, c.seq, c.title,
    CASE WHEN j.type IN ('draft_chapter','expand_chapter') THEN 'draft' ELSE a.mode END AS mode,
    CASE WHEN l.price_input_per_m >= 0 AND l.price_output_per_m >= 0
               AND l.input_tokens IS NOT NULL AND l.output_tokens IS NOT NULL
               AND (l.input_tokens > 0 OR l.output_tokens > 0)
         THEN (l.input_tokens * l.price_input_per_m + l.output_tokens * l.price_output_per_m) / 1000000.0
    END AS estimated_cost
  FROM llm_calls l
  LEFT JOIN jobs j ON j.id = l.job_id
  LEFT JOIN chapters c ON c.id = COALESCE(l.chapter_id, j.chapter_id)
  LEFT JOIN writing_assists a ON a.job_id = l.job_id AND a.mode <> 'draft';

-- 保留已通过精读筛选的衔接材料，按当时的细纲和章节位置复用。
CREATE TABLE writing_preparations (
  chapter_id TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
  outline_id TEXT NOT NULL REFERENCES outline_proposals(id) ON DELETE CASCADE,
  as_of_seq INTEGER NOT NULL,
  dependencies_json TEXT NOT NULL
);
