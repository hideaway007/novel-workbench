import Document from '@tiptap/extension-document';
import History from '@tiptap/extension-history';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import { BookmarkPlus, Search, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Anchor, AssistMode } from '../../shared/writing-assist';
import { normalizeBody } from '../../shared/text';
import {
  createPureNovelHighlightExtension,
  editorHighlightPluginKey,
} from '../editor/editorHighlights';
import { computeInlineEditDiff } from '../editor/inlineEditDiff';
import { SelectionMenu, type MarkRange, type SelectionTool } from '../studio/Marks';
import { useUiStore } from '../store/ui';

interface ChapterEditorProps {
  body: string;
  highlightPara: number | null;
  readOnly?: boolean;
  onChangeBody: (nextBody: string) => void;
  anchorReader?: { current: (() => Anchor) | null };
  assistTarget?: Anchor | null;
  onAssist?: (mode:AssistMode, instruction?:string) => void;
  onTool?: (tool:SelectionTool) => void;
  authorMarks?: MarkRange[];
  onRequestRewrite?: (ctx: {
    before: string;
    selection: string;
    after: string;
    instruction: string;
    from: number;
    to: number;
  }) => Promise<Array<{ text: string; note: string }>>;
  onSaveStyleSample?: (text: string) => void;
}

function bodyToHtml(body: string): string {
  const lines = body ? body.split('\n') : [''];
  return lines
    .map((line) => {
      const escaped = line
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      return `<p>${escaped}</p>`;
    })
    .join('');
}

function editorToBody(editor: { state: { doc: { forEach: (cb: (node: { textContent: string }) => void) => void } } }): string {
  const lines: string[] = [];
  editor.state.doc.forEach((node) => {
    const t = node.textContent.trim();
    if (t.length > 0) lines.push(t);
  });
  return lines.join('\n');
}

// ProseMirror 按段落节点计位。服务端的纯文本仅用一个换行符，并去掉空行和段首缩进。
function indexText(doc: {forEach:(cb:(n:{textContent:string},offset:number)=>void)=>void}) {
  const spans:Array<{plain:number;rich:number;len:number}>=[];
  const lines:string[]=[];
  let size=0;
  doc.forEach((node,offset)=>{
    const line=node.textContent.trim();
    if(!line) return;
    if(lines.length)size++;
    spans.push({plain:size,rich:offset+1+node.textContent.length-node.textContent.trimStart().length,len:line.length});
    size+=line.length;
    lines.push(line);
  });
  function toPlain(pos:number) {
    for (const span of spans) {
      if (pos<=span.rich+span.len) return span.plain+Math.max(0,pos-span.rich);
    }
    return size;
  }
  function toRich(pos:number) {
    for (const span of spans) {
      if(pos<=span.plain+span.len)return span.rich+Math.max(0,pos-span.plain);
    }
    return spans.length ? spans.at(-1)!.rich+spans.at(-1)!.len : 1;
  }
  return {body:lines.join('\n'),toPlain,toRich};
}

export function ChapterEditor({
  body,
  highlightPara,
  readOnly = false,
  onChangeBody,
  anchorReader, assistTarget, onAssist, onTool, authorMarks,
  onRequestRewrite,
  onSaveStyleSample,
}: ChapterEditorProps) {
  const prefs = useUiStore((s) => s.prefs);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selecting, setSelecting] = useState(false);
  const selectionBar = useRef<HTMLDivElement>(null);
  const [selectionMenu, setSelectionMenu] = useState<{
    text: string;
    before: string;
    after: string;
    from: number;
    to: number;
  } | null>(null);
  const [rewritePrompt, setRewritePrompt] = useState('');
  const [rewriting, setRewriting] = useState(false);
  const [rewriteError, setRewriteError] = useState<string | null>(null);
  const [rewriteOptions, setRewriteOptions] = useState<Array<{ text: string; note: string }>>([]);

  const editor = useEditor({
    editable: !readOnly,
    extensions: [
      Document,
      Paragraph,
      Text,
      History,
      createPureNovelHighlightExtension(),
    ],
    content: bodyToHtml(body),
    editorProps: {
      attributes: {
        class: 'nw-editor-prose focus:outline-none min-h-[60vh]',
      },
      // 铁律 5.2：粘贴一律转为规范化纯段落，不带样式和空行
      handlePaste: (view, event) => {
        const plain = event.clipboardData?.getData('text/plain');
        if (!plain) return false;
        event.preventDefault();
        const cleaned = normalizeBody(plain);
        const lines = cleaned ? cleaned.split('\n') : [];
        if (lines.length === 0) return true;
        const { from, to } = view.state.selection;
        const schema = view.state.schema;
        const nodes = lines.map((line) =>
          schema.nodes.paragraph!.create(null, line ? schema.text(line) : null),
        );
        if (nodes.length === 1 && lines[0]) {
          view.dispatch(view.state.tr.insertText(lines[0], from, to));
        } else {
          view.dispatch(view.state.tr.replaceWith(from, to, nodes));
        }
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      onChangeBody(editorToBody(ed));
    },
    onSelectionUpdate: ({ editor: ed }) => {
      if (readOnly) return;
      const { from, to } = ed.state.selection;
      if (from === to) {
        setSelectionMenu(null);
        return;
      }
      const text = ed.state.doc.textBetween(from, to, '\n');
      if (!text.trim()) {
        setSelectionMenu(null);
        return;
      }
      const before = ed.state.doc.textBetween(Math.max(0, from - 500), from, '\n');
      const after = ed.state.doc.textBetween(to, Math.min(ed.state.doc.content.size, to + 500), '\n');
      setSelectionMenu({ text, before, after, from, to });
    },
  });

  // 不捕获指针，保留浏览器原生跨段拖选和滚动。松手在编辑区外也能结束。
  useEffect(() => {
    if (!editor || readOnly) return;
    const prose = editor.view.dom;
    // 浏览器的 selectionchange 可能晚于按键松开和工具栏输入框获得焦点。
    // 在焦点移出前把最后一次真实选区交给编辑器，保留反选方向及跨段边界。
    const syncSelection = () => {
      if (editor.isDestroyed || editor.view.composing) return;
      const selection = prose.ownerDocument.getSelection();
      if (!selection?.anchorNode || !selection.focusNode || selection.isCollapsed ||
          !prose.contains(selection.anchorNode) || !prose.contains(selection.focusNode)) return;
      const view = editor.view;
      const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
      const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
      const { state } = view;
      if (anchor === state.selection.anchor && head === state.selection.head) return;
      if (anchor < 0 || head < 0 || anchor > state.doc.content.size || head > state.doc.content.size ||
          !state.doc.resolve(anchor).parent.inlineContent || !state.doc.resolve(head).parent.inlineContent) return;
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)));
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!event.isComposing && (event.shiftKey || event.key === 'Shift' || event.metaKey || event.ctrlKey)) syncSelection();
    };
    prose.addEventListener('keyup', onKeyUp);
    prose.addEventListener('blur', syncSelection, true);
    const start = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0) setSelecting(true);
    };
    const finish = () => setSelecting(false);
    prose.addEventListener('pointerdown', start, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', finish);
    return () => {
      prose.removeEventListener('keyup', onKeyUp);
      prose.removeEventListener('blur', syncSelection, true);
      prose.removeEventListener('pointerdown', start, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', finish);
    };
  }, [editor, readOnly]);

  // 工具条只在正文区域内浮动，不能向上遮挡短章扩写卡、自动修正版或搜索栏。
  useEffect(() => {
    const bar = selectionBar.current;
    const anchor = bar?.parentElement;
    const pane = bar?.closest('.desk-main, main');
    if (!bar || !anchor || !pane || !editor) return;
    const prose = editor.view.dom;
    const place = () => {
      const bounds = pane.getBoundingClientRect();
      const origin = anchor.getBoundingClientRect().top;
      const height = bar.offsetHeight;
      const gap = 8;
      const searchBottom = searchOpen ? anchor.previousElementSibling?.getBoundingClientRect().bottom : undefined;
      const start = Math.max(origin, (searchBottom ?? bounds.top) + gap);
      const end = Math.max(start, bounds.bottom - gap - height);
      const selection = window.getSelection();
      let top = Math.min(end, Math.max(start, bar.getBoundingClientRect().top));
      if (selection?.rangeCount && !selection.isCollapsed && prose.contains(selection.anchorNode)) {
        const range = selection.getRangeAt(0).getBoundingClientRect();
        const above = range.top - gap - height;
        // 短稿末尾有空白时，优先把工具条放在末段下方，方便跨段重新拖选。
        const afterText = (prose.lastElementChild?.getBoundingClientRect().bottom ?? range.bottom) + gap;
        if (above >= start) top = Math.min(above, end);
        else if (afterText <= end) top = Math.max(start, afterText);
        else top = Math.min(end, Math.max(start, range.bottom + gap));
      }
      bar.style.top = (top - origin) + 'px';
      bar.style.visibility = 'visible';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(pane);
    observer.observe(bar);
    observer.observe(prose);
    pane.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      pane.removeEventListener('scroll', place);
    };
  }, [editor, selectionMenu, selecting, readOnly, searchOpen]);

  // 外部版本切换或载入新正文时同步到编辑器
  useEffect(() => {
    if (!editor) return;
    const current = editorToBody(editor);
    if (current !== body) {
      editor.commands.setContent(bodyToHtml(body), { emitUpdate: false });
    }
  }, [body, editor]);

  useEffect(()=>{
    if (!editor || !anchorReader) return;
    anchorReader.current=()=>{
      const index=indexText(editor.state.doc);
      const {from,to}=editor.state.selection;
      return {from:index.toPlain(from),to:index.toPlain(to),body:index.body};
    };
    return ()=>{anchorReader.current=null;};
  },[editor,anchorReader]);

  useEffect(()=>{
    if (!editor) return;
    const index=indexText(editor.state.doc);
    const targetRange=assistTarget && index.body===assistTarget.body
      ? {from:index.toRich(assistTarget.from),to:index.toRich(assistTarget.to)}:null;
    const marks=index.body===body?(authorMarks??[]).map(r=>({...r,from:index.toRich(r.from),to:index.toRich(r.to)})):[];
    editor.view.dispatch(editor.state.tr.setMeta(editorHighlightPluginKey,{targetRange,marks}));
  },[editor,assistTarget,body,authorMarks]);

  // 高亮并滚动至目标段落
  useEffect(() => {
    if (!editor) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(editorHighlightPluginKey, {
        highlightPara,
        searchQuery,
      }),
    );
    if (highlightPara && highlightPara >= 1) {
      requestAnimationFrame(() => {
        const el = editor.view.dom.querySelector(`[data-para-no="${highlightPara}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    }
  }, [editor, highlightPara, searchQuery]);

  // Cmd/Ctrl+F 搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false);
        setSearchQuery('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchOpen]);

  const fontFamily =
    prefs.font === 'kai'
      ? '"Kaiti SC", "STKaiti", "KaiTi", serif'
      : prefs.font === 'sans'
        ? '"PingFang SC", system-ui, sans-serif'
        : '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif';

  const handleTriggerRewrite = async () => {
    if (!selectionMenu || !onRequestRewrite || !rewritePrompt.trim()) return;
    setRewriting(true);
    setRewriteError(null);
    try {
      const options = await onRequestRewrite({
        before: selectionMenu.before,
        selection: selectionMenu.text,
        after: selectionMenu.after,
        instruction: rewritePrompt.trim(),
        from: selectionMenu.from,
        to: selectionMenu.to,
      });
      setRewriteOptions(options);
    } catch (err) {
      setRewriteError(err instanceof Error ? err.message : '局部改写失败，请检查模型设置后重试。');
    } finally {
      setRewriting(false);
    }
  };

  const applyRewrite = (newText: string) => {
    if (!editor || !selectionMenu) return;
    editor
      .chain()
      .focus()
      .insertContentAt({ from: selectionMenu.from, to: selectionMenu.to }, newText)
      .run();
    setRewriteOptions([]);
    setSelectionMenu(null);
    setRewritePrompt('');
  };

  return (
    <div className="relative mx-auto w-full" style={{ maxWidth: `${prefs.maxLineWidthEm}em` }}>
      {/* 搜索条（Cmd/Ctrl+F 打开） */}
      {searchOpen && (
        <div
          className="sticky top-0 z-20 mb-4 flex items-center gap-2 border-b px-2 py-2"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
        >
          <Search size={14} style={{ color: 'var(--text-muted)' }} />
          <input
            autoFocus
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="在当前章搜索文字…"
            className="flex-1 bg-transparent text-[13px] focus:outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery('');
            }}
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* 选区轻操作条 */}
      {selectionMenu && !readOnly && !selecting && (
        <div className="sticky top-0 z-10 h-0">
        <div
          ref={selectionBar}
          className="absolute inset-x-0 rounded-md border px-3 py-2 text-[13px] shadow-sm"
          style={{ visibility: 'hidden', borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate max-w-[180px] text-[12px]" style={{ color: 'var(--text-muted)' }}>
              已选：{selectionMenu.text}
            </span>
            {onAssist && onTool && <SelectionMenu assist={mode=>onAssist(mode,rewritePrompt)} tool={onTool}/>}
            {onRequestRewrite && (
              <>
                <input
                  value={rewritePrompt}
                  onChange={(e) => setRewritePrompt(e.target.value)}
                  placeholder="想怎么改？如：更有张力、删掉空话"
                  className="min-w-[180px] flex-1 rounded border px-2 py-1 text-[12.5px]"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                />
                <button
                  type="button"
                  disabled={rewriting || !rewritePrompt.trim()}
                  onClick={() => void handleTriggerRewrite()}
                  className="nw-btn-primary inline-flex items-center gap-1 rounded-md px-3 py-1 text-[12.5px] font-medium disabled:opacity-40"
                >
                  <Sparkles size={12} />
                  {rewriting ? '改写中…' : '改这段'}
                </button>
              </>
            )}
            {onSaveStyleSample && (
              <button
                type="button"
                onClick={() => onSaveStyleSample(selectionMenu.text)}
                className="inline-flex items-center gap-1 text-[12px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <BookmarkPlus size={13} />
                存为文风样例
              </button>
            )}
          </div>

          {rewriteError && (
            <div className="mt-2 text-[12px]" style={{ color: 'var(--danger)' }}>
              {rewriteError}
            </div>
          )}

          {rewriteOptions.length > 0 && (
            <div className="mt-3 space-y-2 border-t pt-2.5" style={{ borderColor: 'var(--border)' }}>
              {rewriteOptions.map((opt, idx) => {
                const diffs = computeInlineEditDiff(selectionMenu.text, opt.text);
                return (
                  <div key={idx} className="space-y-1.5 border-b pb-2 last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                    <div className="text-[13.5px] leading-relaxed">
                      {diffs.map((part, pi) => (
                        <span
                          key={pi}
                          style={
                            part.kind === 'added'
                              ? { backgroundColor: 'var(--success-soft)', color: 'var(--success)' }
                              : part.kind === 'removed'
                                ? { backgroundColor: 'var(--danger-soft)', color: 'var(--danger)', textDecoration: 'line-through' }
                                : undefined
                          }
                        >
                          {part.value}
                        </span>
                      ))}
                    </div>
                    <div className="flex items-center justify-between text-[12px]">
                      <span style={{ color: 'var(--text-muted)' }}>{opt.note}</span>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setRewriteOptions([])} style={{ color: 'var(--text-muted)' }}>
                          放弃
                        </button>
                        <button
                          type="button"
                          onClick={() => applyRewrite(opt.text)}
                          className="font-medium"
                          style={{ color: 'var(--accent)' }}
                        >
                          采用
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        </div>
      )}

      {/* 纯文本段落正文区 */}
      <div
        className={prefs.indentFirstLine ? 'nw-indent-first' : ''}
        style={{
          fontFamily,
          fontSize: `${prefs.fontSize}px`,
          lineHeight: prefs.lineHeight,
          color: 'var(--text-primary)',
        }}
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
