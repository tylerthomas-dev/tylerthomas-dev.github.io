/**
 * Site chrome shared by every page: theme, navigation, scroll progress,
 * plus small utilities (downloads, toasts, SQL highlighting).
 */

const root = document.documentElement;

/* ---------- Theme ---------- */
function initTheme() {
  const btns = document.querySelectorAll("[data-theme-toggle]");
  const sync = () => {
    const dark = root.dataset.theme !== "light";
    btns.forEach((b) => {
      b.setAttribute("aria-pressed", String(!dark));
      b.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
    });
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#080b11" : "#f6f7fa");
  };
  btns.forEach((b) =>
    b.addEventListener("click", () => {
      const next = root.dataset.theme === "light" ? "dark" : "light";
      root.classList.add("theme-switching");
      root.dataset.theme = next;
      try { localStorage.setItem("theme", next); } catch { /* storage unavailable: preference lasts for this page only */ }
      sync();
      document.dispatchEvent(new CustomEvent("themechange", { detail: next }));
      setTimeout(() => root.classList.remove("theme-switching"), 450);
    })
  );
  sync();
}

/* ---------- Navigation ---------- */
function initNav() {
  const nav = document.querySelector(".nav");
  if (!nav) return;
  const onScroll = () => nav.classList.toggle("is-scrolled", window.scrollY > 8);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  const btn = nav.querySelector(".nav__menu-btn");
  const links = nav.querySelector(".nav__links");
  if (btn && links) {
    const close = () => { nav.classList.remove("is-open"); btn.setAttribute("aria-expanded", "false"); };
    btn.addEventListener("click", () => {
      const open = !nav.classList.contains("is-open");
      nav.classList.toggle("is-open", open);
      btn.setAttribute("aria-expanded", String(open));
      if (open) links.querySelector("a")?.focus();
    });
    links.addEventListener("click", (e) => { if (e.target.closest("a")) close(); });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && nav.classList.contains("is-open")) { close(); btn.focus(); }
    });
    window.matchMedia("(min-width: 861px)").addEventListener("change", (m) => m.matches && close());
  }
}

/** Highlight the nav link for the section currently in view. */
export function initActiveSection() {
  const links = [...document.querySelectorAll('.nav__link[href^="#"]')];
  const map = new Map(links.map((a) => [a.getAttribute("href").slice(1), a]));
  const sections = [...map.keys()].map((id) => document.getElementById(id)).filter(Boolean);
  if (!("IntersectionObserver" in window) || !sections.length) return;
  const setActive = (id) => links.forEach((a) => {
    const on = a.getAttribute("href") === "#" + id;
    a.classList.toggle("is-active", on);
    if (on) a.setAttribute("aria-current", "location"); else a.removeAttribute("aria-current");
  });
  const io = new IntersectionObserver(
    (entries) => entries.forEach((e) => e.isIntersecting && setActive(e.target.id)),
    { rootMargin: "-45% 0px -50% 0px" }
  );
  sections.forEach((s) => io.observe(s));
}

/* ---------- Scroll progress ---------- */
function initScrollProgress() {
  const bar = document.querySelector(".scroll-progress");
  if (!bar) return;
  let ticking = false;
  const update = () => {
    ticking = false;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    bar.style.transform = `scaleX(${max > 0 ? Math.min(1, window.scrollY / max) : 0})`;
  };
  window.addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  window.addEventListener("resize", update, { passive: true });
  update();
}

export function initChrome() {
  initTheme();
  initNav();
  initScrollProgress();
  const y = document.querySelector("[data-year]");
  if (y) y.textContent = String(new Date().getFullYear());
  window.__ttReady = true;
}

/* ---------- Utilities ---------- */
export function downloadText(filename, text, type = "text/csv;charset=utf-8") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let toastTimer;
export function toast(message) {
  let el = document.querySelector(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add("is-shown");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-shown"), 2600);
}

export const escapeHTML = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SQL_KW = /\b(SELECT|FROM|WHERE|JOIN|LEFT|INNER|CROSS|ON|GROUP|BY|ORDER|HAVING|WITH|AS|CASE|WHEN|THEN|ELSE|END|AND|OR|NOT|IN|IS|NULL|DISTINCT|LIMIT|OVER|PARTITION|ROWS|BETWEEN|PRECEDING|CURRENT|ROW|WINDOW|DESC|ASC|UNION|ALL|INSERT|INTO|VALUES|CREATE|TABLE|PRIMARY|KEY|DATE|INTEGER|TEXT|REAL)\b/g;
const SQL_FN = /\b(COUNT|SUM|AVG|MIN|MAX|ROUND|RANK|DENSE_RANK|ROW_NUMBER|LAG|LEAD|NTILE|COALESCE|julianday|strftime|date|datetime|CAST|NULLIF)(?=\s*\()/g;

/** Tiny, safe SQL highlighter (escapes first, then wraps tokens). */
export function highlightSQL(sql) {
  return sql.split("\n").map((line) => {
    const ci = line.indexOf("--");
    const code = ci >= 0 ? line.slice(0, ci) : line;
    const comment = ci >= 0 ? line.slice(ci) : "";
    let h = escapeHTML(code)
      .replace(/(&#39;[^&]*?&#39;)/g, '<span class="str">$1</span>')
      .replace(SQL_FN, '<span class="fn">$1</span>')
      .replace(SQL_KW, '<span class="kw">$1</span>')
      .replace(/(?<![#\w.])(\d+(?:\.\d+)?)\b(?![^<]*>)/g, '<span class="num">$1</span>');
    if (comment) h += `<span class="cm">${escapeHTML(comment)}</span>`;
    return h;
  }).join("\n");
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("Copied to clipboard"); }
  catch { toast("Copy failed — select the text manually"); }
}

/**
 * Tabbed viewer for a .sql file split on "-- name: <id>" markers.
 * Shared by the supply chain and A/B testing pages (keyboard: ←/→ between tabs).
 */
export async function initSQLViewer(url, { tabs, code, copy, initial = 0 }) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    const parts = (await res.text()).split(/^-- name:\s*(\w+)\s*$/m);
    const queries = [];
    for (let i = 1; i < parts.length; i += 2) queries.push([parts[i], parts[i + 1].trim()]);
    let active = 0;
    const show = (i) => {
      active = i;
      [...tabs.children].forEach((t, j) => { t.setAttribute("aria-selected", String(j === i)); t.tabIndex = j === i ? 0 : -1; });
      code.innerHTML = `<code>${highlightSQL(queries[i][1])}</code>`;
      code.setAttribute("aria-labelledby", tabs.children[i].id);
    };
    tabs.innerHTML = queries.map(([name]) =>
      `<button class="tab" role="tab" type="button" id="tab-${name}" aria-controls="${code.id}">${name}</button>`).join("");
    [...tabs.children].forEach((t, i) => t.addEventListener("click", () => show(i)));
    tabs.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const n = (active + (e.key === "ArrowRight" ? 1 : -1) + queries.length) % queries.length;
      show(n);
      tabs.children[n].focus();
    });
    copy?.addEventListener("click", () => copyText(queries[active][1]));
    show(Math.min(initial, queries.length - 1));
  } catch {
    code.textContent = "Could not load the SQL file. It is available in the GitHub repository.";
  }
}
