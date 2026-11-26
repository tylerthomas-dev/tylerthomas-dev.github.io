/**
 * Animation primitives for the portfolio.
 * Every effect checks `prefersReducedMotion()` and degrades to a static,
 * fully readable end state. Content is present in the HTML before JS runs.
 */

export const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (base, spread) => base + (Math.random() * 2 - 1) * spread;

/* ------------------------------------------------------------------ */
/* Typewriter                                                          */
/* ------------------------------------------------------------------ */
export function typewriter(el, cursor, phrases, opts = {}) {
  if (!el || !phrases.length) return;
  const o = { type: 68, typeSpread: 34, erase: 32, eraseSpread: 12, hold: 1900, gap: 420, ...opts };

  if (prefersReducedMotion()) {
    el.textContent = phrases[0];
    return;
  }

  let visible = true;
  const host = el.closest("section") || el;
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(host);
  }
  const waitUntilActive = async () => {
    while (document.hidden || !visible) await sleep(250);
  };

  const run = async () => {
    // Start from the server-rendered first phrase, so there is no flash of empty heading.
    let i = 0;
    el.textContent = phrases[0];
    await sleep(o.hold);
    for (;;) {
      await waitUntilActive();
      // Backspace current phrase
      const current = phrases[i];
      cursor?.classList.add("is-typing");
      for (let n = current.length; n >= 0; n--) {
        el.textContent = current.slice(0, n);
        await sleep(jitter(o.erase, o.eraseSpread));
      }
      cursor?.classList.remove("is-typing");
      await sleep(o.gap);
      i = (i + 1) % phrases.length;
      const next = phrases[i];
      cursor?.classList.add("is-typing");
      for (let n = 1; n <= next.length; n++) {
        el.textContent = next.slice(0, n);
        const ch = next[n - 1];
        let d = jitter(o.type, o.typeSpread);
        if (ch === " ") d *= 0.6;
        if (",.".includes(ch)) d += 180;
        await sleep(d);
      }
      cursor?.classList.remove("is-typing");
      await sleep(o.hold);
    }
  };
  run();
}

/* ------------------------------------------------------------------ */
/* Scroll reveal                                                       */
/* ------------------------------------------------------------------ */
export function revealOnScroll(selector = ".reveal") {
  const els = document.querySelectorAll(selector);
  if (!("IntersectionObserver" in window) || prefersReducedMotion()) {
    els.forEach((el) => el.classList.add("is-visible"));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add("is-visible");
          io.unobserve(e.target);
        }
      });
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }
  );
  els.forEach((el) => io.observe(el));
}

/* ------------------------------------------------------------------ */
/* Animated counters                                                   */
/* ------------------------------------------------------------------ */
const easeOutExpo = (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t));

export function animateCounters(selector = "[data-count]") {
  const els = [...document.querySelectorAll(selector)];
  const fmt = (el, v) => {
    const dec = Number(el.dataset.decimals || 0);
    el.textContent = v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  };
  const finish = (el) => {
    fmt(el, Number(el.dataset.count));
    el.closest(".metric")?.classList.add("is-counted");
  };
  if (!("IntersectionObserver" in window) || prefersReducedMotion()) {
    els.forEach(finish);
    return;
  }
  els.forEach((el) => fmt(el, 0));
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        const el = e.target;
        io.unobserve(el);
        const target = Number(el.dataset.count);
        const dur = 1700;
        const t0 = performance.now();
        el.closest(".metric")?.classList.add("is-counted");
        const tick = (now) => {
          const t = Math.min(1, (now - t0) / dur);
          fmt(el, target * easeOutExpo(t));
          if (t < 1) requestAnimationFrame(tick);
          else finish(el);
        };
        requestAnimationFrame(tick);
      });
    },
    { threshold: 0.4 }
  );
  els.forEach((el) => io.observe(el));
}

/* ------------------------------------------------------------------ */
/* Pointer-following card light                                        */
/* ------------------------------------------------------------------ */
export function cardLighting(selector = ".has-light") {
  if (window.matchMedia("(hover: none)").matches) return;
  document.querySelectorAll(selector).forEach((card) => {
    let raf = 0;
    card.addEventListener("pointermove", (ev) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${ev.clientX - r.left}px`);
        card.style.setProperty("--my", `${ev.clientY - r.top}px`);
      });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Timeline progress line + node activation                            */
/* ------------------------------------------------------------------ */
export function timeline(root) {
  if (!root) return;
  const fill = root.querySelector(".timeline__fill");
  const items = root.querySelectorAll(".tl-item");
  if (prefersReducedMotion() || !("IntersectionObserver" in window)) {
    items.forEach((i) => i.classList.add("is-visible"));
    if (fill) fill.style.transform = "scaleY(1)";
    return;
  }
  const io = new IntersectionObserver(
    (entries) => entries.forEach((e) => e.isIntersecting && e.target.classList.add("is-visible")),
    { rootMargin: "0px 0px -35% 0px" }
  );
  items.forEach((i) => io.observe(i));
  let ticking = false;
  const update = () => {
    ticking = false;
    const r = root.getBoundingClientRect();
    const anchor = window.innerHeight * 0.65;
    const p = Math.max(0, Math.min(1, (anchor - r.top) / r.height));
    if (fill) fill.style.transform = `scaleY(${p})`;
  };
  window.addEventListener("scroll", () => {
    if (!ticking) { ticking = true; requestAnimationFrame(update); }
  }, { passive: true });
  update();
}

/* ------------------------------------------------------------------ */
/* Hero pipeline: ERP → Extraction → Validation → Transformation → BI  */
/* ------------------------------------------------------------------ */
const LOG = [
  [0, '<span class="p">$</span> run pipeline <span class="dim">--source</span> erp.sales_orders'],
  [1, '<span class="dim">[extract]</span>   orders, BOMs, inventory snapshot <span class="ok">ok</span>'],
  [2, '<span class="dim">[validate]</span>  schema <span class="ok">✓</span> types <span class="ok">✓</span> duplicates <span class="warn">flagged</span>'],
  [3, '<span class="dim">[transform]</span> standardize units · join item master <span class="ok">ok</span>'],
  [4, '<span class="dim">[load]</span>      refresh BI dataset → dashboards <span class="ok">updated</span>'],
  [5, '<span class="ok">✓ pipeline complete</span> <span class="dim">· next run scheduled</span>'],
];

export function heroPipeline(root) {
  if (!root) return;
  const nodes = [...root.querySelectorAll(".node")];
  const packet = root.querySelector(".packet");
  const term = root.querySelector(".terminal");
  const statusText = (n, s) => { const t = n.querySelector(".node-status"); if (t) t.textContent = s; };
  const ys = nodes.map((n) => Number(n.dataset.y));

  const setState = (step) => {
    nodes.forEach((n, i) => {
      n.classList.toggle("is-active", i === step);
      n.classList.toggle("is-done", i < step);
      statusText(n, i < step ? "✓ done" : i === step ? "● running" : "queued");
    });
    if (packet) packet.setAttribute("transform", `translate(0 ${ys[Math.max(0, Math.min(step, ys.length - 1))]})`);
  };
  const writeLine = (html) => {
    const line = document.createElement("div");
    line.className = "terminal__line";
    line.innerHTML = html;
    term.appendChild(line);
    while (term.children.length > 6) term.firstElementChild.remove();
    return line;
  };

  if (prefersReducedMotion()) {
    setState(nodes.length);
    nodes.forEach((n) => statusText(n, "✓ done"));
    term.innerHTML = "";
    LOG.forEach(([, html]) => writeLine(html));
    return;
  }

  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(root);
  const active = async () => { while (document.hidden || !visible) await sleep(300); };

  const typeLine = async (html) => {
    const line = writeLine(html);
    // Reveal with a clip sweep so markup stays intact.
    line.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 520, easing: "steps(26)" });
    await sleep(560);
  };

  // Map each stage to its own log line (stage 0 = ERP source has no extra line).
  const stageLine = [null, LOG[1][1], LOG[2][1], LOG[3][1], LOG[4][1]];
  const run = async () => {
    for (;;) {
      term.innerHTML = "";
      setState(-1);
      await sleep(400);
      await active();
      await typeLine(LOG[0][1]);
      for (let s = 0; s < nodes.length; s++) {
        await active();
        setState(s);
        await sleep(700);
        if (stageLine[s]) await typeLine(stageLine[s]);
        else await sleep(300);
      }
      setState(nodes.length);
      await typeLine(LOG[5][1]);
      await sleep(3600);
    }
  };
  run();
}
