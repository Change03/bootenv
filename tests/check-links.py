#!/usr/bin/env python3
"""Check that every local link, stylesheet, script and image in the site exists.

Usage:  python3 tests/check-links.py [site_root]
"""
import os
import re
import sys
from html.parser import HTMLParser
from urllib.parse import urlparse, unquote

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'docs'))

ATTRS = ('href', 'src', 'content')


class Collector(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        for a in ('href', 'src'):
            if a in d and d[a]:
                self.refs.append(d[a])
        if tag == 'meta' and d.get('property') in ('og:image', 'og:url', 'og:type') and d.get('content'):
            self.refs.append(d['content'] if d['property'] == 'og:image' else '')


def html_files():
    for base, _dirs, files in os.walk(ROOT):
        for f in files:
            if f.endswith('.html'):
                yield os.path.join(base, f)


def resolve(page, ref):
    ref = ref.split('#')[0].split('?')[0]
    if not ref:
        return None
    parsed = urlparse(ref)
    if parsed.scheme or parsed.netloc or ref.startswith('//'):
        return None  # external
    if ref.startswith('/bootenv/'):
        target = os.path.join(ROOT, ref[len('/bootenv/'):])
    elif ref.startswith('/'):
        target = os.path.join(ROOT, ref.lstrip('/'))
    else:
        target = os.path.normpath(os.path.join(os.path.dirname(page), unquote(ref)))
    if target.endswith('/') or os.path.isdir(target):
        target = os.path.join(target, 'index.html')
    return target


problems = []
checked = 0
for page in html_files():
    with open(page, encoding='utf-8') as fh:
        parser = Collector()
        parser.feed(fh.read())
    for ref in parser.refs:
        target = resolve(page, ref)
        if not target:
            continue
        checked += 1
        if not os.path.exists(target):
            problems.append(f'{os.path.relpath(page, ROOT)} -> {ref} (missing {os.path.relpath(target, ROOT)})')

# ids used by in-page anchors
for page in html_files():
    with open(page, encoding='utf-8') as fh:
        body = fh.read()
    ids = set(re.findall(r'id="([^"]+)"', body))
    for ref in re.findall(r'href="([^"]*#[^"]+)"', body):
        if ref.startswith('http'):
            continue
        frag = ref.split('#', 1)[1]
        file_part = ref.split('#')[0]
        target_page = page if not file_part else resolve(page, file_part)
        if target_page and os.path.exists(target_page) and target_page.endswith('.html'):
            with open(target_page, encoding='utf-8') as fh:
                target_ids = set(re.findall(r'id="([^"]+)"', fh.read()))
            if frag and frag not in target_ids and target_ids:
                problems.append(f'{os.path.relpath(page, ROOT)} -> {ref} (no element with that id)')

print(f'{checked} local references checked')
for p in problems:
    print('MISSING ' + p)
print('ok' if not problems else f'{len(problems)} problems')
sys.exit(1 if problems else 0)
