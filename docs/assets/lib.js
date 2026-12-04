/* BootEnv — core logic (no DOM). Pure functions so they can be unit tested in Node. */

const SECRET_LEAF = /(pass(word|wd)?|pwd|secret|token|credential|api[-_]?key|access[-_]?key|private[-_]?key)/i;
const SECRET_EXCLUDE = /(uri|url|endpoint|path|name|type|enabled|length|ttl|timeout|expir\w*|header|algorithm|issuer|audience|file|location|class)$/i;

const ACTIVATION_KEYS = new Set(['spring.config.activate.on-profile', 'spring.profiles']);

export function isSecretPath(pathString) {
  const leaf = pathString.split('.').pop() || '';
  if (!SECRET_LEAF.test(leaf)) return false;
  if (SECRET_EXCLUDE.test(leaf)) return false;
  return true;
}

/* ---------- .properties parsing ---------- */

function unescapeProp(str) {
  return str.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (m, ch) => {
    if (ch.length === 5 && ch[0] === 'u') return String.fromCharCode(parseInt(ch.slice(1), 16));
    switch (ch) {
      case 't': return '\t';
      case 'n': return '\n';
      case 'r': return '\r';
      case 'f': return '\f';
      default: return ch;
    }
  });
}

function splitKeyValue(line) {
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '=' || ch === ':' || ch === ' ' || ch === '\t') break;
    i++;
  }
  const key = line.slice(0, i);
  let rest = line.slice(i);
  rest = rest.replace(/^[ \t]*[=:]?[ \t]*/, '');
  return [key, rest];
}

export function parseProperties(text) {
  const warnings = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const entries = [];
  let i = 0;
  while (i < lines.length) {
    let line = lines[i];
    i++;
    if (/^\s*(#|!)/.test(line) || /^\s*$/.test(line)) continue;
    // join continuation lines: a line ending with an odd number of backslashes continues
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i < lines.length) {
      line = line.slice(0, -1) + lines[i].replace(/^\s+/, '');
      i++;
    }
    const [rawKey, rawValue] = splitKeyValue(line.trim());
    if (!rawKey) continue;
    const key = unescapeProp(rawKey);
    const value = unescapeProp(rawValue.trim());
    entries.push({ key, value });
  }
  const data = {};
  for (const { key, value } of entries) {
    try {
      setFlattened(data, key, value);
    } catch (err) {
      warnings.push({ level: 'warning', message: `Could not place key "${key}": ${err.message}` });
    }
  }
  return { data, warnings };
}

function parseKeySegments(key) {
  const segments = [];
  let buffer = '';
  for (let i = 0; i < key.length; i++) {
    const ch = key[i];
    if (ch === '.') {
      if (buffer) { segments.push(buffer); buffer = ''; }
      else if (segments.length === 0) { buffer = ''; }
      continue;
    }
    if (ch === '[') {
      if (buffer) { segments.push(buffer); buffer = ''; }
      const close = key.indexOf(']', i);
      if (close === -1) throw new Error('unclosed [ in key');
      const inner = key.slice(i + 1, close);
      if (!/^\d+$/.test(inner)) throw new Error(`"[${inner}]" is not a list index`);
      segments.push({ index: Number(inner) });
      i = close;
      continue;
    }
    buffer += ch;
  }
  if (buffer) segments.push(buffer);
  return segments;
}

function setFlattened(root, key, value) {
  const segments = parseKeySegments(key);
  if (!segments.length) throw new Error('empty key');
  let node = root;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const last = i === segments.length - 1;
    const next = segments[i + 1];
    if (typeof seg === 'object') {
      if (!Array.isArray(node)) throw new Error('list index used where the parent is not a list');
      if (last) { node[seg.index] = value; continue; }
      if (node[seg.index] === undefined) node[seg.index] = (next && typeof next === 'object') ? [] : {};
      node = node[seg.index];
      continue;
    }
    if (Array.isArray(node)) throw new Error('plain key used inside a list');
    if (last) { node[seg] = value; continue; }
    if (node[seg] === undefined || typeof node[seg] !== 'object') {
      node[seg] = (next && typeof next === 'object') ? [] : {};
    }
    node = node[seg];
  }
}

/* ---------- YAML parsing ---------- */

export function parseYamlDocs(text, yaml) {
  const docs = [];
  const warnings = [];
  let loaded;
  try {
    loaded = yaml.loadAll(text, undefined, { schema: yaml.CORE_SCHEMA });
  } catch (err) {
    const mark = err && err.mark;
    const where = mark ? ` (line ${mark.line + 1}, column ${mark.column + 1})` : '';
    const msg = String(err.reason || err.message || err).replace(/\s*\(.*?\)\s*$/, '');
    throw new Error(`YAML syntax error${where}: ${msg}`);
  }
  loaded.forEach((data, index) => {
    if (data === undefined || data === null) return;
    if (typeof data !== 'object' || Array.isArray(data)) {
      warnings.push({ level: 'warning', message: `Document ${index + 1} is not a mapping and was skipped.` });
      return;
    }
    docs.push({ index, data, profile: profileOf(data) });
  });
  return { docs, warnings };
}

function profileOf(data) {
  const onProfile = data?.spring?.config?.activate?.['on-profile'];
  const legacy = data?.spring?.profiles;
  // spring.profiles is an activation marker only when it is a name or a list;
  // an object means spring.profiles.active and is ordinary configuration.
  const legacyMarker = typeof legacy === 'string' || Array.isArray(legacy) ? legacy : undefined;
  const raw = onProfile ?? legacyMarker;
  if (raw === undefined || raw === null) return '';
  if (Array.isArray(raw)) return raw.join(',');
  return String(raw);
}

/* ---------- tree helpers ---------- */

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}

/* ---------- flattening + env names ---------- */

function displayPath(segments) {
  let out = '';
  for (const seg of segments) {
    if (typeof seg === 'object') out += `[${seg.index}]`;
    else out += (out ? '.' : '') + seg;
  }
  return out;
}

export function flattenTree(tree) {
  const leaves = [];
  const walk = (node, segments) => {
    if (Array.isArray(node)) {
      if (node.length === 0) { leaves.push({ segments: [...segments], value: '', empty: true }); return; }
      node.forEach((item, idx) => walk(item, [...segments, { index: idx }]));
      return;
    }
    if (isPlainObject(node)) {
      const keys = Object.keys(node);
      if (keys.length === 0) { leaves.push({ segments: [...segments], value: '', empty: true }); return; }
      for (const k of keys) walk(node[k], [...segments, k]);
      return;
    }
    leaves.push({ segments: [...segments], value: node });
  };
  walk(tree, []);
  return leaves;
}

export function envNameFor(segments) {
  const issues = [];
  let name = '';
  segments.forEach((seg, i) => {
    if (typeof seg === 'object') {
      name += `_${seg.index}`;
      return;
    }
    const cleaned = seg.replace(/-/g, '');
    if (/[^A-Za-z0-9_.]/.test(cleaned)) {
      issues.push(`"${seg}" contains a character an environment variable cannot hold; set it with SPRING_APPLICATION_JSON instead.`);
    }
    if (/_/.test(cleaned)) {
      issues.push(`"${seg}" contains an underscore, which Spring reads as a dot when it decodes the variable name. Use SPRING_APPLICATION_JSON for this key if it is a map key.`);
    }
    if (i === 0 && /^[0-9]/.test(cleaned)) {
      issues.push(`"${seg}" starts with a digit, so a shell cannot export it; Docker and Kubernetes can.`);
    }
    name += (name && !name.endsWith('_') ? '_' : '') + cleaned.toUpperCase();
  });
  return { name, issues };
}

/* ---------- main analysis ---------- */

function stripActivationKeys(data) {
  if (!data || typeof data !== 'object') return;
  const activate = data.spring?.config?.activate;
  if (activate && typeof activate === 'object') {
    delete activate['on-profile'];
    if (!Object.keys(activate).length) delete data.spring.config.activate;
  }
  const legacyProfiles = data.spring?.profiles;
  if (typeof legacyProfiles === 'string' || Array.isArray(legacyProfiles)) {
    delete data.spring.profiles;
  }
  if (data.spring && !Object.keys(data.spring).length) delete data.spring;
  if (data.spring?.config && !Object.keys(data.spring.config).length) delete data.spring.config;
}

export function analyze(input, options = {}) {
  const opts = {
    format: options.format || 'auto',
    profile: options.profile || '',
    markSecrets: options.markSecrets !== false,
    yaml: options.yaml || globalThis.jsyaml,
  };
  const warnings = [];
  const text = String(input ?? '');
  if (!text.trim()) {
    return { ok: false, empty: true, format: null, vars: [], warnings, profiles: [], tree: null, docs: [] };
  }

  let format = opts.format;
  if (format === 'auto') format = detectFormat(text);
  let data;
  let profiles = [];
  let docsInfo = [];

  if (format === 'properties') {
    const parsed = parseProperties(text);
    data = parsed.data;
    warnings.push(...parsed.warnings);
  } else {
    if (!opts.yaml) throw new Error('YAML parser unavailable');
    const parsed = parseYamlDocs(text, opts.yaml);
    warnings.push(...parsed.warnings);
    docsInfo = parsed.docs;
    profiles = [...new Set(parsed.docs.flatMap((d) => splitProfiles(d.profile)))];
    const base = parsed.docs.filter((d) => !d.profile.trim()).reduce((acc, d) => (acc ? deepMerge(acc, d.data) : d.data), null);
    const chosen = opts.profile
      ? parsed.docs.filter((d) => profileMatches(d.profile, opts.profile))
      : [];
    const layers = [base, ...chosen.map((d) => d.data)].filter(Boolean);
    if (!layers.length) {
      warnings.push({ level: 'warning', message: 'No configuration found in the input.' });
      data = {};
    } else {
      data = layers.reduce((acc, layer) => deepMerge(acc, layer));
    }
    stripActivationKeys(data);
    if (chosen.length && chosen.some((d) => d.profile)) {
      warnings.push({ level: 'info', message: `Merged the "${opts.profile}" profile document on top of the base document, the order Spring uses.` });
    }
  }

  const leaves = flattenTree(data);
  const vars = [];
  for (const leaf of leaves) {
    const path = displayPath(leaf.segments);
    // A document's activation marker is not a setting; it never becomes a variable.
    if (ACTIVATION_KEYS.has(path)) continue;
    const { name, issues } = envNameFor(leaf.segments);
    if (!name) continue;
    const value = leaf.value === null || leaf.value === undefined ? '' : String(leaf.value);
    const secret = opts.markSecrets && isSecretPath(path);
    if (leaf.value === null || leaf.value === undefined) {
      warnings.push({ level: 'warning', message: `"${path}" has no value; an empty variable is emitted, which Spring usually treats as unset.`, path });
    }
    if (leaf.empty) {
      warnings.push({ level: 'info', message: `"${path}" is an empty section and was skipped.`, path });
      continue;
    }
    for (const issue of issues) warnings.push({ level: 'warning', message: `${path}: ${issue}`, path });
    vars.push({ name, path, value, secret, segments: leaf.segments });
  }

  dedupeWarnings(warnings);
  return {
    ok: true,
    format,
    tree: data,
    docs: docsInfo,
    profiles,
    vars,
    warnings,
    stats: {
      total: vars.length,
      secrets: vars.filter((v) => v.secret).length,
      warnings: warnings.filter((w) => w.level === 'warning').length,
    },
  };
}

export function detectFormat(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !/^\s*#/.test(l));
  if (!lines.length) return 'yaml';
  let yamlScore = 0;
  for (const line of lines.slice(0, 20)) {
    if (/^\s*---\s*$/.test(line)) yamlScore += 2;
    else if (/^\s*- /.test(line)) yamlScore += 2;
    else if (/^[\w.\-"'\]]+\s*:\s*(\S.*)?$/.test(line)) yamlScore += 1;
    else if (/^[\w.\][-]+\s*=/.test(line)) yamlScore -= 2;
  }
  if (yamlScore <= 0) return 'properties';
  return 'yaml';
}

function splitProfiles(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function profileMatches(docProfile, chosen) {
  if (!docProfile) return false;
  return splitProfiles(docProfile).some((p) => p === chosen || p === '*' || (p.startsWith('!') && p.slice(1) !== chosen));
}

function dedupeWarnings(warnings) {
  const seen = new Set();
  for (let i = warnings.length - 1; i >= 0; i--) {
    const key = warnings[i].level + '|' + warnings[i].message;
    if (seen.has(key)) warnings.splice(i, 1);
    else seen.add(key);
  }
}

/* ---------- output formatters ---------- */

function needsQuotes(value, mode) {
  if (mode === 'none') return false;
  if (mode === 'always') return true;
  if (value === '') return true;
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return false;
  return true;
}

export function dotEnvQuote(value, mode = 'minimal') {
  if (mode === 'none') return value;
  const must = needsQuotes(value, mode);
  if (!must) return value;
  if (/[\n\r]/.test(value)) return JSON.stringify(value);
  if (value.includes("'")) {
    // .env has no escape for a single quote inside single quotes: double quotes let Compose interpolate $ and \
    return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }
  return "'" + value + "'";
}

export function formatDotEnv(vars, options = {}) {
  const mode = options.quote || 'minimal';
  const lines = [];
  if (options.header) lines.push('# ' + options.header);
  if (options.header) lines.push('');
  for (const v of vars) {
    lines.push(`${v.name}=${dotEnvQuote(v.value, mode)}`);
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}

export function formatCompose(vars, options = {}) {
  const service = options.service || 'app';
  const mode = options.quote || 'minimal';
  const lines = ['services:', `  ${service}:`, '    environment:'];
  if (!vars.length) lines.push('      []');
  for (const v of vars) {
    lines.push(`      - ${yamlScalar(`${v.name}=${v.value}`, mode)}`);
  }
  if (vars.some((v) => v.value.includes('$'))) {
    lines.push('');
    lines.push('    # Compose interpolates $ in this file. Write $$ to pass a literal dollar,');
    lines.push('    # or keep the value in an env_file and reference it with env_file: instead.');
  }
  return lines.join('\n') + '\n';
}

function yamlScalar(value, mode) {
  if (mode === 'none' && /^[A-Za-z0-9_@%+=:,./${}-]+$/.test(value)) return value;
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value) && !/^\s|\s$/.test(value)) return value;
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export function formatKubernetes(vars, options = {}) {
  const secretName = options.secretName || 'app-secrets';
  const splitSecrets = options.splitSecrets !== false;
  const lines = ['env:'];
  if (!vars.length) lines.push('  []');
  for (const v of vars) {
    if (v.secret && splitSecrets) {
      lines.push(`  - name: ${v.name}`);
      lines.push('    valueFrom:');
      lines.push('      secretKeyRef:');
      lines.push(`        name: ${secretName}`);
      lines.push(`        key: ${v.name}`);
    } else {
      lines.push(`  - name: ${v.name}`);
      lines.push(`    value: ${JSON.stringify(v.value)}`);
    }
  }
  const secrets = vars.filter((v) => v.secret);
  if (splitSecrets && secrets.length) {
    lines.push('');
    lines.push('# Kubernetes stores Secret values as base64; stringData takes plain text');
    lines.push('# and the API server encodes it for you. Do not commit the rendered Secret.');
    lines.push('apiVersion: v1');
    lines.push('kind: Secret');
    lines.push('metadata:');
    lines.push(`  name: ${secretName}`);
    lines.push('type: Opaque');
    lines.push('stringData:');
    for (const s of secrets) {
      lines.push(`  ${s.name}: ${JSON.stringify(s.value)}`);
    }
  }
  if (vars.some((v) => /\$\(/.test(v.value))) {
    lines.push('');
    lines.push('# Values containing $(NAME) are expanded by Kubernetes; write $$ for a literal $.');
  }
  return lines.join('\n') + '\n';
}

export function formatPlaceholderYaml(tree, options = {}) {
  const yaml = options.yaml || globalThis.jsyaml;
  // Walk with paths so leaves become ${NAME}
  const walk = (node, segments) => {
    if (Array.isArray(node)) return node.map((item, i) => walk(item, [...segments, { index: i }]));
    if (isPlainObject(node)) {
      const out = {};
      for (const [k, v] of Object.entries(node)) out[k] = walk(v, [...segments, k]);
      return out;
    }
    const { name } = envNameFor(segments);
    return '${' + name + '}';
  };
  const placeheld = walk(tree, []);
  return yaml.dump(placeheld, { lineWidth: -1, noRefs: true, quotingType: '"', forceQuotes: false });
}

export function formatSpringJson(tree) {
  return JSON.stringify(tree ?? {}, null, 2) + '\n';
}

/* ---------- checker: environment variable names against a config ---------- */

export function checkEnvNames(envText, analysis) {
  const entries = String(envText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((line) => {
      const eq = line.indexOf('=');
      const name = (eq === -1 ? line : line.slice(0, eq)).trim();
      const value = eq === -1 ? null : line.slice(eq + 1);
      return { name, value };
    });

  const leaves = analysis && analysis.tree ? flattenTree(analysis.tree) : [];
  const index = leaves.map((leaf) => {
    const path = displayPath(leaf.segments);
    const canonical = envNameFor(leaf.segments).name;
    const legacy = path.toUpperCase().replace(/[.-]/g, '_').replace(/\[(\d+)\]/g, '_$1');
    return { path, canonical, legacy };
  });

  return entries.map((entry) => {
    const name = entry.name;
    const problems = [];
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      problems.push('Not a valid environment variable name (letters, digits and underscore only, and it cannot start with a digit).');
    }
    if (/[a-z]/.test(name) && name === name.toLowerCase() && name.includes('.')) {
      problems.push('Dots cannot appear in an environment variable name.');
    }
    const exact = index.find((i) => i.canonical === name.toUpperCase());
    const legacyHit = index.find((i) => i.legacy === name.toUpperCase());
    let status = 'unknown';
    let property = name.toLowerCase().replace(/_/g, '.');
    let detail = '';
    if (exact) {
      status = 'match';
      property = exact.path;
      detail = analysis.vars.some((v) => v.name === name && v.value !== entry.value)
        ? 'Overrides the value in the file.'
        : 'Same value as the file.';
    } else if (legacyHit && legacyHit.canonical !== name.toUpperCase()) {
      status = 'legacy';
      property = legacyHit.path;
      detail = `Works through Spring's fallback for this property, but the canonical name is ${legacyHit.canonical}.`;
    } else if (analysis && analysis.tree) {
      status = 'absent';
      detail = 'Not in the pasted configuration; Spring will still bind it if this property exists.';
    }
    return { name, value: entry.value, status, property, detail, problems };
  });
}
