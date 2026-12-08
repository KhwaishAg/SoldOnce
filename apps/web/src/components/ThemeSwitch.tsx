import { Monitor, Moon, Sun } from 'lucide-react';
import { ThemePreference, useTheme } from '../lib/theme';

const OPTIONS: Array<{ value: ThemePreference; label: string; Icon: typeof Sun }> = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
];

export function ThemeSwitch() {
  const [pref, setPref] = useTheme();
  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="flex gap-1 rounded-[var(--radius-control)] bg-black/30 p-1"
    >
      {OPTIONS.map(({ value, label, Icon }) => (
        <button
          key={value}
          role="radio"
          aria-checked={pref === value}
          title={label}
          onClick={() => setPref(value)}
          className={`pressable flex flex-1 items-center justify-center gap-1.5 rounded-[5px] px-2 py-1.5 text-xs ${
            pref === value
              ? 'bg-sidebar-text text-sidebar'
              : 'text-sidebar-text/80 hover:text-sidebar-text'
          }`}
        >
          <Icon aria-hidden className="size-3.5" />
          {label}
        </button>
      ))}
    </div>
  );
}
