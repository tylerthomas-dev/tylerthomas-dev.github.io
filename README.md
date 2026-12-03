# Tyler Thomas · Web Developer | Business Systems Analyst

**Portfolio:** https://tylerthomas-dev.github.io  ·  **Résumé:** [HTML](https://tylerthomas-dev.github.io/resume.html) / [PDF](assets/resume/Tyler-Thomas-Resume.pdf)
**Contact:** [tylerdonthomas@gmail.com](mailto:tylerdonthomas@gmail.com)  ·  [LinkedIn](https://www.linkedin.com/in/tylerthomas416/)

I'm a web developer and business systems analyst in the Greater Toronto Area. I build full-stack apps in
TypeScript, React, Next.js and PostgreSQL, and I bring 4+ years in manufacturing supply chain, ERP systems
and process automation. At Husky Technologies I've built 25+ tools and ETL pipelines on Baan (Infor LN)
and SAP BusinessObjects data, saving up to 3 hours a day and cutting data-entry errors by 97.3%.

This repository is my portfolio site and three in-browser analytics demos. My two full-stack apps live in
their own repositories.

![Portfolio home page](assets/images/screenshots/home.png)

---

## Projects

### Full-stack web apps

| | Project | Business problem | Highlights |
|---|---|---|---|
| 01 | **[ServiceDesk](https://github.com/tylerthomas-dev/service-desk)** | IT requests get lost in email and chat; nobody can see the queue | Next.js · React · TypeScript · PostgreSQL · REST API · server-enforced status workflow · optimistic concurrency (409) · enums, CHECK constraints, indexes · integration tests against real PostgreSQL in CI |
| 02 | **[RequestFlow](https://github.com/tylerthomas-dev/request-flow)** | Small purchases wait on the same approvals as big ones | Next.js · TypeScript · PostgreSQL · Tailwind · under-$100 auto-approval · append-only audit trail in the same transaction · money as integer cents · race-safe approvals · Vitest in CI |

### Data & analytics demos (this repo, synthetic data)

No employer data, systems or code are used.

| | Project | Business question | Highlights |
|---|---|---|---|
| 03 | **[Supply Chain Intelligence Dashboard](projects/supply-chain/)** · [live](https://tylerthomas-dev.github.io/projects/supply-chain/) | Why are orders late? | 10,000 reproducible orders · SQL star schema with CTEs and window functions · finding: low stock causes 39% of late deliveries · live filters and CSV export |
| 04 | **[Automated Data Quality & ETL Engine](projects/data-quality/)** · [live](https://tylerthomas-dev.github.io/projects/data-quality/) | How do we stop bad data reaching reporting? | Nothing changed or dropped silently · safe fixes logged, the rest rejected with reasons · pandas twin with **JS ↔ Python parity tests** |
| 05 | **[A/B Testing & Product Analytics Lab](projects/ab-testing/)** · [live](https://tylerthomas-dev.github.io/projects/ab-testing/) | Should we ship the new checkout? | z-test, confidence interval and sample size in JS and Python · four clear outcomes separating *real* from *worth shipping* · SQL over messy event logs |

| Supply chain | Data quality | A/B testing |
|---|---|---|
| ![Supply chain dashboard](assets/images/screenshots/supply-chain.png) | ![Data quality engine](assets/images/screenshots/data-quality.png) | ![A/B testing lab](assets/images/screenshots/ab-testing.png) |

Each project README covers the business problem, architecture, data model, methodology, findings,
limitations and how it would extend to an enterprise setting.

## Technology

| Layer | Used for |
|---|---|
| HTML5, CSS3 (custom properties, no framework), modern JavaScript (ES modules) | The site and all three in-browser demos. No build step |
| Chart.js 4.4.1 (vendored, MIT) | Charts, lazy-loaded only when needed |
| Python 3.13 · NumPy · pandas | Data generation, ETL reference engine, statistical analysis |
| SQL (SQLite) | Analytical queries for projects 1 and 3 |
| pytest · `node:test` | 78 automated tests |
| GitHub Actions | CI: tests, dataset reproducibility, SQL runs, link/privacy check |
| GitHub Pages | Static hosting from `main` |

Self-hosted Inter and JetBrains Mono (OFL). Brand icons come from [Simple Icons](https://simpleicons.org) (CC0);
UI icons are my own. No analytics, trackers, cookies or third-party requests at runtime. Every page ships a
Content-Security-Policy that allows only same-origin resources, with inline scripts permitted by SHA-256 hash.

## Repository structure

```
├── index.html                 # portfolio home (hero, impact, about, experience, projects, skills, contact)
├── resume.html                # HTML résumé (prints to the PDF)
├── 404.html
├── assets/
│   ├── css/                   # styles.css (design system), project.css, resume.css
│   ├── js/                    # main.js, site.js, animations.js, charts.js, previews.js
│   ├── vendor/                # chart.umd.min.js
│   ├── fonts/  images/  resume/   # images/projects: ServiceDesk & RequestFlow screenshots
├── projects/
│   ├── supply-chain/          # index.html, dashboard.js, metrics.js, generate_data.py, analysis.sql, run_analysis.py, RESULTS.md
│   ├── data-quality/          # index.html, app.js, validator.js, etl_engine.py, sample_data.csv
│   └── ab-testing/            # index.html, experiment.js, stats.js, analysis.py, analysis.sql
├── data/                      # generated supply chain dataset (CSV + compact JSON + reference KPIs)
├── tests/
│   ├── js/                    # node:test suites (stats, validator, metrics)
│   └── python/                # pytest suites (incl. JS ↔ Python parity)
├── scripts/                   # check_links.py, update_csp.py, render_assets.cjs, og-image.html
├── .github/workflows/ci.yml
├── requirements.txt  package.json  robots.txt  sitemap.xml  .nojekyll
```

## Run locally

The site is static, so any web server works. ES modules need `http://`, not `file://`.

```bash
git clone https://github.com/tylerthomas-dev/tylerthomas-dev.github.io.git
cd tylerthomas-dev.github.io
python3 -m http.server 8000      # → http://localhost:8000
```

Python scripts (optional):

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python projects/supply-chain/generate_data.py     # regenerate the dataset (byte-identical)
python projects/supply-chain/run_analysis.py      # SQL analysis → stdout (add --markdown to refresh RESULTS.md)
python projects/data-quality/etl_engine.py --sample --out-dir output/
python projects/ab-testing/analysis.py            # simulated logs → SQL → statistics → decision
```

## Tests

```bash
npm test                          # 31 JavaScript tests (Node ≥ 22, no npm install needed)
python -m pytest -q tests/python  # 47 Python tests, incl. running both data-quality engines on the same files
python scripts/check_links.py     # links/anchors/icons, CSP hashes, and no phone numbers or personal emails
```

What the tests guarantee:

- **Cross-language agreement.** The browser dashboard's KPIs equal the pandas reference. The JS and Python
  data-quality engines make identical row-level decisions. JS statistics match Python's `statistics.NormalDist` to 1e-9 or better.
- **Known answers.** z-test against hand calculation, textbook sample size (10% → 12% ⇒ 3,841 per group).
- **Data integrity.** The committed dataset is exactly what the generator produces. Business rules hold on every row. SQL results match independent pandas logic.
- **Edge cases.** Empty files, missing columns, duplicates and key conflicts, invalid emails, negative quantities, ambiguous and impossible dates, degenerate A/B inputs.

## Measured quality (live site, 2026-11-27)

Lighthouse 12.2 (mobile profile, simulated throttling) against https://tylerthomas-dev.github.io:

| Page | Performance | Accessibility | Best practices | SEO | LCP | TBT | CLS |
|---|---:|---:|---:|---:|---:|---:|---:|
| Home | 100 | 100 | 100 | 100 | 1.5 s | 0 ms | 0 |
| Supply chain dashboard | 96 | 100 | 100 | 100 | 2.4 s | 130 ms | 0 |
| Data quality engine | 100 | 100 | 100 | 100 | 1.4 s | 90 ms | 0 |
| A/B testing lab | 100 | 100 | 100 | 100 | 1.7 s | 40 ms | 0 |
| Résumé | 100 | 100 | 100 | 100 | 1.2 s | 0 ms | 0 |

Also checked: axe-core 4.9 reports 0 WCAG 2.1 AA violations on every page in both themes; a 55-step
Playwright suite (filters, exports, uploads, presets, validation, keyboard, mobile menu, reduced motion,
no-JS fallback) passes against the live site with no console errors; no horizontal overflow at 390 px.
The dashboard's remaining blocking time is chart construction over 10,000 rows.

## Data sources

| Data | Source |
|---|---|
| Supply chain orders | Synthetic: `projects/supply-chain/generate_data.py`, NumPy seed 42 |
| Data quality sample | Synthetic: hand-written 28-row file with deliberate issues (`sample_data.csv`) |
| A/B experiment logs | Synthetic: `generate_events()` in `projects/ab-testing/analysis.py`, seed 2026 |

All names (suppliers, warehouses, customers) are fictional.

## Limitations

- Findings in the demos recover patterns built into the simulations. They show the methods work, not facts about a real business.
- Datasets are sized for the browser (10k rows). Production volumes would need server-side aggregation.
- The A/B lab is a fixed-horizon frequentist test (no sequential testing, multiple-comparison correction or CUPED).
- The data-quality engine is rule-based (no fuzzy matching or master-data lookups).

## Maintaining the site

| Task | How |
|---|---|
| Edit content | `index.html` (home) and `resume.html`. Plain HTML, no build |
| Edit an inline `<script>` | Run `python scripts/update_csp.py` to refresh the page's Content-Security-Policy hashes (CI fails if they drift) |
| Change email / LinkedIn | Update the hero icons, `#contact` section and footer in `index.html`, the header of `resume.html`, and `APPROVED_EMAILS` in `scripts/check_links.py`; then regenerate the PDF |
| Regenerate the PDF, social image, icons and screenshots | `python3 -m http.server 8000 &` then `node scripts/render_assets.cjs` (needs Playwright) |
| Change the dataset | Edit `generate_data.py`, run it, commit `data/` (CI checks it's reproducible) |
| Deploy | Push to `main`. GitHub Pages serves the repository root |

The public résumé leaves out the phone number on purpose.

---

© 2026 Tyler Thomas. Code is shared for review as part of my portfolio.
