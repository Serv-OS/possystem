// src/lib/fixtures/importFunctionsLive.js
//
// For the tests of the import migrations that patch the live functions in place (20270128a, 20270128b,
// 20270128c).
// The import functions on the database are 20261208a's full text with the pieces 20261230a and
// 20270101a swapped in (each of those files does pg_get_functiondef, then replace, then execute, and
// pg_get_functiondef gives back the body exactly as it went in). This rebuilds that text the same way
// from the files in the repo, so a test can check that each piece of a new file is there exactly once,
// that the file makes what it says, and that its undo gives the very same text back.
// Node only (reads the migration files); never imported by the app.

import fs from 'node:fs';

const DIR = new URL('../../../supabase/migrations/', import.meta.url);

/** A migration file's text. */
export const migration = (name) => fs.readFileSync(new URL(name, DIR), 'utf8');

/** The text of a `name constant text := $q$...$q$;` piece of a patch file. */
export const piece = (sql, name) => {
  const parts = sql.split(`${name} constant text := $q$`);
  if (parts.length !== 2) throw new Error(`${name}: found ${parts.length - 1} times`);
  return parts[1].split('$q$;')[0];
};

/** How many times part is in text. */
export const timesIn = (text, part) => (part ? text.split(part).length - 1 : 0);

// one CREATE OR REPLACE FUNCTION of 20261208a, as pg_get_functiondef writes it
const fnOf = (sql, sig) => {
  const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${sig}(`);
  if (i < 0) throw new Error(`${sig} is not in the file`);
  const j = sql.indexOf('$function$;', i);
  return `${sql.slice(i, j + '$function$'.length)}\n`;
};

// a swap the way the patch files do it: the old piece must be there exactly once
export const swap = (text, oldPiece, newPiece, what = 'piece') => {
  const n = timesIn(text, oldPiece);
  if (n !== 1) throw new Error(`${what}: found ${n} times, 1 expected`);
  return text.split(oldPiece).join(newPiece);
};

/** { apply, check }: stock_co__import_apply and stock_co__import_check_row as they are live today. */
export function liveImportBodies() {
  const base = migration('20261208a_OPS_stock_import_unit_bridges.sql');
  const pos = migration('20261230a_OPS_stock_import_pos_item_link.sql');
  const how = migration('20270101a_OPS_stock_import_recipe_how.sql');
  let apply = fnOf(base, 'stock_co__import_apply');
  let check = fnOf(base, 'stock_co__import_check_row');
  check = swap(check, piece(pos, 'v_check_old'), piece(pos, 'v_check_new'), '20261230a check');
  apply = swap(apply, piece(pos, 'v_decl_old'), piece(pos, 'v_decl_new'), '20261230a declare');
  apply = swap(apply, piece(pos, 'v_loop_old'), piece(pos, 'v_loop_new'), '20261230a loop');
  check = swap(check, piece(how, 'v_check_old'), piece(how, 'v_check_new'), '20270101a check');
  apply = swap(apply, piece(how, 'v_loop_old'), piece(how, 'v_loop_new'), '20270101a loop');
  return { apply, check };
}
