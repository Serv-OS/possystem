// node --test: the text of 20270119a_OPS_stock_par_by_day_save.sql and its rollback (5.12.290).
// The behaviour was proved on a local PostgreSQL copy holding the live function text (save, read
// back, keep on another save, refuse a bad day or cover, clear, and the rollback giving the live
// text back byte for byte). This pins what CI can see without a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const UP = read('20270119a_OPS_stock_par_by_day_save.sql');
const DOWN = read('20270119a_OPS_stock_par_by_day_save_ROLLBACK.sql');
// every swapped piece, in file order: a := $q$...$q$; b := $q$...$q$;
const pieces = (sql) => [...sql.matchAll(/ {4}a := \$q\$([\s\S]*?)\$q\$;\n {4}b := \$q\$([\s\S]*?)\$q\$;/g)].map((m) => [m[1], m[2]]);
const FUNCTIONS = ['public.stock_co__allowed(text)', 'public.stock_save_item_site(uuid,uuid,jsonb,integer,text)', 'public.stock_item_detail(uuid)',
  'public.stock_report_par(uuid,uuid[],date,date,jsonb,jsonb,integer)', 'public.stock_rp__league_rows(jsonb)'];

test('both files are plain ASCII, refuse any database but Ops, and carry no function text of their own', () => {
  for (const [name, sql] of [['migration', UP], ['rollback', DOWN]]) {
    const odd = [...sql].find((ch) => { const c = ch.charCodeAt(0); return c !== 9 && c !== 10 && (c < 32 || c > 126); });
    assert.equal(odd, undefined, `${name}: ASCII only`);
    assert.match(sql, /This migration must be run against the OPS DB \(tbetcegmszzotrwdtqhi\)\. This is not it, nothing was changed\./);
    assert.match(sql, /notify pgrst, 'reload schema';/);
    assert.equal(/create or replace function/i.test(sql), false, `${name} patches the live functions`);
    for (const f of FUNCTIONS) assert.ok(sql.includes(`pg_get_functiondef('${f}'::regprocedure)`), `${name} reads ${f}`);
  }
});

test('ten pieces are swapped, each found exactly once or nothing changes, and the rollback swaps the same pieces back', () => {
  const up = pieces(UP);
  const down = pieces(DOWN);
  assert.equal(up.length, 10);
  assert.equal(down.length, 10);
  assert.equal((UP.match(/was found % times, 1 was expected\. Nothing was changed\./g) || []).length, 10);
  const key = (p) => p.join('\u0000');
  assert.deepEqual(down.map(([a, b]) => key([b, a])).sort(), up.map(key).sort());
  assert.equal((UP.match(/in v_def\) = 0 then/g) || []).length, 5, 'a second run changes nothing');
  assert.equal((DOWN.match(/in v_def\) > 0 then/g) || []).length, 5, 'a second rollback changes nothing');
});

test('what the pieces do', () => {
  const all = pieces(UP).map(([, b]) => b).join('\n');
  assert.ok(all.includes('"par_by_weekday":"object:par_by_weekday","cover_days":"nonneg"'), 'the two site facts are allowed');
  assert.ok(all.includes(`when 'par_by_weekday' then '{"0":"nonneg","1":"nonneg","2":"nonneg","3":"nonneg","4":"nonneg","5":"nonneg","6":"nonneg"}'::jsonb`), 'days 0 to 6 only, never below 0');
  assert.ok(all.includes("when not (v_d ? 'par_by_weekday') then s.par_by_weekday"), 'a key left out keeps its value');
  assert.ok(all.includes("nullif(jsonb_strip_nulls(v_d -> 'par_by_weekday'), '{}'::jsonb)"), 'no days at all clears it');
  assert.ok(all.includes("raise exception 'Days of cover is a number from 1 to 60, or empty.'"), 'cover over 60 is refused in plain words');
  assert.ok(all.includes("'min_level', pl.min_level, 'par_by_weekday', s.par_by_weekday, 'cover_days', s.cover_days,"), 'the item page gets both back');
  assert.equal((all.match(/extract\(dow from public\.stock_co__today\((i\.location_id|f\.loc)\)\)::integer::text/g) || []).length, 2, 'both par reports read the day number');
  assert.equal((all.match(/lower\(to_char\(public\.stock_co__today\((i\.location_id|f\.loc)\), 'dy'\)\)/g) || []).length, 2, 'a par saved under mon..sun is still read');
});

test('the screen sends the keys the database now takes', () => {
  const pop = fs.readFileSync(new URL('../../backoffice/sections/stock/items/ParByWeekdayPopover.jsx', import.meta.url), 'utf8');
  assert.match(pop, /import \{ parByDayTyped, parByDayValue, parSuggestTyped \} from/);   // v5.12.297 added the suggestion helper
  assert.match(pop, /onSave\?\.\(\{ par_by_weekday: p\.value, cover_days: c \}\)/);
  const tab = fs.readFileSync(new URL('../../backoffice/sections/stock/items/ItemSitesTab.jsx', import.meta.url), 'utf8');
  assert.match(tab, /hasParByDay, KIND_CHOICES/);
  assert.match(tab, /countPack: m\.countPack/);
});
