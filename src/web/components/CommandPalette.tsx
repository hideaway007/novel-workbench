import { Command } from 'cmdk';
import {
  Archive,
  BookOpen,
  Cpu,
  HardDrive,
  KeyRound,
  Moon,
  PanelLeft,
  Sun,
  SunMedium,
} from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { UiTheme } from '../../shared/api-types';
import { useUiStore } from '../store/ui';

interface CommandPaletteProps {
  onCreateBackup: () => void;
}

export function CommandPalette({ onCreateBackup }: CommandPaletteProps) {
  const open = useUiStore((s) => s.commandOpen);
  const setOpen = useUiStore((s) => s.setCommandOpen);
  const navigate = useUiStore((s) => s.navigate);
  const setTheme = useUiStore((s) => s.setTheme);
  const currentTheme = useUiStore((s) => s.prefs.theme);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  const themeOptions: Array<{ id: UiTheme; label: string; icon: typeof Sun }> = [
    { id: 'light', label: '切换到暖纸浅色主题', icon: Sun },
    { id: 'sepia', label: '切换到护眼羊皮纸主题', icon: SunMedium },
    { id: 'dark', label: '切换到暗墨深色主题', icon: Moon },
  ];

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay
          className="fixed inset-0 z-50 bg-black/25"
          style={{ backdropFilter: 'blur(2px)' }}
        />
        <Dialog.Content
          aria-label="全局命令面板"
          className="fixed left-1/2 top-[18%] z-50 w-full max-w-[540px] -translate-x-1/2 overflow-hidden rounded-xl border shadow-lg outline-none"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <Dialog.Title className="sr-only">全局命令面板</Dialog.Title>
          <Dialog.Description className="sr-only">
            搜索页面、快捷操作或切换护眼纸墨主题
          </Dialog.Description>
          <Command label="全局命令">
            <div className="flex items-center border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
              <Command.Input
                autoFocus
                placeholder="输入关键词跳转页面或执行操作…"
                className="w-full bg-transparent text-[14px] outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
              <kbd
                className="ml-2 shrink-0 rounded border px-1.5 py-0.5 text-[11px]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-muted)' }}
              >
                ESC
              </kbd>
            </div>
            <Command.List className="max-h-[340px] overflow-y-auto p-2">
              <Command.Empty>没有找到匹配的操作</Command.Empty>

              <Command.Group heading="导航">
                <Command.Item
                  value="书架 首页 作品 shelf"
                  onSelect={() => run(() => navigate({ page: 'shelf' }))}
                >
                  <span className="flex items-center gap-2.5">
                    <BookOpen size={15} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
                    前往书架
                  </span>
                </Command.Item>
                <Command.Item
                  value="模型服务商 密钥 api key providers"
                  onSelect={() => run(() => navigate({ page: 'settings', tab: 'providers' }))}
                >
                  <span className="flex items-center gap-2.5">
                    <KeyRound size={15} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
                    模型服务商与密钥
                  </span>
                </Command.Item>
                <Command.Item
                  value="角色分工 并发 模型 models"
                  onSelect={() => run(() => navigate({ page: 'settings', tab: 'models' }))}
                >
                  <span className="flex items-center gap-2.5">
                    <Cpu size={15} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
                    角色分工与并发设置
                  </span>
                </Command.Item>
                <Command.Item
                  value="本地数据 备份 排版 字体 data backup"
                  onSelect={() => run(() => navigate({ page: 'settings', tab: 'data' }))}
                >
                  <span className="flex items-center gap-2.5">
                    <HardDrive size={15} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
                    本地数据与阅读排版
                  </span>
                </Command.Item>
              </Command.Group>

              <Command.Group heading="外观与布局">
                {themeOptions.map((opt) => {
                  const Icon = opt.icon;
                  return (
                    <Command.Item
                      key={opt.id}
                      value={`${opt.label} theme`}
                      onSelect={() => run(() => setTheme(opt.id))}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon size={15} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
                        {opt.label}
                      </span>
                      {currentTheme === opt.id && (
                        <span className="text-[11px]" style={{ color: 'var(--accent)' }}>
                          当前
                        </span>
                      )}
                    </Command.Item>
                  );
                })}
                <Command.Item
                  value="折叠 展开 边栏 sidebar"
                  onSelect={() => run(() => toggleSidebar())}
                >
                  <span className="flex items-center gap-2.5">
                    <PanelLeft size={15} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
                    折叠 / 展开左侧导航栏
                  </span>
                  <kbd
                    className="rounded border px-1.5 py-0.5 text-[11px]"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                  >
                    ⌘\
                  </kbd>
                </Command.Item>
              </Command.Group>

              <Command.Group heading="本地维护">
                <Command.Item
                  value="立即备份 数据库 快照 backup"
                  onSelect={() => run(onCreateBackup)}
                >
                  <span className="flex items-center gap-2.5">
                    <Archive size={15} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
                    立即创建本地数据快照备份
                  </span>
                </Command.Item>
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
