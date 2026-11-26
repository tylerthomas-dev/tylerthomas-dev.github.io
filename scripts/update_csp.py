"""
Write a Content-Security-Policy <meta> tag into every HTML page.

Inline <script> blocks (the tiny theme bootstrap that prevents a light/dark flash,
and the résumé page's module) are allowed by SHA-256 hash rather than
'unsafe-inline'. Run this after editing any inline script; `check_links.py`
fails CI if a page's hashes are out of date.

    python scripts/update_csp.py
"""
from __future__ import annotations

import base64
import hashlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INLINE_SCRIPT = re.compile(r"<script(?![^>]*\bsrc=)(?![^>]*application/ld\+json)[^>]*>(.*?)</script>", re.S)
META = re.compile(r'\s*<meta http-equiv="Content-Security-Policy"[^>]*>\n?')


def script_hashes(html: str) -> list[str]:
    return sorted({"'sha256-" + base64.b64encode(hashlib.sha256(m.encode()).digest()).decode() + "'"
                   for m in INLINE_SCRIPT.findall(html)})


def policy(html: str) -> str:
    return "; ".join([
        "default-src 'self'",
        "script-src 'self' " + " ".join(script_hashes(html)),
        "style-src 'self' 'unsafe-inline'",   # style attributes for CSS custom properties / chart sizing
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
    ]).replace("script-src 'self' ;", "script-src 'self';")


def pages() -> list[Path]:
    return [p for p in ROOT.rglob("*.html") if ".git" not in p.parts and "scripts" not in p.parts]


def main() -> None:
    for page in pages():
        html = page.read_text(encoding="utf-8")
        html = META.sub("\n", html)
        tag = f'  <meta http-equiv="Content-Security-Policy" content="{policy(html)}">\n'
        html = re.sub(r'(<meta name="viewport"[^>]*>\n)', lambda m: m.group(1) + tag, html, count=1)
        page.write_text(html, encoding="utf-8")
        print(f"✓ {page.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
