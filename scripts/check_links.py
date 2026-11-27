"""
Static site integrity check (runs in CI):
  * every local href/src in every HTML page resolves to a file in the repo
  * every same-page #anchor exists
  * every <use href="…sprite.svg#id"> refers to a symbol that exists
  * no page contains a phone number, or a personal email other than the approved one
  * each page's Content-Security-Policy hashes match its inline scripts

Usage: python scripts/check_links.py
"""
from __future__ import annotations

import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlparse

from update_csp import policy

ROOT = Path(__file__).resolve().parents[1]
SPRITE = ROOT / "assets/images/icons/sprite.svg"
SYMBOLS = set(re.findall(r'<symbol id="([^"]+)"', SPRITE.read_text()))
PHONE = re.compile(r"\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@(?:gmail|yahoo|hotmail|outlook|icloud)\.com", re.I)
APPROVED_EMAILS = {"tylerdonthomas@gmail.com"}  # approved for public display by the site owner


class Collector(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs: list[tuple[str, str]] = []
        self.ids: set[str] = set()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if "id" in a:
            self.ids.add(a["id"])
        for key in ("href", "src"):
            if a.get(key):
                self.refs.append((tag, a[key]))


def check_page(page: Path) -> list[str]:
    text = page.read_text(encoding="utf-8")
    p = Collector()
    p.feed(text)
    errors = []
    for tag, ref in p.refs:
        u = urlparse(ref)
        if u.scheme in ("http", "https", "mailto", "data", "tel") or ref.startswith("//"):
            continue
        if ref.startswith("#"):
            if ref != "#" and ref[1:] not in p.ids:
                errors.append(f"{page.relative_to(ROOT)}: missing anchor {ref}")
            continue
        path = unquote(u.path)
        target = (ROOT / path.lstrip("/")) if path.startswith("/") else (page.parent / path)
        if path.endswith("/") or target.is_dir():
            target = target / "index.html"
        if not target.exists():
            errors.append(f"{page.relative_to(ROOT)}: broken {tag} → {ref}")
        elif target.resolve() == SPRITE.resolve() and u.fragment and u.fragment not in SYMBOLS:
            errors.append(f"{page.relative_to(ROOT)}: unknown icon #{u.fragment}")
    if "scripts" not in page.parts:
        m = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', text)
        if not m:
            errors.append(f"{page.relative_to(ROOT)}: missing Content-Security-Policy")
        elif m.group(1) != policy(text):
            errors.append(f"{page.relative_to(ROOT)}: CSP out of date, run scripts/update_csp.py")
    if PHONE.search(text) or any(e.lower() not in APPROVED_EMAILS for e in EMAIL.findall(text)):
        errors.append(f"{page.relative_to(ROOT)}: contains a phone number or personal email")
    return errors


def main() -> int:
    pages = [p for p in ROOT.rglob("*.html") if not any(part.startswith(".") or part == "node_modules" for part in p.parts)]
    errors = [e for page in sorted(pages) for e in check_page(page)]
    for e in errors:
        print("✗", e)
    print(f"Checked {len(pages)} pages, {len(SYMBOLS)} icons: {'OK' if not errors else f'{len(errors)} problem(s)'}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
