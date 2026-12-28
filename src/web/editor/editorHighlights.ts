/**
 * Modified from alfredxw/denova (Apache-2.0)
 * Commit: ef43570ddfaa0d91d24fe9d0c48cf57cfee14e6b
 * Source: web/src/components/Editor/inline-edit/editorInlineEditDecorations.ts
 * Changes: Adapted class names and added paragraph highlight + search highlight plugin
 *          with zero lore/annotation coupling for pure-paragraph novel prose editing.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface InlineHighlightState {
  /** 1-indexed 段落高亮（点击问题或变化时定位） */
  highlightPara: number | null;
  /** 行内待改选区范围 */
  targetRange: { from: number; to: number } | null;
  /** 搜索关键字 */
  searchQuery: string;
  marks?: Array<{from:number;to:number;kind:string;color:string;title:string}>;
}

export const editorHighlightPluginKey = new PluginKey<InlineHighlightState>('nw-editor-highlights');

export function createPureNovelHighlightExtension() {
  return Extension.create({
    name: 'nwPureNovelHighlights',
    addProseMirrorPlugins() {
      return [
        new Plugin<InlineHighlightState>({
          key: editorHighlightPluginKey,
          state: {
            init: () => ({ highlightPara: null, targetRange: null, searchQuery: '' }),
            apply: (tr, prev) => {
              const meta = tr.getMeta(editorHighlightPluginKey) as
                | Partial<InlineHighlightState>
                | undefined;
              let next = meta ? { ...prev, ...meta } : prev;
              if (tr.docChanged && next.targetRange) {
                next = {
                  ...next,
                  targetRange: {
                    from: tr.mapping.map(next.targetRange.from),
                    to: tr.mapping.map(next.targetRange.to),
                  },
                };
              }
              return next;
            },
          },
          props: {
            decorations: (state) => {
              const info = editorHighlightPluginKey.getState(state);
              if (!info) return DecorationSet.empty;
              const decos: Decoration[] = [];
              const maxPos = state.doc.content.size;

              if (info.highlightPara !== null && info.highlightPara >= 1) {
                let idx = 0;
                state.doc.forEach((node, offset) => {
                  idx += 1;
                  if (idx === info.highlightPara) {
                    decos.push(
                      Decoration.node(offset, offset + node.nodeSize, {
                        class: 'nw-para-highlight',
                        'data-para-no': String(idx),
                      }),
                    );
                  }
                });
              }

              if (info.targetRange) {
                const from = Math.max(0, Math.min(info.targetRange.from, maxPos));
                const to = Math.max(from, Math.min(info.targetRange.to, maxPos));
                if (from === to && maxPos > 2) {
                  const left = from>1 && state.doc.resolve(from).parentOffset > 0;
                  const a=left?from-1:from;
                  if(a+1<maxPos)decos.push(Decoration.inline(a,a+1,{class:left?'wa-caret-after':'wa-caret-before'}));
                }
                if (from < to) {
                  decos.push(
                    Decoration.inline(from, to, {
                      class: 'nw-inline-edit-target',
                    }),
                  );
                }
              }

              for (const m of info.marks ?? []) {
                if (m.from >= 0 && m.to <= maxPos && m.to > m.from) {
                  decos.push(Decoration.inline(m.from, m.to, {
                    class:'nk-mark '+m.kind, 'data-tone':m.color, title:m.title,
                  }));
                }
              }
              const q = info.searchQuery.trim();
              if (q.length > 0) {
                const lowerQ = q.toLowerCase();
                state.doc.descendants((node, pos) => {
                  if (!node.isText || !node.text) return;
                  const hay = node.text.toLowerCase();
                  let start = 0;
                  while (start < hay.length) {
                    const hit = hay.indexOf(lowerQ, start);
                    if (hit === -1) break;
                    decos.push(
                      Decoration.inline(pos + hit, pos + hit + q.length, {
                        class: 'nw-search-hit',
                      }),
                    );
                    start = hit + Math.max(1, q.length);
                  }
                });
              }

              return decos.length > 0 ? DecorationSet.create(state.doc, decos) : DecorationSet.empty;
            },
          },
        }),
      ];
    },
  });
}
