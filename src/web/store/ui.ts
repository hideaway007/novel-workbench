import type { StudioTab } from '../../shared/studio';
import { create } from 'zustand';
import {
  ReadingPreferences,
  type ReaderFont,
  type UiTheme,
} from '../../shared/api-types';
import { api } from '../api/client';

const STORAGE_KEY = 'novel-workbench:ui-prefs:v1';

export type MemoryTab =
  | 'entities'
  | 'relations'
  | 'knowledge'
  | 'threads'
  | 'rules'
  | 'timeline'
  | 'wiki';

import { labTabs, type LabTab } from '../../shared/lab';
export type AppRoute =
  | {page:'lab';bookId:string;tab:LabTab;seq?:number;seed?:string}
  | { page: 'shelf' }
  | { page: 'setup'; bookId: string }
  | { page: 'manuscript'; bookId:string;tab:StudioTab }
  | { page: 'outline'; bookId: string }
  | { page: 'writing'; bookId: string; seq: number; para?:number }
  | { page: 'memory'; bookId: string; tab: MemoryTab }
  | { page: 'health'; bookId: string }
  | { page: 'book-settings'; bookId: string }
  | { page: 'settings'; tab: 'providers' | 'models' | 'data' };

export interface UiToast {
  id: number;
  kind: 'ok' | 'info' | 'error';
  text: string;
}

interface UiState {
  prefs: ReadingPreferences;
  sidebarCollapsed: boolean;
  commandOpen: boolean;
  route: AppRoute;
  lastBookRoute: AppRoute | null;
  toast: UiToast | null;
  setTheme: (theme: UiTheme) => void;
  setFont: (font: ReaderFont) => void;
  setFontSize: (size: number) => void;
  setLineHeight: (lh: number) => void;
  setIndentFirstLine: (indent: boolean) => void;
  hydratePrefsFromServer: () => Promise<void>;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  pushToast: (text: string, kind?: 'ok' | 'info' | 'error') => void;
  clearToast: () => void;
  navigate: (route: AppRoute) => void;
}

function loadPrefs(): ReadingPreferences {
  const fallback = ReadingPreferences.parse({});
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = ReadingPreferences.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

function savePrefs(prefs: ReadingPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略本地存储受限
  }
  // 同步写入本机 SQLite（桌面端切换端口重开也不会丢失主题和字号）
  void api.updateUiPrefs(prefs).catch(() => {});
}

export function applyThemeToDom(theme: UiTheme): void {
  if (typeof document === 'undefined') return;
  const resolved =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme;
  document.documentElement.setAttribute('data-theme', resolved);
}

export function isStandaloneOrFileProtocol(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.protocol === 'file:' ||
    Boolean((window as unknown as { __STANDALONE_HTML__?: boolean }).__STANDALONE_HTML__)
  );
}

export function parseRouteFromLocation(): AppRoute {
  if (typeof window === 'undefined') return { page: 'shelf' };
  let p = window.location.pathname;
  let search = window.location.search;
  if (isStandaloneOrFileProtocol()) {
    const raw = window.location.hash.replace(/^#/, '') || '/';
    const qIdx = raw.indexOf('?');
    p = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
    search = qIdx >= 0 ? raw.slice(qIdx) : '';
  }
  const lab=/^\/lab\/([^/]+)\/([a-z]+)$/.exec(p);
  if(lab&&Object.hasOwn(labTabs,lab[2]!))return {page:'lab',bookId:decodeURIComponent(lab[1]!),tab:lab[2] as LabTab,
    seq:Math.max(1,Number(new URLSearchParams(search).get('chapter'))||1)};
  const setupMatch = /^\/books\/([^/]+)\/setup$/.exec(p);
  if (setupMatch) return { page: 'setup', bookId: decodeURIComponent(setupMatch[1]!) };
  const manuscript = /^\/books\/([^/]+)\/manuscript(?:\/(chapters|summaries|replace|publish|append))?$/.exec(p);
  if(manuscript)return {page:'manuscript',bookId:decodeURIComponent(manuscript[1]!),tab:(manuscript[2]||'chapters') as StudioTab};
  const outlineMatch = /^\/books\/([^/]+)\/outline$/.exec(p);
  if (outlineMatch) return { page: 'outline', bookId: decodeURIComponent(outlineMatch[1]!) };
  const writeMatch = /^\/books\/([^/]+)\/chapters\/(\d+)$/.exec(p);
  if (writeMatch) {
    return {
      page: 'writing',
      bookId: decodeURIComponent(writeMatch[1]!),
      seq: Math.max(1, Number(writeMatch[2]) || 1),
    };
  }
  const healthMatch = /^\/books\/([^/]+)\/health$/.exec(p);
  if (healthMatch) return { page: 'health', bookId: decodeURIComponent(healthMatch[1]!) };
  const bsetMatch = /^\/books\/([^/]+)\/settings$/.exec(p);
  if (bsetMatch) return { page: 'book-settings', bookId: decodeURIComponent(bsetMatch[1]!) };
  const memMatch = /^\/books\/([^/]+)\/memory$/.exec(p);
  if (memMatch) {
    const tabParam = new URLSearchParams(search).get('tab');
    const valid: MemoryTab[] = ['entities', 'relations', 'knowledge', 'threads', 'rules', 'timeline', 'wiki'];
    const tab = valid.includes(tabParam as MemoryTab) ? (tabParam as MemoryTab) : 'entities';
    return { page: 'memory', bookId: decodeURIComponent(memMatch[1]!), tab };
  }
  if (p.startsWith('/settings')) {
    const tabParam = new URLSearchParams(search).get('tab');
    const tab =
      tabParam === 'models' || tabParam === 'data' || tabParam === 'providers'
        ? tabParam
        : 'providers';
    return { page: 'settings', tab };
  }
  return { page: 'shelf' };
}

function pushRouteToLocation(route: AppRoute): void {
  if (typeof window === 'undefined') return;
  let url = '/';
  if (route.page === 'settings') {
    url = route.tab === 'providers' ? '/settings' : `/settings?tab=${route.tab}`;
  } else if(route.page==='lab'){
    url='/lab/'+encodeURIComponent(route.bookId)+'/'+route.tab+(route.seq?'?chapter='+route.seq:'');
  } else if (route.page === 'setup') {
    url = `/books/${encodeURIComponent(route.bookId)}/setup`;
  } else if(route.page==='manuscript'){
    url='/books/'+encodeURIComponent(route.bookId)+'/manuscript/'+route.tab;
  } else if (route.page === 'outline') {
    url = `/books/${encodeURIComponent(route.bookId)}/outline`;
  } else if (route.page === 'writing') {
    url = `/books/${encodeURIComponent(route.bookId)}/chapters/${route.seq}`;
  } else if (route.page === 'health') {
    url = `/books/${encodeURIComponent(route.bookId)}/health`;
  } else if (route.page === 'book-settings') {
    url = `/books/${encodeURIComponent(route.bookId)}/settings`;
  } else if (route.page === 'memory') {
    url =
      route.tab === 'entities'
        ? `/books/${encodeURIComponent(route.bookId)}/memory`
        : `/books/${encodeURIComponent(route.bookId)}/memory?tab=${route.tab}`;
  }
  if (isStandaloneOrFileProtocol()) {
    const nextHash = `#${url}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    return;
  }
  if (window.location.pathname + window.location.search !== url) {
    window.history.pushState({}, '', url);
  }
}

function isBookRoute(route: AppRoute): boolean {
  return 'bookId' in route && route.bookId !== 'global';
}

const initialRoute = parseRouteFromLocation();

export const useUiStore = create<UiState>((set, get) => ({
  prefs: loadPrefs(),
  sidebarCollapsed: initialRoute.page === 'writing',
  commandOpen: false,
  route: initialRoute,
  lastBookRoute: isBookRoute(initialRoute) ? initialRoute : null,
  toast: null,
  setTheme: (theme) => {
    const next = { ...get().prefs, theme };
    savePrefs(next);
    applyThemeToDom(theme);
    set({ prefs: next });
  },
  setFont: (font) => {
    const next = { ...get().prefs, font };
    savePrefs(next);
    set({ prefs: next });
  },
  setFontSize: (fontSize) => {
    const clamped = Math.max(15, Math.min(24, Math.round(fontSize)));
    const next = { ...get().prefs, fontSize: clamped };
    savePrefs(next);
    set({ prefs: next });
  },
  setLineHeight: (lineHeight) => {
    const clamped = Math.max(1.5, Math.min(2.4, Number(lineHeight.toFixed(1))));
    const next = { ...get().prefs, lineHeight: clamped };
    savePrefs(next);
    set({ prefs: next });
  },
  setIndentFirstLine: (indentFirstLine) => {
    const next = { ...get().prefs, indentFirstLine };
    savePrefs(next);
    set({ prefs: next });
  },
  hydratePrefsFromServer: async () => {
    try {
      const res = await api.getUiPrefs();
      const parsed = ReadingPreferences.safeParse(res?.prefs);
      if (parsed.success) {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed.data));
        } catch {
          // ignore
        }
        applyThemeToDom(parsed.data.theme);
        set({ prefs: parsed.data });
      }
    } catch {
      // ignore offline or uninitialized errors
    }
  },
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  pushToast: (text, kind = 'ok') => set({ toast: { id: Date.now() + Math.random(), kind, text } }),
  clearToast: () => set({ toast: null }),
  navigate: (route) => {
    pushRouteToLocation(route);
    set((s) => ({
      route,
      lastBookRoute: isBookRoute(route) ? route : s.lastBookRoute,
      sidebarCollapsed:
        route.page === 'writing'
          ? true
          : route.page === 'shelf' || route.page === 'settings'
            ? false
            : s.sidebarCollapsed,
    }));
  },
}));
