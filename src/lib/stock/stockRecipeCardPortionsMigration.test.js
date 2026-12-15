// node --test: the text of 20270129b_OPS_stock_recipe_card_portions.sql and its rollback (5.12.304,
// review: the recipe card of a dish that makes 4 portions said '4 each', or '350 g', above the whole
// recipe's lines, on the KDS, the Manager app, the POS item info and the Recipe card tab).
//
// What this proves from the text alone:
//   1. the body it starts from is the live one (20261027a): its md5 is in the guard, and the file
//      refuses any other text
//   2. the new body is that body with only portion_words and a new portions key changed, and its md5
//      is the one the guard and the check row read
//   3. a recipe of 1 portion says exactly what it said: the old branches follow the new one word for word
//   4. the rollback puts back the 20261027a text word for word, and 20270129a's rollback waits for it
//   5. grants, security definer and search path as they are
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const mig = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = mig('20270129b_OPS_stock_recipe_card_portions.sql');
const DOWN = mig('20270129b_OPS_stock_recipe_card_portions_ROLLBACK.sql');
const NATIVE3 = mig('20261027a_OPS_stock_native_3.sql');
const YIELD_DOWN = mig('20270129a_OPS_stock_recipe_yield_ROLLBACK.sql');
const md5 = (t) => crypto.createHash('md5').update(t).digest('hex');
const squash = (t) => t.replace(/\s+/g, ' ').trim();

/** The card's create statement in a file, from CREATE OR REPLACE to the closing $function$;. */
function cardOf(sql) {
  const i = sql.indexOf('CREATE OR REPLACE FUNCTION public.stock_recipe_card(');
  assert.ok(i >= 0, 'the card is in the file');
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('AS $function$', i) + 13) + '$function$;'.length);
}
/** The text between the dollar quotes: what pg_proc.prosrc holds. */
const bodyOf = (stmt) => stmt.slice(stmt.indexOf('AS $function$') + 'AS $function$'.length, stmt.lastIndexOf('$function$'));

const LIVE = cardOf(NATIVE3);
const NEW = cardOf(UP);
const WAS = md5(bodyOf(LIVE));
const WAS_SQUASHED = md5(squash(bodyOf(LIVE)));
const NOW = md5(bodyOf(NEW));

const OLD_WORDS = `    'portion_words', case when v_r.portion_weight_g is not null then trim_scale(round(v_r.portion_weight_g, 1))::text || ' g'
                          when v_r.kind = 'dish' and coalesce(v_r.yield_qty, 1) = 1 and coalesce(v_r.yield_unit, 'each') = 'each' then '1 plate'
                          else trim_scale(round(coalesce(v_r.yield_qty, 1), 3))::text || ' ' || coalesce(nullif(v_r.yield_unit, ''), 'each') end,
`;

test('it starts from the live card (20261027a) and refuses any other text', () => {
  assert.equal(WAS, 'df42df994b73b280836b5ce2d2ea5682', 'the 20261027a body');
  assert.equal(WAS_SQUASHED, 'd57041da61d8999e923e87dc95cca6b4');
  assert.ok(UP.includes(`md5(p.prosrc) in ('${WAS}', '${NOW}')`), 'the live text, or this file\'s own on a second run');
  assert.ok(UP.includes(`md5(btrim(regexp_replace(p.prosrc, '\\s+', ' ', 'g'))) = '${WAS_SQUASHED}'`), 'or the live text with its spaces made single');
  assert.match(UP, /raise exception 'A stock function changed since this file was written\. Ask Claude for a new file\./);
  // it needs 20270129a's portions rule
  assert.match(UP, /if to_regprocedure\('public\.stock_recipe_portions\(numeric,text\)'\) is null then\n\s+raise exception 'Run 20270129a_OPS_stock_recipe_yield\.sql first\. Nothing was changed\.';/);
});

test('the new card is the live card with only the portion words changed, and a portions key added', () => {
  assert.ok(LIVE.includes(OLD_WORDS));
  const i = NEW.indexOf("    -- 20270129b:");
  const j = NEW.indexOf("    'build',");
  const changed = NEW.slice(i, j);
  assert.equal(NEW.slice(0, i) + OLD_WORDS + NEW.slice(j), LIVE, 'everything else word for word: header, guard, build, method, facts');
  // a dish of more than 1 portion: 'Makes 4 portions', with its portion weight after it when it has one
  assert.match(changed, /when v_r\.kind = 'dish' and public\.stock_recipe_portions\(v_r\.yield_qty, v_r\.yield_unit\) <> 1\n\s+then 'Makes ' \|\| trim_scale\(round\(public\.stock_recipe_portions\(v_r\.yield_qty, v_r\.yield_unit\), 3\)\)::text \|\| ' portions'/);
  assert.match(changed, /\|\| case when v_r\.portion_weight_g is not null then ', ' \|\| trim_scale\(round\(v_r\.portion_weight_g, 1\)\)::text \|\| ' g a portion' else '' end/);
  assert.match(changed, /'portions', case when v_r\.kind = 'dish' then public\.stock_recipe_portions\(v_r\.yield_qty, v_r\.yield_unit\) end,/);
  // 1 portion (every dish on live), a batch and a prep: the old branches, word for word, after the new one
  const old = OLD_WORDS.split('\n').slice(0, 3).map((l) => l.replace(/^\s*'portion_words', case /, '').trim());
  for (const line of old) assert.ok(changed.includes(line), `kept: ${line.slice(0, 60)}`);
  assert.ok(changed.indexOf("then 'Makes '") < changed.indexOf("|| ' g'\n"), 'the portions branch comes first');
  assert.equal(md5(bodyOf(NEW)), NOW);
  assert.ok(UP.includes(`and md5(p.prosrc) = '${NOW}') = 1 as body_ok`), 'the check row reads this body back');
});

test('who may read the card, and how it runs, are as they were', () => {
  assert.match(NEW, /^CREATE OR REPLACE FUNCTION public\.stock_recipe_card\(p_loc uuid, p_menu_item_id text DEFAULT NULL::text, p_recipe uuid DEFAULT NULL::uuid\)\n RETURNS jsonb\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO 'public', 'pg_temp'\nAS \$function\$/);
  for (const sql of [UP, DOWN]) {
    assert.match(sql, /revoke all on function public\.stock_recipe_card\(uuid, text, uuid\) from public, anon, authenticated, service_role;\ngrant execute on function public\.stock_recipe_card\(uuid, text, uuid\) to anon, authenticated, service_role;/);
    assert.equal((sql.match(/grant execute/g) || []).length, 1, 'nothing else is granted');
    assert.equal((sql.match(/CREATE OR REPLACE FUNCTION|create or replace function/g) || []).length, 1, 'one function, nothing else');
    assert.doesNotMatch(sql, /\b(alter table|drop table|create table|drop function)\b/i);
  }
  // the same grant the card was given (20261025a)
  assert.match(mig('20261025a_OPS_stock_native_2.sql'), /grant execute on function public\.stock_recipe_card\(uuid, text, uuid\) to anon, authenticated, service_role;/);
  assert.match(UP, /public\.stock_recipe_portions\(r\.yield_qty, r\.yield_unit\) <> 1\)::integer\n\s+as dishes_not_1_portion;/, 'the check row counts the cards whose words change (0 on live)');
});

test('the rollback puts the 20261027a card back word for word; 20270129a\'s rollback waits for it', () => {
  assert.equal(cardOf(DOWN), LIVE, 'word for word');
  assert.ok(DOWN.includes(`md5(p.prosrc) in ('${NOW}', '${WAS}')`));
  assert.ok(DOWN.includes(`and md5(p.prosrc) = '${WAS}') = 1 as body_back`));
  // dropping stock_recipe_portions while the card still calls it would break every card: that rollback stops first
  assert.match(YIELD_DOWN, /where p\.pronamespace = 'public'::regnamespace and p\.prosrc like '%stock_recipe_portions\(%'/);
  assert.match(YIELD_DOWN, /raise exception 'Run 20270129b_OPS_stock_recipe_card_portions_ROLLBACK\.sql first: % still reads the portions\. Nothing was changed\.', v_bad;/);
  assert.ok(YIELD_DOWN.indexOf('20270129b_OPS_stock_recipe_card_portions_ROLLBACK.sql first') < YIELD_DOWN.indexOf('drop function if exists public.stock_recipe_portions'),
    'checked before anything changes');
});

test('both files are plain ASCII, Ops only, one paste each, and say what they do in plain words', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.doesNotMatch(sql, /^\s*(begin|commit);/im, 'one paste is one transaction');
    assert.doesNotMatch(sql, /\btill\b/i);
  }
  assert.match(UP, /^-- 20270129b_OPS_stock_recipe_card_portions\.sql\n/);
  assert.match(UP, /ROLLBACK: 20270129b_OPS_stock_recipe_card_portions_ROLLBACK\.sql/);
  assert.match(UP, /NOTHING ON LIVE CHANGES WHEN THIS RUNS/);
  assert.match(UP, /AFTER 20270129a/);
});
