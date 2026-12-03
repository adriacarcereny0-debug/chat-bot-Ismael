"use client";
import { useState } from "react";

/**
 * Columnas de una sola serie (sin leyenda: el título la nombra). Columnas ≤ 24 px,
 * extremo redondeado de 4 px, separación de 2 px, rejilla fina y tooltip al pasar.
 * Incluye vista de tabla accesible.
 */
export function ColumnChart({ data, label, format = (n) => n.toLocaleString("es-ES"), height = 140 }: { data: { key: string; label: string; value: number }[]; label: string; format?: (n: number) => string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const peak = data.reduce((a, d, i) => (d.value > data[a].value ? i : a), 0);
  return (
    <figure className="m-0 pt-3">
      <div className="relative flex gap-2" style={{ height }} role="img" aria-label={`${label}: máximo ${format(max)}`}>
        <div className="relative w-8 shrink-0 text-right text-[11px] text-ink-3 tabular">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ bottom: `${(t / top) * 100}%` }}>
              {compact(t)}
            </span>
          ))}
        </div>
        <div className="relative flex-1">
          {ticks.map((t) => (
            <div key={t} className="absolute inset-x-0 h-px bg-[var(--color-chart-grid)]" style={{ bottom: `${(t / top) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex items-end gap-[2px]">
            {data.map((d, i) => (
              <div
                key={d.key}
                className="relative flex h-full flex-1 items-end justify-center"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                tabIndex={0}
                aria-label={`${d.label}: ${format(d.value)}`}
              >
                <div
                  className="w-full max-w-6 rounded-t-[4px] transition-opacity"
                  style={{ height: `${(d.value / top) * 100}%`, minHeight: d.value > 0 ? 2 : 0, background: "var(--color-chart-1)", opacity: hover === null || hover === i ? 1 : 0.45 }}
                />
                {i === peak && d.value > 0 && hover === null && (
                  <span className="absolute text-[11px] font-medium text-ink tabular" style={{ bottom: `calc(${(d.value / top) * 100}% + 3px)` }}>
                    {format(d.value)}
                  </span>
                )}
                {hover === i && (
                  <div className="pointer-events-none absolute bottom-full z-10 mb-1 rounded-md border border-line bg-surface px-2 py-1 text-[12px] whitespace-nowrap shadow-sm">
                    <span className="text-ink-2">{d.label}</span> <span className="font-medium tabular">{format(d.value)}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-1.5 ml-10 flex justify-between text-[11px] text-ink-3">
        <span>{data[0]?.label}</span>
        <span>{data[data.length - 1]?.label}</span>
      </div>
      <details className="mt-2 text-[12px] text-ink-2">
        <summary className="cursor-pointer select-none hover:text-ink">Ver tabla</summary>
        <table className="mt-1.5 w-full max-w-xs">
          <tbody>
            {data.map((d) => (
              <tr key={d.key}>
                <td className="py-0.5">{d.label}</td>
                <td className="py-0.5 text-right tabular">{format(d.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function niceStep(max: number) {
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}
function compact(n: number) {
  return n >= 10000 ? `${Math.round(n / 1000)}K` : n.toLocaleString("es-ES");
}

/** Barras horizontales (magnitud por categoría), valor al final de cada barra. */
export function BarList({ data, format = (n) => n.toLocaleString("es-ES") }: { data: { label: string; value: number; href?: string }[]; format?: (n: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <ul className="grid gap-2">
      {data.map((d) => (
        <li key={d.label} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-[12.5px]">
          <span className="truncate text-ink-2" title={d.label}>
            {d.label}
          </span>
          <span className="h-3">
            <span className="block h-3 rounded-r-[4px]" style={{ width: `${Math.max((d.value / max) * 100, d.value ? 1.5 : 0)}%`, background: "var(--color-chart-1)" }} />
          </span>
          <span className="text-right font-medium tabular">{format(d.value)}</span>
        </li>
      ))}
    </ul>
  );
}
