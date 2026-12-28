import './studio/studio.css';
import { LabPage } from './lab/LabPage';
import './lab/lab.css';
import { ManuscriptPage } from './studio/ManuscriptPage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppShell } from './components/AppShell';
import { BookSettingsPage } from './pages/BookSettingsPage';
import { HealthPage } from './pages/HealthPage';
import { MemoryPage } from './pages/MemoryPage';
import { OutlinePage } from './pages/OutlinePage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupWizardPage } from './pages/SetupWizardPage';
import { ShelfPage } from './pages/ShelfPage';
import { WritingDeskPage } from './pages/WritingDeskPage';
import { applyThemeToDom, parseRouteFromLocation, useUiStore } from './store/ui';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
    },
  },
});

export function App() {
  const route = useUiStore((s) => s.route);
  const theme = useUiStore((s) => s.prefs.theme);
  const setCommandOpen = useUiStore((s) => s.setCommandOpen);
  const commandOpen = useUiStore((s) => s.commandOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const hydratePrefsFromServer = useUiStore((s) => s.hydratePrefsFromServer);

  useEffect(() => {
    void hydratePrefsFromServer();
  }, [hydratePrefsFromServer]);

  useEffect(() => {
    applyThemeToDom(theme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (useUiStore.getState().prefs.theme === 'system') {
        applyThemeToDom('system');
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);

  useEffect(() => {
    const onRouteSync = () => {
      useUiStore.setState({ route: parseRouteFromLocation() });
    };
    window.addEventListener('popstate', onRouteSync);
    window.addEventListener('hashchange', onRouteSync);
    return () => {
      window.removeEventListener('popstate', onRouteSync);
      window.removeEventListener('hashchange', onRouteSync);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(!commandOpen);
        return;
      }
      if (mod && e.key === '\\') {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        // 后续写作台接入手动存版本，这里先拦截浏览器默认保存弹窗
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandOpen, setCommandOpen, toggleSidebar]);

  return (
    <QueryClientProvider client={queryClient}>
      <AppShell>
        {route.page === 'settings' ? (
          <SettingsPage />
        ) : route.page === 'setup' ? (
          <SetupWizardPage bookId={route.bookId} />
        ) : route.page === 'lab' ? (
          <LabPage key={route.bookId+'/'+route.tab} route={route}/>
        ) : route.page === 'manuscript' ? (
          <ManuscriptPage key={route.bookId} bookId={route.bookId} tab={route.tab}/>
        ) : route.page === 'outline' ? (
          <OutlinePage bookId={route.bookId} />
        ) : route.page === 'writing' ? (
          <WritingDeskPage bookId={route.bookId} seq={route.seq} />
        ) : route.page === 'health' ? (
          <HealthPage bookId={route.bookId} />
        ) : route.page === 'book-settings' ? (
          <BookSettingsPage bookId={route.bookId} />
        ) : route.page === 'memory' ? (
          <MemoryPage bookId={route.bookId} />
        ) : (
          <ShelfPage />
        )}
      </AppShell>
    </QueryClientProvider>
  );
}
