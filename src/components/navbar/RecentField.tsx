// A link setting's text field (a bridge URL, a TCP host:port, a UDP port) that is also the list of recent ones: it
// opens on focus (or ↓) with the recent entries for this kind of link, narrows them by fuzzy find as you type, and
// fills itself with the one picked (click, or ↑/↓ and Enter). An entry's × forgets it. With no recent entries it's a
// plain field.

import React, { useId, useMemo, useRef, useState } from 'react';

import { History, X } from 'lucide-react';

import { fuzzyFilter } from '../../lib/recentLinks';
import { Input } from '../ui/input';

export interface RecentOption {
  key: string;
  /** What the list shows (a pairing token masked). */
  label: string;
  /** What the field gets when it's picked. */
  value: string;
}

interface RecentFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: string;
  onValueChange: (value: string) => void;
  options: RecentOption[];
  onForget: (key: string) => void;
  /** What the field shows while it isn't being edited (a pairing token masked). */
  mask?: (value: string) => string;
}

export const RecentField: React.FC<RecentFieldProps> = ({
  value,
  onValueChange,
  options,
  onForget,
  mask,
  className,
  disabled,
  onKeyDown,
  ...inputProps
}) => {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  // What's been typed since the list opened: the list narrows to it. Until then (just focused) it shows every entry.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const shown = useMemo(() => fuzzyFilter(options, query ?? '', (o) => o.label), [options, query]);
  const listOpen = open && !disabled && shown.length > 0;

  const pick = (o: RecentOption) => {
    onValueChange(o.value);
    setOpen(false);
    setQuery(null);
    setActive(-1);
  };

  const keyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!options.length) return;
      e.preventDefault();
      if (!listOpen) {
        setOpen(true);
        setActive(0);
        return;
      }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (a + step + shown.length) % shown.length);
    } else if (e.key === 'Enter' && listOpen && active >= 0 && shown[active]) {
      // Picks the entry rather than submitting the form (Connect stays one more Enter away).
      e.preventDefault();
      pick(shown[active]);
    } else if (e.key === 'Escape' && listOpen) {
      // Closes the list, not the dialog.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
    onKeyDown?.(e);
  };

  return (
    <div className="relative">
      <Input
        {...inputProps}
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={listOpen}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={listOpen && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        value={focused || !mask ? value : mask(value)}
        onFocus={() => {
          setFocused(true);
          setOpen(true);
          setQuery(null);
          setActive(-1);
        }}
        onBlur={() => {
          setFocused(false);
          setOpen(false);
        }}
        onChange={(e) => {
          onValueChange(e.target.value);
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={keyDown}
        className={`${options.length ? 'pr-8' : ''} ${className ?? ''}`}
      />
      {options.length > 0 && (
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          // Keeps the field's focus (a click elsewhere would blur it and close the list).
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            inputRef.current?.focus();
            setOpen((o) => !o);
            setQuery(null);
          }}
          className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:pointer-events-none"
          title="Recent connections"
          aria-label="Recent connections"
        >
          <History className="h-3.5 w-3.5" />
        </button>
      )}
      {listOpen && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Recent connections"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900/95 p-1 shadow-xl backdrop-blur-sm"
          // A click in the list keeps the field focused, so the list stays until something is picked.
          onMouseDown={(e) => e.preventDefault()}
        >
          <li className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Recent</li>
          {shown.map((o, i) => (
            <li
              key={o.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(o)}
              className={`group flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 font-mono text-xs ${
                i === active ? 'bg-sky-500/15 text-sky-100' : 'text-zinc-300'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  onForget(o.key);
                }}
                className="shrink-0 rounded p-0.5 text-zinc-500 opacity-0 hover:bg-zinc-800 hover:text-zinc-200 group-hover:opacity-100 group-aria-selected:opacity-100"
                title="Forget this one"
                aria-label={`Forget ${o.label}`}
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
