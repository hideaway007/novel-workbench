-- 标准查询。实现时直接使用，按 name 取用。命名参数：:book :seq（即 asOf）等。
-- “写作视图”的版本必须在排名之前过滤，否则隐藏身份或仅作者可见的新状态会盖住公开的旧状态。

-- name: state_author
WITH ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY subject_key, attribute, slot ORDER BY seq DESC, ordinal DESC) AS rn
  FROM v_ledger
  WHERE book_id = :book AND kind = 'state' AND seq <= :seq AND truth_status = 'fact' AND time_mode = 'present'
)
SELECT * FROM ranked WHERE rn = 1 AND op <> 'clear';

-- name: state_writer
-- subject_mask / object_mask 非空 = 身份未揭开：只能显示这个称呼，不得显示本名和编号，且单独成组。
WITH visible AS (
  SELECT l.*,
    COALESCE((SELECT a.alias FROM entity_aliases a WHERE a.entity_id = l.subject_key AND a.alias = l.subject_called
              AND a.is_secret = 1 AND (a.revealed_seq IS NULL OR a.revealed_seq > :seq)), '') AS subject_mask,
    COALESCE((SELECT a.alias FROM entity_aliases a WHERE a.entity_id = l.object_key AND a.alias = l.object_called
              AND a.is_secret = 1 AND (a.revealed_seq IS NULL OR a.revealed_seq > :seq)), '') AS object_mask
  FROM v_ledger l
  WHERE book_id = :book AND kind = 'state' AND seq <= :seq AND truth_status = 'fact' AND time_mode = 'present' AND author_only = 0
), ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY subject_key, subject_mask, attribute, slot ORDER BY seq DESC, ordinal DESC) AS rn FROM visible
)
SELECT * FROM ranked WHERE rn = 1 AND op <> 'clear';

-- 关系：把上面两条的 kind 换成 'relation'，PARTITION BY 改为
--   作者：subject_key, object_key, attribute
--   写作：subject_key, subject_mask, object_key, object_mask, attribute

-- name: who_knows
WITH ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY holder_kind, subject_key ORDER BY seq DESC, ordinal DESC) AS rn
  FROM v_ledger
  WHERE book_id = :book AND kind = 'knowledge' AND proposition_id = :prop AND seq <= :seq
    AND truth_status = 'fact' AND time_mode = 'present'
)
SELECT holder_kind, subject_key, stance, seq FROM ranked WHERE rn = 1;

-- name: thread_state
-- 不要求 fact / present：约定往往发生在未来，谎言也可以推进线索。只排除梦。
SELECT thread_action, seq FROM v_ledger
WHERE thread_id = :thread AND kind = 'thread' AND seq <= :seq AND truth_status <> 'dream'
ORDER BY seq DESC, ordinal DESC LIMIT 1;

-- name: rules
-- current_text：最近一次 add / amend 的文字；没有则用最初的表述。exception 另查，按时间列在规则后面。
SELECT r.*, COALESCE((SELECT l.value_text FROM v_ledger l
    WHERE l.rule_id = r.id AND l.kind = 'rule' AND l.rule_action IN ('add','amend') AND l.seq <= :seq
      AND l.truth_status = 'fact' ORDER BY l.seq DESC, l.ordinal DESC LIMIT 1), r.text) AS current_text
FROM world_rules r
WHERE r.book_id = :book AND r.created_seq <= :seq AND r.is_provisional = 0;

-- name: recompute_revealed
-- 每次入库、重新入库、更正账本后执行，使 revealed_seq 始终与账本一致（揭秘段落被删掉时会变回 NULL）。
UPDATE entity_aliases SET revealed_seq = (
  SELECT MIN(l.seq) FROM v_ledger l
  WHERE l.proposition_id = entity_aliases.proposition_id AND l.kind = 'knowledge'
    AND l.holder_kind = 'reader' AND l.stance = 'knows' AND l.truth_status = 'fact')
WHERE book_id = :book AND is_secret = 1;

-- name: fts
SELECT c.*, bm25(chunk_fts) AS score
FROM chunk_fts JOIN text_chunks c ON c.id = chunk_fts.rowid
WHERE chunk_fts MATCH :match AND c.book_id = :book AND c.seq <= :seq
ORDER BY score LIMIT 50;

-- name: single_char
-- 只有一个汉字的搜索不走全文索引（双字切分搜不全），直接扫描。
SELECT * FROM text_chunks WHERE book_id = :book AND seq <= :seq AND instr(body, :char) > 0 ORDER BY seq DESC LIMIT 50;
