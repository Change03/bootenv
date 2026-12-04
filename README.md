# BootEnv — Spring Boot config → environment variables

A free, single-purpose static web tool: paste `application.yml` or `application.properties` and get

- a `.env` file,
- a Docker Compose `environment:` block,
- a Kubernetes `env:` list with secrets split into a Secret and `secretKeyRef`,
- a copy of the config with values replaced by `${PLACEHOLDER}`,
- a checker that maps existing environment variable names back to properties.

Everything runs in the browser. No server, no analytics, no account, no build step, no dependencies at runtime except a vendored YAML parser.

Live at **https://change03.github.io/bootenv/** (GitHub Pages, `main` → `/docs`, deployed 2026-12-04).

## Layout

```
docs/                              the site (GitHub Pages source: /docs)
  index.html                       the tool
  guide/index.html                 long-form guide (~2,600 words)
  kubernetes-configmap/index.html  complete Deployment + ConfigMap + Secret example
  faq/index.html                   FAQ with FAQPage structured data
  about/, privacy/                 static pages AdSense expects
  assets/                          style.css, app.js, lib.js, js-yaml.min.js, favicon.svg, og.png
  sitemap.xml, robots.txt, 404.html, .nojekyll
tests/                             unit tests, link checker, browser test (not served)
screenshots/                       verification screenshots and results.json
scripts/set-url.mjs                point the site at another domain
```

`docs/assets/lib.js` holds all conversion logic with no DOM access, so it runs under Node for the unit tests.

## Local preview

```bash
python3 -m http.server 8765 --directory products/micro-tool-1
# open http://127.0.0.1:8765/docs/
```

Use a server rather than opening the file directly: `app.js` is an ES module.

## Tests

```bash
node tests/run.mjs            # 18 unit tests: parsing, naming, profile merge, formatting, checker
python3 tests/check-links.py  # 101 local links, assets and anchor targets resolve
node tests/browser.mjs        # 32 browser checks + screenshots (needs Chromium)
```

`tests/browser.mjs` expects a static server on `127.0.0.1:8765` (root = this folder) and a Chromium binary;
override with `BASE_URL` and `CHROME_PATH`. It verifies the dash rule, list indexes, profile merging, all five
output tabs, the secret toggle, `.properties` input, the checker statuses, YAML error reporting, local-storage
restore, the sample button, download naming, mobile layout without horizontal scroll, every page loading with
zero console errors, and zero external requests.

## Deploy to GitHub Pages (free, $0)

```bash
# 1. create an empty repository named bootenv at https://github.com/new (owner: Change03)
cd products/micro-tool-1
git init -b main
git add -A
git commit -m "BootEnv: Spring Boot config to environment variables"
git remote add origin https://github.com/Change03/bootenv.git
git push -u origin main
# 2. repository → Settings → Pages → Source: "Deploy from a branch" → main → /docs
```

Then check `https://change03.github.io/bootenv/` and `https://change03.github.io/bootenv/sitemap.xml`.

Canonical URLs, Open Graph URLs, `sitemap.xml` and `robots.txt` are written for
`https://change03.github.io/bootenv/`. If the repository name differs, or a custom domain is added later:

```bash
node scripts/set-url.mjs https://change03.github.io/other-repo/
node scripts/set-url.mjs https://bootenv.dev/
```

`docs/404.html` uses `/bootenv/...` paths because GitHub Pages serves it from any depth; the script updates those too.

### After the domain is settled

1. **Google Search Console** — add the URL-prefix property, submit `sitemap.xml`.
2. **AdSense** — apply with the site URL. Approval reviews content and policy pages, not traffic, but a free
   `*.github.io` subdomain is a shared domain and commonly not accepted as a site you own; a custom domain
   (about ₩15,000/year) removes that problem. Do not add ad code before approval.
3. When approved: replace `ca-pub-XXXXXXXXXXXXXXXX` in the commented block at the bottom of `docs/index.html`,
   add `ads.txt` with the publisher id, and add a Google-certified consent message for EEA/UK visitors.

## Notes and constraints

- Output follows Spring Boot's documented relaxed binding: dots → underscores, dashes **removed**, upper case,
  list indexes kept (`MY_SERVICE_0_OTHER`). The guide explains where approximations break (map keys, fallback spellings).
- The profile activation marker (`spring.config.activate.on-profile`, legacy `spring.profiles`) is never emitted as a variable.
- The tool does not validate that a property exists in a given Spring Boot version; Spring silently ignores unknown properties, which is why the checker tab compares names against the file.
- Secrets are detected by key name (password, secret, token, credential, api-key, access-key, private-key; urls/uris/ttl/names excluded). The checkbox turns detection off.
- `js-yaml.min.js` is js-yaml 4.1.0 (MIT), vendored so the page makes no third-party request.
