import assert from 'node:assert/strict';
import yaml from './vendor/js-yaml.mjs';
import {
  analyze, parseProperties, detectFormat, envNameFor, isSecretPath,
  formatDotEnv, formatCompose, formatKubernetes, formatPlaceholderYaml, checkEnvNames,
} from '../docs/assets/lib.js';

let passed = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }

const SAMPLE = `spring:
  application:
    name: order-service
  datasource:
    url: jdbc:postgresql://localhost:5432/orders
    password: secret-value
    hikari:
      maximum-pool-size: 20
  jpa:
    hibernate:
      ddl-auto: validate
  kafka:
    bootstrap-servers:
      - kafka-0:9092
      - kafka-1:9092
server:
  port: 8080
logging:
  level:
    com.example.orders: DEBUG
---
spring:
  config:
    activate:
      on-profile: prod
server:
  port: 80
`;

test('dashes are removed, not replaced', () => {
  const a = analyze(SAMPLE, { yaml });
  const names = a.vars.map((v) => v.name);
  assert.ok(names.includes('SPRING_JPA_HIBERNATE_DDLAUTO'), names.join(','));
  assert.ok(!names.includes('SPRING_JPA_HIBERNATE_DDL_AUTO'));
});

test('nested keys become underscore names', () => {
  const a = analyze(SAMPLE, { yaml });
  const v = a.vars.find((x) => x.path === 'spring.datasource.hikari.maximum-pool-size');
  assert.equal(v.name, 'SPRING_DATASOURCE_HIKARI_MAXIMUMPOOLSIZE');
});

test('list items keep their index', () => {
  const a = analyze(SAMPLE, { yaml });
  const names = a.vars.map((v) => v.name);
  assert.ok(names.includes('SPRING_KAFKA_BOOTSTRAPSERVERS_0'));
  assert.ok(names.includes('SPRING_KAFKA_BOOTSTRAPSERVERS_1'));
});

test('base document only unless a profile is chosen', () => {
  const base = analyze(SAMPLE, { yaml });
  const port = base.vars.find((v) => v.name === 'SERVER_PORT');
  assert.equal(port.value, '8080');
  assert.deepEqual(base.profiles, ['prod']);
  const prod = analyze(SAMPLE, { yaml, profile: 'prod' });
  assert.equal(prod.vars.find((v) => v.name === 'SERVER_PORT').value, '80');
});

test('the profile activation marker is not emitted as a variable', () => {
  const a = analyze(SAMPLE, { yaml, profile: 'prod' });
  const names = a.vars.map((v) => v.name);
  assert.ok(!names.includes('SPRING_CONFIG_ACTIVATE_ONPROFILE'), names.join(','));
  assert.ok(!names.some((n) => n.includes('ONPROFILE')));
});

test('spring.profiles.active is kept, the legacy marker is not', () => {
  const a = analyze('spring:\n  profiles:\n    active: dev\nserver:\n  port: 8080\n', { yaml });
  assert.ok(a.vars.some((v) => v.name === 'SPRING_PROFILES_ACTIVE'), a.vars.map((v) => v.name).join(','));
  const legacy = analyze('spring:\n  profiles: dev\nserver:\n  port: 8080\n', { yaml });
  assert.deepEqual(legacy.profiles, ['dev']);
  assert.equal(legacy.vars.length, 0);
});

test('secrets are marked, lookalikes are not', () => {
  const a = analyze(SAMPLE, { yaml });
  assert.equal(a.vars.find((v) => v.name === 'SPRING_DATASOURCE_PASSWORD').secret, true);
  assert.equal(a.vars.find((v) => v.name === 'SPRING_APPLICATION_NAME').secret, false);
  assert.equal(isSecretPath('spring.security.oauth2.client.registration.google.token-uri'), false);
  assert.equal(isSecretPath('app.api-key'), true);
  assert.equal(isSecretPath('app.client-secret'), true);
  assert.equal(isSecretPath('app.token-ttl'), false);
});

test('.env output quotes what needs quoting', () => {
  const text = formatDotEnv([
    { name: 'A', value: 'plain' },
    { name: 'B', value: 'has space' },
    { name: 'C', value: '${DB_PASSWORD}' },
    { name: 'D', value: '' },
  ], { quote: 'minimal' });
  assert.equal(text, "A=plain\nB='has space'\nC='${DB_PASSWORD}'\nD=''\n");
});

test('compose output is a valid environment list', () => {
  const text = formatCompose([{ name: 'SERVER_PORT', value: '8080' }], {});
  assert.equal(text, 'services:\n  app:\n    environment:\n      - SERVER_PORT=8080\n');
  const parsed = yaml.load(text);
  assert.deepEqual(parsed.services.app.environment, ['SERVER_PORT=8080']);
});

test('kubernetes output splits secrets and quotes every value', () => {
  const text = formatKubernetes([
    { name: 'SERVER_PORT', value: '8080', secret: false },
    { name: 'DB_PASSWORD', value: 'p@ss', secret: true },
  ], { secretName: 'app-secrets' });
  assert.match(text, /- name: SERVER_PORT\n    value: "8080"/);
  assert.match(text, /- name: DB_PASSWORD\n    valueFrom:\n      secretKeyRef:\n        name: app-secrets\n        key: DB_PASSWORD/);
  assert.match(text, /kind: Secret/);
  assert.match(text, /DB_PASSWORD: "p@ss"/);
});

test('placeholder yaml keeps structure and replaces values', () => {
  const a = analyze('server:\n  port: 8080\nspring:\n  jpa:\n    hibernate:\n      ddl-auto: validate\n', { yaml });
  const out = formatPlaceholderYaml(a.tree, { yaml });
  assert.match(out, /port: \$\{SERVER_PORT\}/);
  assert.match(out, /ddl-auto: \$\{SPRING_JPA_HIBERNATE_DDLAUTO\}/);
  const parsed = yaml.load(out);
  assert.equal(parsed.server.port, '${SERVER_PORT}');
});

test('properties parsing handles escapes, lists and lists of maps', () => {
  const { data } = parseProperties([
    'app.name=My App\\tTwo',
    'app.cors.allowed-origins[0]=https://a.test',
    'app.cors.allowed-origins[1]=https://b.test',
    'app.clients[0].name=first',
    'app.clients[0].url=https://first.test',
    'app.clients[1].name=second',
    'app.multiline=one \\',
    '    two',
    '! a comment',
  ].join('\n'));
  assert.equal(data.app.name, 'My App\tTwo');
  assert.deepEqual(data.app.cors['allowed-origins'], ['https://a.test', 'https://b.test']);
  assert.equal(data.app.clients[0].url, 'https://first.test');
  assert.equal(data.app.clients[1].name, 'second');
  assert.equal(data.app.multiline, 'one two');
});

test('format detection separates properties from yaml', () => {
  assert.equal(detectFormat('server.port=8080\nspring.datasource.url=x'), 'properties');
  assert.equal(detectFormat('server:\n  port: 8080'), 'yaml');
  assert.equal(detectFormat('a=1\nb=2\n---\nc=3'), 'properties');
});

test('yaml syntax errors report a line and column', () => {
  assert.throws(() => analyze('server:\n  port: 8080\n   bad: indent\n', { yaml }), /line 3/);
});

test('environment names that cannot be expressed are flagged', () => {
  const a = analyze('app:\n  "weird key": 1\n', { yaml });
  assert.ok(a.warnings.some((w) => /cannot hold/.test(w.message)), JSON.stringify(a.warnings));
});

test('checker finds exact, fallback and unknown names', () => {
  const a = analyze(SAMPLE, { yaml });
  const rows = checkEnvNames([
    'SPRING_DATASOURCE_URL=jdbc:postgresql://db:5432/orders',
    'SPRING_JPA_HIBERNATE_DDL_AUTO=validate',
    'SPRING_NOPE=1',
  ].join('\n'), a);
  assert.equal(rows[0].status, 'match');
  assert.equal(rows[0].property, 'spring.datasource.url');
  assert.equal(rows[1].status, 'legacy');
  assert.equal(rows[1].property, 'spring.jpa.hibernate.ddl-auto');
  assert.equal(rows[2].status, 'absent');
});

test('env names for map keys keep dots readable', () => {
  const { name } = envNameFor(['logging', 'level', 'com.example.orders']);
  assert.equal(name, 'LOGGING_LEVEL_COM.EXAMPLE.ORDERS'.replace(/\./g, '.'));
});

test('.properties input produces the same names as yaml input', () => {
  const a = analyze('spring.jpa.hibernate.ddl-auto=validate\nserver.port=8080', { format: 'properties' });
  const names = a.vars.map((v) => v.name).sort();
  assert.deepEqual(names, ['SERVER_PORT', 'SPRING_JPA_HIBERNATE_DDLAUTO']);
});

for (const [name, fn] of tests) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (err) {
    console.log('FAIL ' + name);
    console.log('     ' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  }
}
console.log(`\n${passed}/${tests.length} tests passed`);
