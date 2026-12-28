-- 资料库人机协作区与正式故事账本隔离。本书资料随书删除，跨书资料须明确另存。
CREATE TABLE creator_documents(
  owner TEXT NOT NULL, book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  doc_key TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, raw TEXT NOT NULL, updated TEXT NOT NULL,
  PRIMARY KEY (owner, doc_key),
  CHECK ((owner='global' AND book_id IS NULL) OR (book_id IS NOT NULL AND owner=book_id))
);
CREATE INDEX creator_documents_book ON creator_documents(book_id);
CREATE TABLE creator_runs(
  run_key TEXT NOT NULL,owner TEXT NOT NULL,book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  title TEXT NOT NULL,prompt TEXT NOT NULL,role TEXT NOT NULL,model TEXT NOT NULL,created TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',state TEXT NOT NULL CHECK(state IN('running','error','ready')),
  PRIMARY KEY (owner,run_key)
);
CREATE INDEX creator_runs_book ON creator_runs(book_id,created);


CREATE TABLE media_events(
  event_key TEXT PRIMARY KEY, owner TEXT NOT NULL,book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  label TEXT NOT NULL,kind TEXT NOT NULL,model TEXT NOT NULL,units INTEGER NOT NULL,created TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN('running','error','ready'))
);
CREATE INDEX media_events_owner ON media_events(owner,created);

