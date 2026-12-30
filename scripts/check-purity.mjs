import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const errors = [];

function fail(msg) {
  errors.push(msg);
}

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function walkTsFiles(dirRel) {
  const fullDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(fullDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const rel = path.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(rel));
    } else if (entry.isFile() && /\.(ts|tsx|mts|cts)$/.test(entry.name)) {
      results.push(rel);
    }
  }
  return results;
}

function checkNoDomLib(tsconfigRel) {
  const cfg = readJson(tsconfigRel);
  const lib = cfg?.compilerOptions?.lib ?? [];
  for (const item of lib) {
    if (/^DOM(\.|$)/i.test(item)) {
      fail(`${tsconfigRel}: compilerOptions.lib must not include "${item}"`);
    }
  }
}

function stripCommentsAndCheck(fileRel, rules) {
  const raw = fs.readFileSync(path.join(ROOT, fileRel), 'utf8');
  const code = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  for (const { label, regex } of rules) {
    if (regex.test(code)) {
      fail(`${fileRel}: forbidden ${label} (${regex})`);
    }
  }
}

// 1. @cadrat/core: zero runtime deps, zero DOM, zero Loro/React/Vue
const corePkg = readJson('packages/core/package.json');
if (corePkg.dependencies && Object.keys(corePkg.dependencies).length > 0) {
  fail(`packages/core/package.json: must have zero runtime dependencies, found ${JSON.stringify(corePkg.dependencies)}`);
}
checkNoDomLib('packages/core/tsconfig.json');
for (const file of walkTsFiles('packages/core/src')) {
  stripCommentsAndCheck(file, [
    { label: 'forbidden package import', regex: /from\s+['"](loro-crdt|react|react-dom|vue)(\/[^'"]*)?['"]/ },
    { label: 'DOM global', regex: /\b(window|document)\.|(?<![A-Za-z0-9_])(HTMLElement|NodeFilter|TreeWalker|StaticRange)(?![A-Za-z0-9_])|CSS\.highlights/ },
    { label: 'Node Buffer global', regex: /(?<![A-Za-z0-9_])Buffer(?![A-Za-z0-9_])/ },
  ]);
}

// 2. @cadrat/crdt-loro: zero DOM, zero React/Vue
const loroPkg = readJson('packages/crdt-loro/package.json');
for (const dep of Object.keys(loroPkg.dependencies ?? {})) {
  if (/^(react|react-dom|vue)/.test(dep)) {
    fail(`packages/crdt-loro/package.json: forbidden UI dependency "${dep}"`);
  }
}
checkNoDomLib('packages/crdt-loro/tsconfig.json');
for (const file of walkTsFiles('packages/crdt-loro/src')) {
  stripCommentsAndCheck(file, [
    { label: 'framework import', regex: /from\s+['"](react|react-dom|vue)(\/[^'"]*)?['"]/ },
    { label: 'DOM global', regex: /\b(window|document)\.|(?<![A-Za-z0-9_])(HTMLElement|NodeFilter|TreeWalker|StaticRange)(?![A-Za-z0-9_])|CSS\.highlights|\bbtoa\b|\batob\b/ },
  ]);
}

// 3. @cadrat/dom: zero React/Vue
const domPkg = readJson('packages/dom/package.json');
for (const dep of Object.keys(domPkg.dependencies ?? {})) {
  if (/^(react|react-dom|vue)/.test(dep)) {
    fail(`packages/dom/package.json: forbidden UI dependency "${dep}"`);
  }
}
for (const file of walkTsFiles('packages/dom/src')) {
  stripCommentsAndCheck(file, [
    { label: 'framework import', regex: /from\s+['"](react|react-dom|vue)(\/[^'"]*)?['"]/ },
  ]);
}

// 4. @cadrat/ai: zero DOM, zero Loro/React/Vue
const aiPkg = readJson('packages/ai/package.json');
for (const dep of Object.keys(aiPkg.dependencies ?? {})) {
  if (/^(loro-crdt|react|react-dom|vue)/.test(dep)) {
    fail(`packages/ai/package.json: forbidden runtime dependency "${dep}"`);
  }
}
checkNoDomLib('packages/ai/tsconfig.json');
for (const file of walkTsFiles('packages/ai/src')) {
  stripCommentsAndCheck(file, [
    { label: 'forbidden package import', regex: /from\s+['"](loro-crdt|react|react-dom|vue)(\/[^'"]*)?['"]/ },
    { label: 'DOM global', regex: /\b(window|document)\.|(?<![A-Za-z0-9_])(HTMLElement|NodeFilter|TreeWalker|StaticRange)(?![A-Za-z0-9_])|CSS\.highlights/ },
    { label: 'Node Buffer global', regex: /(?<![A-Za-z0-9_])Buffer(?![A-Za-z0-9_])/ },
  ]);
}

// 5. @cadrat/state: zero DOM, zero Loro/React/Vue
const statePkg = readJson('packages/state/package.json');
for (const dep of Object.keys(statePkg.dependencies ?? {})) {
  if (/^(loro-crdt|react|react-dom|vue)/.test(dep)) {
    fail(`packages/state/package.json: forbidden runtime dependency "${dep}"`);
  }
}
checkNoDomLib('packages/state/tsconfig.json');
for (const file of walkTsFiles('packages/state/src')) {
  stripCommentsAndCheck(file, [
    { label: 'forbidden package import', regex: /from\s+['"](loro-crdt|react|react-dom|vue)(\/[^'"]*)?['"]/ },
    { label: 'DOM global', regex: /\b(window|document)\.|(?<![A-Za-z0-9_])(HTMLElement|NodeFilter|TreeWalker|StaticRange|Worker)(?![A-Za-z0-9_])|CSS\.highlights/ },
    { label: 'Node Buffer global', regex: /(?<![A-Za-z0-9_])Buffer(?![A-Za-z0-9_])/ },
  ]);
}

// 6. @cadrat/io-markdown: zero DOM, zero Loro/React/Vue
const ioPkg = readJson('packages/io-markdown/package.json');
for (const dep of Object.keys(ioPkg.dependencies ?? {})) {
  if (/^(loro-crdt|react|react-dom|vue)/.test(dep)) {
    fail(`packages/io-markdown/package.json: forbidden runtime dependency "${dep}"`);
  }
}
checkNoDomLib('packages/io-markdown/tsconfig.json');
for (const file of walkTsFiles('packages/io-markdown/src')) {
  stripCommentsAndCheck(file, [
    { label: 'forbidden package import', regex: /from\s+['"](loro-crdt|react|react-dom|vue)(\/[^'"]*)?['"]/ },
    { label: 'DOM global', regex: /\b(window|document)\.|(?<![A-Za-z0-9_])(HTMLElement|DOMParser|NodeFilter|TreeWalker|StaticRange)(?![A-Za-z0-9_])|CSS\.highlights/ },
    { label: 'Node Buffer global', regex: /(?<![A-Za-z0-9_])Buffer(?![A-Za-z0-9_])/ },
  ]);
}

// 7. @cadrat/wc: zero React/Vue
const wcPkg = readJson('packages/wc/package.json');
for (const dep of Object.keys(wcPkg.dependencies ?? {})) {
  if (/^(react|react-dom|vue)/.test(dep)) {
    fail(`packages/wc/package.json: forbidden UI dependency "${dep}"`);
  }
}
for (const file of walkTsFiles('packages/wc/src')) {
  stripCommentsAndCheck(file, [
    { label: 'framework import', regex: /from\s+['"](react|react-dom|vue)(\/[^'"]*)?['"]/ },
  ]);
}

// 8. @cadrat/storage: zero React/Vue/Loro
const storagePkg = readJson('packages/storage/package.json');
for (const dep of Object.keys(storagePkg.dependencies ?? {})) {
  if (/^(loro-crdt|react|react-dom|vue)/.test(dep)) {
    fail(`packages/storage/package.json: forbidden runtime dependency "${dep}"`);
  }
}
for (const file of walkTsFiles('packages/storage/src')) {
  stripCommentsAndCheck(file, [
    { label: 'forbidden package import', regex: /from\s+['"](loro-crdt|react|react-dom|vue)(\/[^'"]*)?['"]/ },
    { label: 'Node Buffer or btoa', regex: /(?<![A-Za-z0-9_])Buffer(?![A-Za-z0-9_])|\bbtoa\b|\batob\b/ },
  ]);
}

// 9. @cadrat/sync: zero DOM, zero React/Vue, zero btoa/Buffer
const syncPkg = readJson('packages/sync/package.json');
for (const dep of Object.keys(syncPkg.dependencies ?? {})) {
  if (/^(react|react-dom|vue)/.test(dep)) {
    fail(`packages/sync/package.json: forbidden UI dependency "${dep}"`);
  }
}
checkNoDomLib('packages/sync/tsconfig.json');
for (const file of walkTsFiles('packages/sync/src')) {
  stripCommentsAndCheck(file, [
    { label: 'framework import', regex: /from\s+['"](react|react-dom|vue)(\/[^'"]*)?['"]/ },
    { label: 'DOM global or btoa/Buffer', regex: /\b(window|document)\.|(?<![A-Za-z0-9_])(HTMLElement|NodeFilter|TreeWalker|StaticRange|Buffer)(?![A-Za-z0-9_])|CSS\.highlights|\bbtoa\b|\batob\b/ },
  ]);
}

if (errors.length > 0) {
  console.error('Purity check FAILED:\n' + errors.map((e) => `  - ${e}`).join('\n'));
  process.exit(1);
}

console.log('Purity check PASSED: workspace packages meet architectural boundaries.');
