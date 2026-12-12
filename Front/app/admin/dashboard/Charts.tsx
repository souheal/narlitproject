import { useId, useState } from "react";
import { BookOpen, ChartColumn, Users } from "lucide-react";
import s from "./dashboard.module.css";

type Daily = { date: string; count: number };
export type Charts = {
  users_by_day: Daily[];
  reads_by_day: Daily[];
  revenue_by_month: { month: string; amount: number }[];
};

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const integer = (n: number) => n.toLocaleString("en-US");

type Point = { key: string; label: string; value: number };
type PlotProps = {
  points: Point[];
  name: string;
  format?: (value: number) => string;
  kind: "reads" | "signups" | "revenue";
};

// Four evenly spaced intervals, rounded up to whole counts (or whole cents for revenue).
function tickStep(max: number, money: boolean) {
  const unit = money ? 100 : 1;
  const raw = Math.max(1, Math.ceil(max * unit / 4));
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const factor = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * magnitude >= raw) ?? 10;
  return Math.ceil(factor * magnitude) / unit;
}

function Plot({ points, name, format = integer, kind }: PlotProps) {
  const id = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const bars = kind === "revenue";
  const max = Math.max(0, ...points.map(p => p.value));
  if (!max) {
    const Icon = bars ? ChartColumn : kind === "reads" ? BookOpen : Users;
    return <div className={s.blank}>
      <Icon size={26} aria-hidden />
      <span>{!points.length ? "No data available" : bars ? "No payments in the last six months" : "No " + kind + " in the last 30 days"}</span>
    </div>;
  }

  const step = tickStep(max, bars);
  const ticks = [4, 3, 2, 1, 0].map(n => n * step);
  const last = points.length - 1;
  const x = (i: number) => bars ? (i + .5) * 100 / points.length : last === 0 ? 50 : i * 100 / last;
  const height = (i: number) => points[i].value / ticks[0] * 100;
  const line = points.map((_, i) => (i === 0 ? "M" : "L") + x(i) + " " + (100 - height(i))).join(" ");
  const selected = cursor !== null && points[cursor] ? cursor : null;
  const index = selected ?? last;
  const valueText = (i: number) => points[i].key + ", " + format(points[i].value);
  const labels = bars ? points.map((_, i) => i) : Array.from(new Set([0, .25, .5, .75, 1].map(f => Math.round(f * last))));

  return (
    <div className={s.chart} data-kind={kind}>
      <div aria-hidden className={s.ticks}>
        {ticks.map(t => <span key={t}>{compact.format(t)}</span>)}
      </div>
      <div className={s.plot} role="slider" tabIndex={0} aria-label={name + " by " + (bars ? "month" : "day")}
        aria-valuemin={0} aria-valuemax={last} aria-valuenow={index} aria-valuetext={valueText(index)}
        onKeyDown={event => {
          const keys: Record<string, number> = {
            ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last,
          };
          if (event.key === "Escape") setCursor(null);
          if (!Object.hasOwn(keys, event.key)) return;
          event.preventDefault();
          setCursor(Math.max(0, Math.min(last, keys[event.key])));
        }}
        onFocus={() => setCursor(current => current ?? last)} onBlur={() => setCursor(null)}
        onPointerDown={move} onPointerMove={move}
        onPointerLeave={e => { if (e.pointerType === "mouse") setCursor(null); }}>
        {ticks.map((t, i) => <span aria-hidden key={t} className={s.guide} style={{ top: i * 25 + "%" }} />)}
        {bars ? (
          <div className={s.columns} aria-hidden>
            {points.map((p, i) => <div key={p.key} data-active={i === index} style={{ height: height(i) + "%" }} />)}
          </div>
        ) : (
          <svg className={s.line} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <defs>
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                <stop stopColor="currentColor" stopOpacity=".24" />
                <stop offset="1" stopColor="currentColor" stopOpacity=".015" />
              </linearGradient>
            </defs>
            <path d={line + " L100 100 L0 100 Z"} fill={"url(#" + id + ")"} />
            <path d={line} fill="none" stroke="currentColor" strokeWidth="2.7" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {!bars && <span className={s.point} style={{ left: x(index) + "%", bottom: height(index) + "%" }} />}
        {selected !== null && <>
          {!bars && <span className={s.indicator} style={{ left: x(index) + "%" }} />}
          <span className={s.tooltip} style={{ left: "clamp(58px, " + x(index) + "%, 100% - 58px)" }}>
            {points[index].label} <b>{format(points[index].value)}</b>
          </span>
        </>}
        {labels.map(i => <span aria-hidden className={s.axis} key={i} style={{ left: x(i) + "%" }}>{points[i].label}</span>)}
      </div>
    </div>
  );

  function move(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const fraction = (e.clientX - rect.left) / rect.width;
    const i = bars ? Math.floor(fraction * points.length) : Math.round(fraction * last);
    setCursor(Math.max(0, Math.min(last, i)));
  }
}

export function Trends({ charts, money, currency }: { charts: Charts; money: (n: number) => string; currency: string }) {
  const [mode, setMode] = useState<"reads" | "signups">("reads");
  const daily = (mode === "reads" ? charts.reads_by_day : charts.users_by_day).map(d => ({
    key: d.date, label: shortDate.format(new Date(d.date)), value: d.count,
  }));
  const revenue = charts.revenue_by_month.map(m => ({ key: m.month, label: m.month.slice(-3), value: Number(m.amount) }));
  return (
    <div className={s.charts}>
      <section className={s.panel} aria-label="Audience">
        <header className={s.panelHead}>
          <h2>Audience</h2>
          <div className={s.switch} role="group" aria-label="Audience metric">
            <button aria-pressed={mode === "reads"} onClick={() => setMode("reads")}>Reads</button>
            <button aria-pressed={mode === "signups"} onClick={() => setMode("signups")}>Signups</button>
          </div>
        </header>
        <p className={s.caption} aria-live="polite"><b>{daily.length ? integer(daily.reduce((sum, p) => sum + p.value, 0)) : "—"}</b> {mode} in the last 30 days</p>
        <Plot key={mode} points={daily} kind={mode} name={mode === "reads" ? "Reads" : "Signups"} />
      </section>
      <section className={s.panel} aria-label="Revenue">
        <header className={s.panelHead}><h2>Revenue</h2><span className={s.currency}>{currency}</span></header>
        <p className={s.caption}><b>{revenue.length ? money(revenue.reduce((sum, p) => sum + p.value, 0)) : "—"}</b> in the last 6 months</p>
        <Plot points={revenue} kind="revenue" name="Revenue" format={money} />
      </section>
    </div>
  );
}
