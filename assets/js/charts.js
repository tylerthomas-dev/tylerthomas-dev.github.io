/**
 * Chart.js loader + theming shared by the portfolio and project demos.
 * Chart.js is loaded lazily (only when a chart is about to be shown) so it
 * never blocks first paint. Colors come from CSS custom properties, so charts
 * follow the light/dark theme and re-theme live on toggle.
 */
import { prefersReducedMotion } from "./animations.js";

let loading = null;
const scriptURL = new URL("../vendor/chart.umd.min.js", import.meta.url).href;

export function loadChart() {
  if (window.Chart) return Promise.resolve(window.Chart);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = scriptURL;
      s.async = true;
      s.onload = () => { applyDefaults(window.Chart); resolve(window.Chart); };
      s.onerror = () => reject(new Error("Chart.js failed to load"));
      document.head.appendChild(s);
    });
  }
  return loading;
}

export const css = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function palette() {
  return {
    s1: css("--series-1"), s2: css("--series-2"), s3: css("--series-3"),
    good: css("--status-good"), warn: css("--status-warn"), bad: css("--status-bad"),
    text: css("--text"), text2: css("--text-2"), text3: css("--text-3"),
    grid: css("--chart-grid"), axis: css("--chart-axis"),
    surface: css("--surface-solid"), border: css("--border-strong"),
  };
}

/** Hex → rgba with alpha, for area washes. */
export function alpha(hex, a) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function applyDefaults(Chart) {
  const p = palette();
  Chart.defaults.font.family = css("--font-sans") || "Inter, system-ui, sans-serif";
  Chart.defaults.font.size = 11.5;
  Chart.defaults.color = p.text2;
  Chart.defaults.borderColor = p.grid;
  Chart.defaults.maintainAspectRatio = false;
  if (prefersReducedMotion()) Chart.defaults.animation = false;
  else Object.assign(Chart.defaults.animation, { duration: 700, easing: "easeOutQuart" });
  Chart.defaults.transitions.resize = { animation: { duration: 0 } };
  Chart.defaults.plugins.legend.display = false;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 8;
  Chart.defaults.plugins.legend.labels.boxHeight = 8;
  Chart.defaults.plugins.tooltip.backgroundColor = p.surface;
  Chart.defaults.plugins.tooltip.titleColor = p.text;
  Chart.defaults.plugins.tooltip.bodyColor = p.text2;
  Chart.defaults.plugins.tooltip.borderColor = p.border;
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
  Chart.defaults.plugins.tooltip.displayColors = true;
  Chart.defaults.plugins.tooltip.boxPadding = 4;
  Chart.defaults.elements.bar.borderRadius = 4;
  Chart.defaults.elements.bar.borderSkipped = "start";
  Chart.defaults.elements.line.borderWidth = 2;
  Chart.defaults.elements.point.radius = 0;
  Chart.defaults.elements.point.hoverRadius = 5;
  Chart.defaults.elements.point.hitRadius = 12;
}

/** Common axis styling: hairline grid, recessive ticks, no dual axes. */
export function axes({ yFormat, xGrid = false, yMin, yMax, stacked = false, horizontal = false } = {}) {
  const p = palette();
  const value = {
    beginAtZero: true,
    min: yMin, max: yMax, stacked,
    grid: { color: p.grid, drawTicks: false },
    border: { display: false },
    ticks: { color: p.text3, padding: 8, maxTicksLimit: 6, callback: yFormat ? (v) => yFormat(v) : undefined },
  };
  const cat = {
    stacked,
    grid: { display: xGrid, color: p.grid },
    border: { color: p.axis },
    ticks: { color: p.text3, padding: 6, maxRotation: 0, autoSkipPadding: 14, autoSkip: !horizontal },
  };
  return horizontal ? { x: value, y: cat } : { x: cat, y: value };
}

/** Re-theme every registered chart when the site theme changes. */
const registry = new Set();
export function track(chart, retheme) {
  registry.add({ chart, retheme });
  return chart;
}
document.addEventListener("themechange", () => {
  if (!window.Chart) return;
  applyDefaults(window.Chart);
  registry.forEach((entry) => {
    const { chart, retheme } = entry;
    if (!chart.canvas?.isConnected) { registry.delete(entry); return; }
    retheme?.(chart, palette());
    const p = palette();
    Object.values(chart.options.scales || {}).forEach((s) => {
      if (s.grid) s.grid.color = p.grid;
      if (s.ticks) s.ticks.color = p.text3;
      if (s.border && s.border.color) s.border.color = p.axis;
    });
    const t = chart.options.plugins?.tooltip;
    if (t) Object.assign(t, { backgroundColor: p.surface, titleColor: p.text, bodyColor: p.text2, borderColor: p.border });
    chart.update("none");
  });
});

export const fmt = {
  int: (v) => Math.round(v).toLocaleString("en-US"),
  compact: (v) => Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v),
  money: (v) => (Math.abs(v) >= 1e6
    ? "$" + (v / 1e6).toFixed(2) + "M"
    : Math.abs(v) >= 1e3 ? "$" + (v / 1e3).toFixed(1) + "K" : "$" + v.toFixed(0)),
  pct: (v, d = 1) => (v == null || Number.isNaN(v) ? "—" : (v * 100).toFixed(d) + "%"),
  days: (v, d = 1) => (v == null || Number.isNaN(v) ? "—" : v.toFixed(d) + " d"),
};

/**
 * Plugin: direct value labels at the tip of each bar (text ink, never series colour).
 * Enable per chart with options.plugins.barLabels = { format: (v, i) => string }.
 */
export const barLabels = {
  id: "barLabels",
  afterDatasetsDraw(chart, _args, opts) {
    if (!opts || !opts.format) return;
    const { ctx } = chart;
    const horizontal = chart.options.indexAxis === "y";
    const p = palette();
    ctx.save();
    ctx.font = `600 11px ${css("--font-sans") || "sans-serif"}`;
    ctx.fillStyle = p.text2;
    chart.data.datasets.forEach((ds, di) => {
      const meta = chart.getDatasetMeta(di);
      if (meta.hidden) return;
      meta.data.forEach((bar, i) => {
        const v = ds.data[i];
        if (v == null) return;
        const label = opts.format(v, i);
        if (horizontal) {
          ctx.textAlign = "left"; ctx.textBaseline = "middle";
          ctx.fillText(label, bar.x + 6, bar.y);
        } else {
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          ctx.fillText(label, bar.x, bar.y - 5);
        }
      });
    });
    ctx.restore();
  },
};
