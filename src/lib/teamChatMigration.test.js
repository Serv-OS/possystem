// src/lib/teamChatMigration.test.js
//
// 5.11.102 team chat: the text of 20261103a_OPS_team_chat.sql and its ROLLBACK (the local Postgres proof
// is supabase/tests/team_chat/run.mjs), and the wiring of the team-chat edge function: every write is
// a service role call into a chat_* function that exists, the caller comes from the login, and the
// filter runs before anything is stored.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const MIG = read('supabase/migrations/20261103a_OPS_team_chat.sql');
const RB = read('supabase/migrations/20261103a_OPS_team_chat_ROLLBACK.sql');
const FN = read('supabase/functions/team-chat/index.ts');

test('both files: ASCII only, no exclamation mark, Ops only guard, refuse a second run, 3 s lock wait, a check row', () => {
  for (const [name, s] of [['migration', MIG], ['rollback', RB]]) {
    assert.ok([...s].every((c) => c.charCodeAt(0) < 128), `${name} is ASCII`);
    assert.ok(!s.includes('!'), `${name} has no exclamation mark`);
    assert.match(s, /to_regclass\('public\.billing_state'\) is not null/, `${name} refuses the Platform database`);
    assert.match(s, /set local lock_timeout = '3s';/, `${name} waits 3 s for a lock`);
    assert.match(s, /-- VISIBLE CHECK/);
  }
  assert.match(MIG, /has run already\. Nothing was changed\./);
  assert.ok(MIG.indexOf('do $guard$') < MIG.indexOf('create table'), 'the guard runs before any change');
  assert.match(RB, /chat message\(s\)\. They would be lost/, 'the rollback refuses while messages exist');
});

test('every function has a fixed search path, and only the service role may run them (bar the three read helpers)', () => {
  const fns = [...MIG.matchAll(/create function public\.(\w+)\(/g)].map((m) => m[1]);
  assert.ok(fns.length >= 30);
  for (const f of fns) {
    const start = MIG.indexOf(`create function public.${f}(`);
    const head = MIG.slice(start, MIG.indexOf('$f$', start));
    assert.match(head, /set search_path = public, pg_temp/, `${f} fixes its search path`);
  }
  assert.match(MIG, /revoke all on function %s from public, anon, authenticated/);
  assert.match(MIG, /grant execute on function public\.chat_my_member_ids\(\), public\.chat_my_conversation_ids\(\), public\.chat_my_org_ids\(\) to authenticated;/);
  assert.match(MIG, /revoke all on public\.%I from public, anon, authenticated/);
  assert.doesNotMatch(MIG, /grant (insert|update|delete)[^;]*to (anon|authenticated)/i, 'no write grant to the API roles');
  assert.doesNotMatch(MIG, /create policy[^;]*for (insert|update|delete|all)/i, 'no write policy');
  assert.doesNotMatch(MIG.match(/grant select \([^)]*\)\s+on public\.chat_messages/)[0], /original_body|removed_body|removed_photos/, 'hidden text is never granted');
});

test('the staff app login is matched through portal_user_id inside a SECURITY DEFINER helper, not in a policy', () => {
  const helper = MIG.slice(MIG.indexOf('create function public.chat_my_member_ids()'), MIG.indexOf('create function public.chat_my_conversation_ids()'));
  assert.match(helper, /security definer/);
  assert.match(helper, /s\.portal_user_id = auth\.uid\(\) and s\.status <> 'leaver'/);
  const policies = [...MIG.matchAll(/create policy (\w+) on public\.(\w+) for select to authenticated\s+using \(([^;]+)\);/g)];
  assert.equal(policies.length, 6);
  for (const m of policies) {
    assert.match(m[3], /^\w+ in \(select public\.chat_my_(conversation|org)_ids\(\)\)\)?$/, `${m[1]} only calls a helper`);
  }
});

test('every rpc the edge function calls is a function of the migration', () => {
  const called = [...new Set([...FN.matchAll(/rpc2?\('(\w+)'/g)].map((m) => m[1]))];
  assert.ok(called.length >= 20, `calls ${called.length}`);
  // 5.11.109: chat_me_quiet and chat_notify_status come with 20261105a.
  const MIG2 = read('supabase/migrations/20261105a_OPS_chat_notifications.sql');
  // 5.12.175: chat_seen_times comes with 20261229a (announcement read times).
  const MIG3 = read('supabase/migrations/20261229a_OPS_chat_read_times.sql');
  for (const c of called) {
    assert.ok(MIG.includes(`create function public.${c}(`) || MIG2.includes(`create function public.${c}(`)
      || MIG3.includes(`create or replace function public.${c}(`), `${c} exists`);
  }
});

test('the edge function: the caller from the login, anonymous refused, the filter before the store, second step on moderation', () => {
  assert.match(FN, /admin\.auth\.getUser\(jwt\)/);
  assert.match(FN, /is_anonymous/);
  assert.match(FN, /eq\('portal_user_id', uid\)\.neq\('status', 'leaver'\)/);
  const send = FN.slice(FN.indexOf("case 'send':"), FN.indexOf("case 'edit':"));
  assert.ok(send.indexOf('checkMessage(') < send.indexOf("rpc2('chat_send'") && send.includes("rpc2('chat_send'"), 'the filter runs before the send');
  for (const a of ['mod.hide', 'owner.open_dm', 'settings.save', 'words.save', 'export_person', 'report.context']) {
    assert.match(FN.match(/SECOND_STEP_ACTIONS = new Set\(\[[^\]]+\]\)/)[0], new RegExp(`'${a.replace('.', '\\.')}'`), `${a} needs the second step`);
  }
  assert.match(FN, /MARKER 5\.11\.102 team-chat/);
  assert.match(FN, /AI_MODEL = 'claude-haiku-5-5'/);
});

test('the staff app reads exactly the message columns the migration grants (select * would be refused)', async () => {
  const { MSG_COLUMNS } = await import('../staff/chatModel.js');
  const granted = MIG.match(/grant select \(([^)]*)\)\s+on public\.chat_messages/)[1];
  assert.equal(MSG_COLUMNS.replace(/\s/g, ''), granted.replace(/\s/g, ''));
  for (const f of ['src/staff/StaffChat.jsx', 'src/staff/useTeamChat.js']) {
    assert.doesNotMatch(read(f), /from\('chat_messages'\)\.select\('\*'\)/, f);
  }
});

test('push: no Firebase anywhere, Apple and Web Push direct, push before the text, topics per app', () => {
  const files = ['supabase/functions/_shared/push.ts', 'supabase/functions/_shared/pushCrypto.js', 'supabase/functions/_shared/staffNotify.ts',
    'public/sw.js', 'src/lib/pushRegister.js', 'ios/ServOSPOS/PushBridge.swift', 'ios/project.yml'];
  const code = (t) => t.split('\n').filter((l) => !/^\s*(\/\/|#)/.test(l)).join('\n');   // the comments say "no Firebase"
  for (const f of files) assert.doesNotMatch(code(read(f)), /firebase|fcm\.googleapis\.com\/v1|google-services/i, f);
  const push = read('supabase/functions/_shared/push.ts');
  assert.match(push, /co\.posup\.rpos\.staff/);
  assert.match(push, /co\.posup\.rpos\.manager/);
  assert.match(push, /apnsHost\(d\.environment\)/, 'the host follows the phone');
  const notify = read('supabase/functions/_shared/staffNotify.ts');
  // review fix S5: the text still goes to everyone; the push runs beside it with a short cap.
  assert.doesNotMatch(notify, /pushedIds\.has\(p\.id\)/, 'nobody is skipped for the text because of a push');
  assert.match(notify, /const PUSH_CAP_MS = 3000;/);
  assert.ok(notify.indexOf('const pushing = pushStaff(') < notify.indexOf('await Promise.all(targets'), 'the push starts, then the texts are awaited');
  assert.doesNotMatch(notify.slice(notify.indexOf('export async function notifyStaff'), notify.indexOf('async function pushStaff')), /await Promise\.race|await pushing|await capped/, 'the push is never awaited (R3)');
  assert.match(read("ios/project.yml"), /SWIFT_ACTIVE_COMPILATION_CONDITIONS: \$\(inherited\) RPOS_LOCATION RPOS_PUSH/, "DEBUG survives (A7)");
  assert.match(read('public/sw.js'), /addEventListener\('push'/);
  assert.doesNotMatch(read('src/lib/pushConfig.js'), /VAPID_PRIVATE_KEY=/, 'only the public key is in git');
});

test('review fix S2: the Manager app PIN never becomes a login, never reaches owner tools or push', () => {
  const pin = FN.slice(FN.indexOf('async function pinCaller'), FN.indexOf('async function loginCaller'));
  assert.doesNotMatch(pin, /auth_user_id\)|loginCaller\(/, 'no staff_members.auth_user_id branch');
  assert.match(pin, /eq\('pos_user_id', op\.id\)\.eq\('org_id', orgId\)/, 'only the till user\'s Workforce record in the paired venue\'s company');
  const never = FN.match(/PIN_NEVER = new Set\(\[([^\]]+)\]\)/)[1];
  for (const a of ['owner.open_dm', 'export_person', 'settings.save', 'words.get', 'words.save', 'log.list', 'dm.list', 'push.register']) assert.match(never, new RegExp(`'${a.replace('.', '\\.')}'`), a);
  assert.match(FN, /&& w\?\.level !== 'manager'\) return refuse\('not_allowed'\)/, 'moderation through a PIN is capped at manager');
  assert.match(FN, /if \(w\?\.level === 'owner' && !OWNER_PIN_OK\.has\(action\)\) return refuse\('owner_pin'\)/, 'an owner\'s PIN only chats (R1)');
  assert.match(FN, /'x-chat-pin-member': c\.memberId, 'x-chat-pin-location'/, 'the database gets the PIN cap (R1)');
  assert.match(FN, /const db = caller\.viaPin \? pinDb\(caller\) : admin;/);
  assert.match(FN, /if \(want && !orgs\.has\(want\)\) return json/, 'no quiet fallback to another company');
});
