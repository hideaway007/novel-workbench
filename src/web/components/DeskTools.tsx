import { ChevronDown, LayoutGrid, type LucideIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useRef } from 'react';

export interface DeskAction {
  label: string;
  hint: string;
  Icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
  pressed?: boolean;
  quick?: 1 | 2 | 3 | 4;
}

export interface DeskGroup {
  title: string;
  actions: DeskAction[];
}

/** 同一个操作同时供常用栏与分类菜单使用，收窄时保留完整菜单。 */
export function DeskTools({ groups, disabled }: { groups: DeskGroup[]; disabled: boolean }) {
  const chosen = useRef(false);
  const quick = groups.flatMap(group => group.actions).filter(item => item.quick)
    .sort((a,b) => a.quick! - b.quick!);
  return <>
    <div className="desk-quick">
      {quick.map(({ label, hint, Icon, quick, run, pressed, disabled: unavailable }) => (
        <button key={label} type="button" className="desk-btn" data-rank={quick}
          title={hint} aria-pressed={pressed} disabled={disabled || unavailable} onClick={run}>
          <Icon size={16} strokeWidth={1.7} />{label}
        </button>
      ))}
    </div>
    <Popover.Root onOpenChange={open => { if (open) chosen.current = false; }}>
      <Popover.Trigger asChild>
        <button type="button" className="desk-btn desk-all" aria-label="全部工具" disabled={disabled}>
          <LayoutGrid size={16} strokeWidth={1.7}/><span>全部工具</span><ChevronDown size={13} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="desk-pop" aria-label="全部写作工具" align="center" sideOffset={9}
          collisionPadding={12} onCloseAutoFocus={event => {
            // 进入助手或审稿面板时，不要把焦点抢回触发按钮。
            if (chosen.current) event.preventDefault();
          }}>
          {groups.map(({ title, actions }) => !!actions.length && (
            <section key={title} aria-label={title}>
              <h3>{title}</h3>
              {actions.map(({ label, hint, Icon, run, pressed, disabled: unavailable }) => (
                <Popover.Close key={label} asChild>
                  <button type="button" disabled={disabled || unavailable} aria-label={label}
                    aria-pressed={pressed} onClick={() => { chosen.current = true; run(); }}>
                    <Icon aria-hidden size={17} strokeWidth={1.65} />
                    <span>{label}<small>{hint}</small></span>
                  </button>
                </Popover.Close>
              ))}
            </section>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </>;
}
