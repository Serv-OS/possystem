// Every component a screen draws is really there (5.12.318). Lint's no-undef does not look at JSX names, and the
// build passes, so <BatchLabels> with no import blanked the whole recipe page when Print label was pressed; the
// same slip shipped once before (5.12.43, cash up). Each file is parsed, so comments and strings never fool it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let parse = null;
try { const m = require('rolldown/parseAst'); parse = (code, file) => m.parseAst(code, { lang: 'jsx' }, file); } catch { parse = null; }

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.jsx') ? [path.join(dir, e.name)] : []));

function missing(ast) {
  const drawn = new Set(); const named = new Set();
  const names = (p) => {
    if (!p) return;
    if (p.type === 'Identifier') named.add(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach((x) => names(x.type === 'RestElement' ? x.argument : x.value));
    else if (p.type === 'ArrayPattern') p.elements.forEach(names);
    else if (p.type === 'AssignmentPattern') names(p.left);
    else if (p.type === 'RestElement') names(p.argument);
  };
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.type === 'JSXOpeningElement') { let x = n.name; while (x.type === 'JSXMemberExpression') x = x.object; if (x.type === 'JSXIdentifier' && /^[A-Z]/.test(x.name)) drawn.add(x.name); }
    if (n.type === 'ImportSpecifier' || n.type === 'ImportDefaultSpecifier' || n.type === 'ImportNamespaceSpecifier') named.add(n.local.name);
    if (n.type === 'VariableDeclarator') names(n.id);
    if (/Function|^Class/.test(n.type || '')) { if (n.id) named.add(n.id.name); const ps = n.params?.items ? n.params.items.map((i) => i.pattern || i) : n.params; (Array.isArray(ps) ? ps : []).forEach(names); }
    for (const k of Object.keys(n)) if (k !== 'loc' && k !== 'range') walk(n[k]);
  };
  walk(ast.body || ast);
  return [...drawn].filter((x) => !named.has(x));
}

test('every component a screen draws is imported or made in that file', { skip: parse ? false : 'rolldown/parseAst is not here' }, () => {
  assert.deepEqual(missing(parse('import A from "a"; const { B } = x; function C({ D: E }) { return <><A/><B/><E.F/><Gone/></>; }', 't.jsx')), ['Gone'], 'the check itself');
  const bad = [];
  for (const f of files(SRC)) for (const name of missing(parse(fs.readFileSync(f, 'utf8'), f))) bad.push(`${path.relative(SRC, f)}: <${name}>`);
  assert.deepEqual(bad, []);
});
