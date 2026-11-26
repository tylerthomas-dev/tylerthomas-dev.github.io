/**
 * Regenerates derived assets from the site itself (run after content changes):
 *   assets/resume/Tyler-Thomas-Resume.pdf   ← resume.html (print stylesheet)
 *   assets/images/og-image.png              ← scripts/og-image.html
 *   assets/images/apple-touch-icon.png, favicon-32.png ← assets/images/favicon.svg
 *   assets/images/screenshots/*.png         ← live pages (for the README)
 *
 * Requires Playwright with Chromium. Start a server at the repo root first:
 *   python3 -m http.server 8000 &   node scripts/render_assets.cjs [baseURL]
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const BASE = (process.argv[2] || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = (p) => path.join(ROOT, p);

(async () => {
  const browser = await chromium.launch();

  // Résumé PDF
  const r = await browser.newPage();
  await r.goto(`${BASE}/resume.html`, { waitUntil: "networkidle" });
  await r.emulateMedia({ media: "print" });
  await r.pdf({ path: out("assets/resume/Tyler-Thomas-Resume.pdf"), format: "Letter", printBackground: true, preferCSSPageSize: true });
  console.log("✓ résumé PDF");

  // Social image
  const og = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await og.goto(`${BASE}/scripts/og-image.html`, { waitUntil: "networkidle" });
  await og.evaluate(() => document.fonts.ready);
  await og.screenshot({ path: out("assets/images/og-image.png") });
  console.log("✓ og-image.png");

  // PNG icons from the SVG favicon
  const svg = fs.readFileSync(out("assets/images/favicon.svg"), "utf8");
  for (const [size, file] of [[180, "assets/images/apple-touch-icon.png"], [32, "assets/images/favicon-32.png"]]) {
    const p = await browser.newPage({ viewport: { width: size, height: size } });
    await p.setContent(`<body style="margin:0">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body>`);
    await p.screenshot({ path: out(file), omitBackground: true });
  }
  console.log("✓ icons");

  // README screenshots (dark theme, 1440×900 viewport)
  const shots = [
    ["home", "/", null],
    ["supply-chain", "/projects/supply-chain/", 330],
    ["data-quality", "/projects/data-quality/", 1350],
    ["ab-testing", "/projects/ab-testing/", 600],
  ];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await ctx.addInitScript(() => localStorage.setItem("theme", "dark"));
  for (const [name, url, scrollY] of shots) {
    const p = await ctx.newPage();
    await p.goto(BASE + url, { waitUntil: "networkidle" });
    if (scrollY) await p.evaluate((y) => window.scrollTo(0, y), scrollY);
    await p.waitForTimeout(1200);
    await p.screenshot({ path: out(`assets/images/screenshots/${name}.png`) });
    console.log(`✓ screenshot ${name}`);
  }
  await browser.close();
})();
