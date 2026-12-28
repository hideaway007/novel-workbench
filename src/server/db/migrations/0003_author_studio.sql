-- 书架管理独立于写作状态。移入回收站不删除章节、索引或记忆。
CREATE TABLE shelf_folders(name TEXT PRIMARY KEY);
ALTER TABLE books ADD COLUMN shelf_folder TEXT NOT NULL DEFAULT '';
ALTER TABLE books ADD COLUMN shelf_pin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE books ADD COLUMN shelf_archive INTEGER NOT NULL DEFAULT 0;
ALTER TABLE books ADD COLUMN trashed_at TEXT;
ALTER TABLE books ADD COLUMN last_chapter TEXT;
ALTER TABLE books ADD COLUMN opened_at TEXT;
CREATE TABLE import_batches(
  id TEXT PRIMARY KEY,book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  first_seq INTEGER NOT NULL,amount INTEGER NOT NULL,created_at TEXT NOT NULL
);
-- 作者批注和校订概要不写入事实账本，概要绑定当时的工作稿版本或定稿。
ALTER TABLE chapters ADD COLUMN author_flag TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN author_color TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN author_note TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN author_digest TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN digest_anchor TEXT;
ALTER TABLE chapters ADD COLUMN manuscript_origin TEXT NOT NULL DEFAULT '';
ALTER TABLE volumes ADD COLUMN author_digest TEXT NOT NULL DEFAULT '';
CREATE TABLE revision_labels(
 revision_id TEXT PRIMARY KEY REFERENCES chapter_revisions(id) ON DELETE CASCADE,
 name TEXT NOT NULL DEFAULT '',starred INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE author_assets(
 id TEXT PRIMARY KEY,book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('pin','template','phrase','comment','entry','card')),
 name TEXT NOT NULL,value_json TEXT NOT NULL,updated_at TEXT NOT NULL
);
CREATE INDEX idx_author_assets ON author_assets(book_id,chapter_id,kind,updated_at);
CREATE TRIGGER trg_touch_book_after_edit AFTER UPDATE OF body ON chapter_workspaces
WHEN OLD.body<>NEW.body BEGIN
 UPDATE books SET updated_at=NEW.updated_at WHERE id=(SELECT book_id FROM chapters WHERE id=NEW.chapter_id);
 UPDATE chapters SET updated_at=NEW.updated_at WHERE id=NEW.chapter_id;
END;

