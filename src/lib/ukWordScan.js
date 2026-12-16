// src/lib/ukWordScan.js
//
// TEST TOOL, never loaded by the app: finds UK only words typed straight into a file's text on screen
// (5.12.310, Peter's "yes to the words"). Used by guestWords.test.js, the release check. It reads the
// file as code, so an order type key, a saved value, an import or a class name is not a word on screen,
// and a word marked [[collection]] has been handed to the word list (venueWords.js) and passes.

import { parse } from '@babel/parser';
import { UK_WORDS } from '../../supabase/functions/_shared/venueWords.js';

// Words with another everyday meaning, which a machine cannot tell apart: "main street", "£1 pound coins",
// "collect points". They are on the list, and a person marks them.
const NOT_CHECKED = new Set(['main', 'pound', 'pounds', 'collect', 'collected', 'collecting']);
const CHECKED = UK_WORDS.filter((w) => !NOT_CHECKED.has(w)).sort((a, b) => b.length - a.length);
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ -]');
const WORD = new RegExp(`(?<![A-Za-z0-9_\\-/.{])(${CHECKED.map(esc).join('|')}|VAT)(?![A-Za-z0-9_\\-/}])`, 'gi');

const QUIET_ATTR = /^(className|class|key|id|name|htmlFor|type|role|d|fill|stroke|href|src|style|autoComplete|inputMode|data-.*)$/;
const CODE_CALL = /^(from|select|eq|in|neq|or|order|update|insert|upsert|rpc|getItem|setItem|removeItem|includes|startsWith|endsWith|indexOf|has|get|set|match|replace|split|test|invoke|addEventListener|querySelector|log|info|warn|error|debug)$/;
// The word list's own calls, and the tax words' calls (taxWords.js changes VAT by itself).
const LIST_CALL = /^(venueWord|activeWord|venueWordsIn)$/;
const TAX_CALL = /^(taxText|activeTaxText)$/;
const isKeyLike = (t) => /^[a-z0-9_\-:.,/#%$@[\]()=+*!?&|]+$/.test(t);

/** Words on screen in one file that only the UK uses: [{ line, word, text }]. */
export function ukWordsIn(code, { ts = false } = {}) {
  const ast = parse(code, { sourceType: 'module', allowReturnOutsideFunction: true, errorRecovery: true, plugins: ts ? ['typescript'] : ['jsx'] });
  const found = [];
  let tax = 0;      // inside a taxText call
  const look = (raw, node, shown) => {
    const text = String(raw ?? '');
    if (!text.trim()) return;
    if (isKeyLike(text.trim()) && !shown) return;          // a lone lower case token is a key or a saved value
    const bare = text.replace(/\[\[[^[\]]+\]\]/g, '');      // marked words are the list's job
    WORD.lastIndex = 0;
    for (let m = WORD.exec(bare); m; m = WORD.exec(bare)) {
      if (m[1].toLowerCase() === 'vat' && (m[1] !== 'VAT' || tax)) continue;
      found.push({ line: node.loc.start.line + (bare.slice(0, m.index).match(/\n/g) || []).length, word: m[1], text: bare.replace(/\s+/g, ' ').trim().slice(0, 160) });
    }
  };
  // shown: this value is certain to be drawn (a child of a tag, or a slot in a template line)
  const walk = (node, parent, shown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) walk(n, parent, shown); return; }
    if (typeof node.type !== 'string') return;
    switch (node.type) {
      case 'ImportDeclaration': case 'ExportAllDeclaration': case 'TSTypeAnnotation': case 'TSInterfaceDeclaration': case 'TSTypeAliasDeclaration': case 'TSAsExpression':
        if (node.type === 'TSAsExpression') walk(node.expression, node, shown);
        return;
      case 'JSXAttribute':
        if (QUIET_ATTR.test(node.name?.name || '')) { if (node.value?.type === 'JSXExpressionContainer') walk(node.value.expression, { type: 'Quiet' }, false); return; }
        walk(node.value, node, node.value?.type === 'StringLiteral');
        return;
      case 'JSXText': look(node.value, node, true); return;
      case 'StringLiteral': look(node.value, node, shown); return;
      case 'TemplateLiteral':
        for (const q of node.quasis) look(q.value.cooked ?? q.value.raw, q, false);
        for (const e of node.expressions) walk(e, node, true);
        return;
      case 'ConditionalExpression': walk(node.test, node, false); walk(node.consequent, node, shown); walk(node.alternate, node, shown); return;
      case 'LogicalExpression': walk(node.left, node, node.operator === '&&' ? false : shown); walk(node.right, node, shown); return;
      case 'BinaryExpression':
        if (/^[=!]==?$|^in$/.test(node.operator)) return;
        walk(node.left, node, shown); walk(node.right, node, shown); return;
      case 'SwitchCase': walk(node.consequent, node, false); return;
      case 'MemberExpression': case 'OptionalMemberExpression': walk(node.object, node, false); return;
      case 'ObjectProperty': walk(node.value, node, false); return;
      case 'JSXExpressionContainer': walk(node.expression, node, parent?.type === 'JSXElement' || parent?.type === 'JSXFragment'); return;
      case 'CallExpression': case 'OptionalCallExpression': {
        const c = node.callee; const name = c.property?.name || c.name || '';
        if (LIST_CALL.test(name)) return;                   // handed to the word list by name
        if (TAX_CALL.test(name)) { tax++; walk(node.arguments, node, false); tax--; return; }
        walk(c, node, false);
        if (!CODE_CALL.test(name)) walk(node.arguments, node, false);
        else for (const a of node.arguments) if (/Function/.test(a?.type || '')) walk(a, node, false);
        return;
      }
      default:
        for (const k of Object.keys(node)) {
          if (k === 'loc' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments' || k === 'extra' || k === 'start' || k === 'end') continue;
          const v = node[k];
          if (v && typeof v === 'object') walk(v, node, false);
        }
    }
  };
  walk(ast.program, null, false);
  return found;
}
