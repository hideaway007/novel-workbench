import { expect, it } from 'vitest';
import { ImportRequest } from '../../src/shared/studio';
import { AssistRequest, blankReferences } from '../../src/shared/writing-assist';
import { importBook } from '../../src/server/db/author-library';
import { openDatabase } from '../../src/server/db/connection';
import { runMigrations } from '../../src/server/db/migrate';
import { manuscriptRows } from '../../src/server/db/manuscript';
import { getAssistChapter, prepareAssist } from '../../src/server/writing/assist';

it('临时文风只替换书风和样例，恢复默认时沿用原书，保留偏好和作者手动排除项', async () => {
  const db = openDatabase(':memory:');
  try {
    runMigrations(db, ':memory:');
    const source = '那扇门一直没有关。';
    const {bookId} = importBook(db, ImportRequest.parse({
      title: '临时文风', batch: 'temp-style', chapters: [{title:'夜班',body:source}],
    }));
    const chapter = getAssistChapter(db, manuscriptRows(db, bookId)[0]!.id);
    db.prepare("UPDATE books SET style_guide='旧版书风' WHERE id=?").run(bookId);
    db.prepare(`INSERT INTO preferences(id,book_id,category,rule,status,source,created_at,updated_at)
      VALUES('pref',?,'wording','称呼用全名','active','author','2026-12-27','2026-12-27')`).run(bookId);
    for (const id of ['a','b']) {
      db.prepare(`INSERT INTO style_samples(id,book_id,kind,body,source,created_at)
        VALUES(?,?,'narration',?,'author','2026-12-27')`).run(id,bookId,'旧版样例'+id);
    }
    const render = (style:string,mode:string) => prepareAssist(db,chapter,AssistRequest.parse({
      mode, scope:mode==='continue'?'tail':'selection', from:0,to:source.length,
      instruction:'如何衔接', target:150, refs:{...blankReferences(),excluded:['b']}, style,
    }),source);
    const original = await render('','continue');
    expect(original.packet.rendered).toContain('旧版书风');
    expect(original.packet.rendered).toContain('旧版样例a');
    expect(original.packet.rendered).not.toContain('旧版样例b');
    for(const mode of ['continue','expand','rewrite','chat']){
      const result = await render('本次用电报体',mode);
      expect(result.preview.items.some(item => item.sourceType === 'sample')).toBe(false);
      expect(result.vars.packet).toContain('本次用电报体');
      expect(result.vars.packet).toContain('称呼用全名');
      expect(result.vars.packet).not.toContain('旧版');
      expect(result.rewriteVars.characters).toBe(result.vars.packet);
    }
    const restored = await render('  ','continue');
    expect(restored.packet.rendered).toBe(original.packet.rendered);
    expect(db.prepare('SELECT id FROM style_samples WHERE book_id=? ORDER BY id').all(bookId)).toEqual([{id:'a'},{id:'b'}]);
  } finally { db.close(); }
});
