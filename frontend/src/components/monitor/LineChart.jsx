import { useId } from 'react';

// A small dependency-free line chart. The SVG only draws; every number the reader needs is also real text (labels and a table-like
// summary), so nothing depends on colour or on reading pixels. Gaps (null) break the line instead of drawing a false zero.
const W = 600;
const H = 140;
const STROKES = ['stroke-indigo-600 dark:stroke-indigo-300', 'stroke-emerald-700 dark:stroke-emerald-300', 'stroke-amber-600 dark:stroke-amber-300', 'stroke-rose-600 dark:stroke-rose-300'];
// Tailwind only generates classes it can read literally, so every colour is spelled out (never built from pieces).
const DOTS = ['fill-indigo-600 dark:fill-indigo-300', 'fill-emerald-700 dark:fill-emerald-300', 'fill-amber-600 dark:fill-amber-300', 'fill-rose-600 dark:fill-rose-300'];
const SWATCH = ['bg-indigo-600 dark:bg-indigo-300', 'bg-emerald-700 dark:bg-emerald-300', 'bg-amber-600 dark:bg-amber-300', 'bg-rose-600 dark:bg-rose-300'];

const short = (iso, spanMs) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return spanMs > 36 * 3600e3 ? `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${time}` : time;
};

export default function LineChart({ title, unit = '', series, max = null, threshold = null, format = (v) => String(v) }) {
  const id = useId();
  const all = series.flatMap((s) => s.points.filter((p) => p.v !== null && p.v !== undefined));
  if (all.length === 0) {
    return <div className="rounded-md border border-dashed border-slate-300 p-3 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300"><strong className="font-medium">{title}</strong>: sem dados neste período.</div>;
  }
  const times = all.map((p) => new Date(p.t).getTime());
  const t0 = Math.min(...times); const t1 = Math.max(...times);
  const top = max ?? Math.max(1, ...all.map((p) => p.v)) * 1.15;
  const x = (t) => (t1 === t0 ? W / 2 : ((new Date(t).getTime() - t0) / (t1 - t0)) * W);
  const y = (v) => H - (Math.min(v, top) / top) * H;
  const paths = series.map((s) => {
    let d = ''; let pen = false;
    for (const p of s.points) {
      if (p.v === null || p.v === undefined) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)} `; pen = true;
    }
    return d.trim();
  });
  const summary = series.map((s) => {
    const vals = s.points.map((p) => p.v).filter((v) => v !== null && v !== undefined);
    if (!vals.length) return `${s.label}: sem dados`;
    return `${s.label}: último ${format(vals[vals.length - 1])}, mínimo ${format(Math.min(...vals))}, máximo ${format(Math.max(...vals))}`;
  }).join('. ');
  return (
    <figure className="space-y-1">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <strong className="font-medium">{title}</strong>
        <span className="flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-300">
          {series.map((s, i) => <span key={s.label} className="inline-flex items-center gap-1"><span className={`inline-block h-2 w-3 rounded-sm ${SWATCH[i % SWATCH.length]}`} aria-hidden="true" />{s.label}</span>)}
        </span>
      </figcaption>
      <div className="flex gap-2">
        <div className="flex w-12 flex-col justify-between text-right text-[11px] text-slate-500 dark:text-slate-400" aria-hidden="true"><span>{format(top)}{unit}</span><span>0</span></div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-labelledby={`${id}-t`} className="h-32 w-full min-w-0 rounded-sm bg-slate-50 dark:bg-slate-800/60">
          <title id={`${id}-t`}>{`${title}. ${summary}`}</title>
          {[0.5].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} className="stroke-slate-200 dark:stroke-slate-700" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
          {threshold !== null && threshold <= top && <line x1="0" x2={W} y1={y(threshold)} y2={y(threshold)} className="stroke-red-400 dark:stroke-red-300" strokeWidth="1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
          {paths.map((d, i) => d && <path key={series[i].label} d={d} fill="none" className={STROKES[i % STROKES.length]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
          {series.map((s, i) => s.points.length === 1 && s.points[0].v !== null && <circle key={`dot-${s.label}`} cx={x(s.points[0].t)} cy={y(s.points[0].v)} r="3" className={DOTS[i % DOTS.length]} />)}
        </svg>
      </div>
      <div className="ml-14 flex justify-between text-[11px] text-slate-500 dark:text-slate-400" aria-hidden="true"><span>{short(new Date(t0).toISOString(), t1 - t0)}</span><span>{short(new Date(t1).toISOString(), t1 - t0)}</span></div>
    </figure>
  );
}
