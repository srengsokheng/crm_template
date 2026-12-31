import { useState } from 'react';
import { shortcutsOn, turnShortcuts } from '../../lib/shortcuts.ts';
import { Card } from '../../components/ui/primitives.tsx';
import { Switch } from '../../components/ui/controls.tsx';

const KEYS = [['N', 'New record in the list you’re looking at, or the New menu'], ['E', 'Edit the record that’s open'], ['/', 'Search in the list, or everywhere']] as const;
const Key = ({ children }: { children: string }) => <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded border border-base bg-[var(--surface-2)] px-1.5 font-sans text-xs font-medium">{children}</kbd>;

/** The keyboard shortcuts, and a switch for the single keys. */
export function ShortcutsCard() {
  const [on, setOn] = useState(shortcutsOn);
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  return (
    <Card title="Keyboard shortcuts">
      <div className="max-w-md space-y-3">
        <Switch checked={on} onChange={(v) => { turnShortcuts(v); setOn(v); }} label="Single-key shortcuts" hint="Turn them off if keys do things you didn’t mean. Saved on this device." />
        <dl className="space-y-2 text-sm">
          {KEYS.map(([k, text]) => <div key={k} className={on ? 'flex items-center gap-3' : 'flex items-center gap-3 text-muted'}><dt className="w-16 shrink-0"><Key>{k}</Key></dt><dd>{text}{!on && ' (off)'}</dd></div>)}
          <div className="flex items-center gap-3"><dt className="flex w-16 shrink-0 gap-1"><Key>{mac ? '⌘' : 'Ctrl'}</Key><Key>K</Key></dt><dd>Search everywhere, always on</dd></div>
          <div className="flex items-center gap-3"><dt className="flex w-16 shrink-0 gap-1"><Key>{mac ? '⌥' : 'Alt'}</Key><Key>T</Key></dt><dd>Go to the latest message, for example to “Undo”</dd></div>
        </dl>
      </div>
    </Card>
  );
}
