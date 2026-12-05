import * as React from 'react';
import { format } from 'date-fns';

export interface MovementDay { date: Date; issued: number; returned: number; scrapped: number }
export type Layer = 'issued' | 'returned' | 'scrapped';

export const LAYER_COLORS: Record<Layer, string> = { issued: '#2563eb', returned: '#16a34a', scrapped: '#dc2626' };
const LAYERS: Layer[] = ['issued', 'returned', 'scrapped'];

/**
 * BD-I490: stacked area chart of daily movements. Hover shows the exact day, a drag across the chart zooms to that window
 * (Reset Zoom brings it back). Hidden layers are removed and the scale recalculates.
 */
export function MovementTrendChart({ days, visible }: { days: MovementDay[]; visible: Record<Layer, boolean> }) {
  const [zoom, setZoom] = React.useState<[number, number] | null>(null);
  const [drag, setDrag] = React.useState<{ from: number; to: number } | null>(null);
  const [hover, setHover] = React.useState<number | null>(null);
  const ref = React.useRef<SVGSVGElement>(null);

  // A new data window starts unzoomed.
  React.useEffect(() => { setZoom(null); setDrag(null); }, [days]);

  const shown = zoom ? days.slice(zoom[0], zoom[1] + 1) : days;
  const W = 800, H = 260, PL = 36, PR = 8, PT = 10, PB = 24;
  const n = shown.length;
  const x = (i: number) => PL + (n <= 1 ? 0 : (i / (n - 1)) * (W - PL - PR));
  const totals = shown.map(d => LAYERS.reduce((s, l) => s + (visible[l] ? d[l] : 0), 0));
  const max = Math.max(1, ...totals);
  const y = (v: number) => PT + (1 - v / max) * (H - PT - PB);
  const empty = shown.every(d => LAYERS.every(l => d[l] === 0));

  // cumulative tops per layer, bottom layer first
  const order = LAYERS.filter(l => visible[l]);
  const tops: Record<string, number[]> = {};
  let run = shown.map(() => 0);
  for (const l of order) {
    run = run.map((v, i) => v + shown[i][l]);
    tops[l] = run;
  }
  const area = (l: Layer) => {
    const idx = order.indexOf(l);
    const top = tops[l];
    const base = idx === 0 ? shown.map(() => 0) : tops[order[idx - 1]];
    const up = top.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    const down = base.map((v, i) => `${x(i)},${y(v)}`).reverse().join(' ');
    return `${up} ${down}`;
  };

  const indexAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    return Math.max(0, Math.min(n - 1, Math.round(((px - PL) / (W - PL - PR)) * (n - 1))));
  };

  const finishDrag = () => {
    if (drag && Math.abs(drag.to - drag.from) >= 1) {
      const a = Math.min(drag.from, drag.to), b = Math.max(drag.from, drag.to);
      const base = zoom ? zoom[0] : 0;
      setZoom([base + a, base + b]);
    }
    setDrag(null);
  };

  const h = hover !== null ? shown[hover] : null;
  // distinct tick values, so a small scale (max 1) does not repeat labels or keys
  const ticks = Array.from(new Set([0, 0.25, 0.5, 0.75, 1].map(f => Math.round(max * f))));
  const labelEvery = Math.max(1, Math.ceil(n / 8));

  return (
    <div className="relative">
      {zoom && (
        <button type="button" onClick={() => setZoom(null)} className="absolute end-0 -top-8 text-[11px] font-bold px-2 py-1 border border-border rounded bg-surface hover:bg-canvas cursor-pointer">Reset Zoom</button>
      )}
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-64 select-none"
        onMouseDown={e => { const i = indexAt(e.clientX); setDrag({ from: i, to: i }); }}
        onMouseMove={e => { const i = indexAt(e.clientX); setHover(i); if (drag) setDrag({ ...drag, to: i }); }}
        onMouseUp={finishDrag}
        onMouseLeave={() => { setHover(null); setDrag(null); }}
        role="img"
        aria-label="Stock movement trend"
      >
        {ticks.map(t => (
          <g key={t}>
            <line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth={1} />
            <text x={PL - 4} y={y(t) + 3} fontSize={9} textAnchor="end" fill="#6b7280">{t}</text>
          </g>
        ))}
        {order.map(l => (
          <polygon key={l} points={area(l)} fill={LAYER_COLORS[l]} fillOpacity={0.8} style={{ transition: 'all 200ms' }} />
        ))}
        {shown.map((d, i) => (i % labelEvery === 0 ? (
          <text key={i} x={x(i)} y={H - 8} fontSize={9} textAnchor="middle" fill="#6b7280">{format(d.date, 'MMM d')}</text>
        ) : null))}
        {drag && (
          <rect x={x(Math.min(drag.from, drag.to))} y={PT} width={Math.abs(x(drag.to) - x(drag.from))} height={H - PT - PB} fill="#2563eb" fillOpacity={0.12} />
        )}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PT} y2={H - PB} stroke="#111827" strokeOpacity={0.4} strokeDasharray="3 3" />}
        {empty && (
          <text x={W / 2} y={H / 2} fontSize={16} textAnchor="middle" fill="#9ca3af" fontWeight={700}>No activity found</text>
        )}
      </svg>
      {h && hover !== null && (
        <div
          className="absolute pointer-events-none bg-ink text-white text-[10px] p-2 rounded shadow-lg z-10 whitespace-nowrap"
          style={{ left: `${Math.min(80, (x(hover) / W) * 100)}%`, top: 4 }}
        >
          <div className="font-bold border-b border-white/20 pb-0.5 mb-0.5">{format(h.date, 'EEE, MMM d yyyy')}</div>
          <div>Issued: {h.issued}</div>
          <div>Returned: {h.returned}</div>
          <div>Scrapped: {h.scrapped}</div>
        </div>
      )}
    </div>
  );
}
