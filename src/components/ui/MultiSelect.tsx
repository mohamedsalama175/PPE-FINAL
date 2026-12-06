import * as React from 'react';
import { ChevronDown } from 'lucide-react';

export interface MultiOption { value: string; label: string; group?: string }

/** A dropdown of checkboxes. Empty selection means "all". */
export function MultiSelect({ label, options, value, onChange, width = 'w-44' }: {
  label: string; options: MultiOption[]; value: string[]; onChange: (v: string[]) => void; width?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter(x => x !== v) : [...value, v]);
  const summary = value.length === 0 ? 'All' : value.length === 1 ? options.find(o => o.value === value[0])?.label || '1 selected' : `${value.length} selected`;
  const groups = Array.from(new Set(options.map(o => o.group || '')));
  return (
    <div ref={ref} className={`relative ${width}`}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-label={label} aria-expanded={open}
        className="w-full flex items-center justify-between gap-1 px-2.5 py-1.5 text-xs border border-border rounded bg-surface hover:bg-canvas cursor-pointer">
        <span className="truncate"><span className="font-bold text-body">{label}: </span>{summary}</span>
        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-64 max-h-64 overflow-auto bg-surface border border-border rounded shadow-lg p-1.5 text-xs">
          {value.length > 0 && <button type="button" className="w-full text-start px-2 py-1 text-accent hover:underline cursor-pointer" onClick={() => onChange([])}>Clear (all)</button>}
          {options.length === 0 && <div className="px-2 py-1 text-body">Nothing to pick.</div>}
          {groups.map(g => (
            <div key={g}>
              {g && <div className="px-2 pt-1.5 text-[10px] font-bold uppercase tracking-wider text-body">{g}</div>}
              {options.filter(o => (o.group || '') === g).map(o => (
                <label key={o.value} className="flex items-center gap-2 px-2 py-1 hover:bg-canvas rounded cursor-pointer">
                  <input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
                  <span className="truncate">{o.label}</span>
                </label>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
