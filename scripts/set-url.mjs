#!/usr/bin/env node
/**
 * Point the site at a different base URL.
 *
 *   node scripts/set-url.mjs https://bootenv.dev/
 *   node scripts/set-url.mjs https://change03.github.io/bootenv/
 *
 * Rewrites canonical/Open Graph URLs, sitemap.xml, robots.txt and the absolute
 * /bootenv/ paths in 404.html.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OLD_BASE = 'https://change03.github.io/bootenv/';
const OLD_PATH = '/bootenv/';
const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '..', 'docs');

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node scripts/set-url.mjs https://example.com/');
  process.exit(1);
}
const base = arg.endsWith('/') ? arg : arg + '/';
const newPath = new URL(base).pathname;

const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (/\.(html|xml|txt)$/.test(entry.name)) files.push(p);
  }
})(site);

let changed = 0;
for (const file of files) {
  const before = fs.readFileSync(file, 'utf8');
  let after = before.split(OLD_BASE).join(base);
  if (after.includes(OLD_PATH)) {
    after = after.split(OLD_PATH).join(newPath);
  }
  if (after !== before) {
    fs.writeFileSync(file, after);
    changed++;
    console.log('updated ' + path.relative(site, file));
  }
}
console.log(`${changed} file(s) updated for ${base}`);
