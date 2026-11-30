// src/staff/chatReadTimes.test.js
//
// 5.12.173 announcement read times (Mozz feedback): who has seen an announcement and when, and who
// has not yet. The pure rule (seenDetails in chatModel.js), the migration text (20261227c and its
// ROLLBACK), the team-chat action and the screen wiring.
// Run: node --test src/staff/chatReadTimes.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seenDetails, seenBy } from './chatModel.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const MIG = read('supabase/migrations/20261227c_OPS_chat_read_times.sql');
const RB = read('supabase/migrations/20261227c_OPS_chat_read_times_ROLLBACK.sql');
const FN = read('supabase/functions/team-chat/index.ts');
const UI = read('src/staff/StaffChat.jsx');

const P = { boss: { display_name: 'Bea Boss' }, a: { display_name: 'Ann' }, b: { display_name: 'Ben' }, c: { display_name: 'Cal' }, d: { display_name: 'Dee' } };
const MSG = { id: 50, sender_member_id: 'boss' };
const MEMBERS = [
  { member_id: 'boss', last_read_message_id: 50 },
  { member_id: 'a', last_read_message_id: 60 },
  { member_id: 'b', last_read_message_id: 50 },
  { member_id: 'c', last_read_message_id: 40 },
  { member_id: 'd', last_read_message_id: null },
  { member_id: 'x', last_read_message_id: 99, left_at: '2026-11-01T00:00:00Z' },
];

// ── the rule ─────────────────────────────────────────────────────────────────
test('before the SQL runs: who has seen it by name (no times), who has not, never the sender or a leaver', () => {
  const r = seenDetails(MSG, MEMBERS, P);
  assert.deepEqual(r.seen.map((p) => [p.name, p.at]), [['Ann', null], ['Ben', null]]);
  assert.deepEqual(r.notSeen.map((p) => p.name), ['Cal', 'Dee']);
  // the same people as the old Seen by count
  assert.equal(r.seen.length, seenBy(MSG, MEMBERS, P).length);
});

test('with read times: earliest first, a read from before times were kept last with no time', () => {
  const reads = [
    { member_id: 'a', read_at: '2026-11-30T10:05:00Z' },
    { member_id: 'b', read_at: '2026-11-30T09:15:00Z' },
  ];
  const r = seenDetails(MSG, MEMBERS, P, reads);
  assert.deepEqual(r.seen.map((p) => [p.name, p.at]), [['Ben', '2026-11-30T09:15:00Z'], ['Ann', '2026-11-30T10:05:00Z']]);
  const old = seenDetails(MSG, MEMBERS, P, [{ member_id: 'a', read_at: null }, { member_id: 'b', read_at: '2026-11-30T09:15:00Z' }]);
  assert.deepEqual(old.seen.map((p) => [p.name, p.at]), [['Ben', '2026-11-30T09:15:00Z'], ['Ann', null]]);
});

test('a read the server knows of counts as seen even if the member list is a moment old', () => {
  const r = seenDetails(MSG, MEMBERS, P, [{ member_id: 'c', read_at: '2026-11-30T11:00:00Z' }]);
  assert.ok(r.seen.some((p) => p.name === 'Cal' && p.at));
  assert.deepEqual(r.notSeen.map((p) => p.name), ['Dee']);
});

test('nothing to show for no message; an unknown person is Someone', () => {
  assert.deepEqual(seenDetails(null, MEMBERS, P), { seen: [], notSeen: [] });
  const r = seenDetails(MSG, [{ member_id: 'zz', last_read_message_id: 0 }], P);
  assert.deepEqual(r.notSeen.map((p) => p.name), ['Someone']);
});

// ── the SQL ──────────────────────────────────────────────────────────────────
test('migration: Ops only, one table filled by a trigger on Announcements chats only, start rows with no time', () => {
  assert.match(MIG, /tbetcegmszzotrwdtqhi/);
  assert.match(MIG, /raise exception 'This migration must be run against the OPS DB/);
  assert.match(MIG, /create table if not exists public\.chat_read_times/);
  assert.match(MIG, /after update of last_read_message_id on public\.chat_members/);
  assert.match(MIG, /c\.kind = 'announce'/);
  assert.match(MIG, /new\.last_read_message_id > coalesce\(old\.last_read_message_id, 0\)/);
  assert.match(MIG, /m\.last_read_message_id, null\s+from public\.chat_members m/);
  assert.match(MIG, /force row level security/);
  assert.match(MIG, /revoke all on public\.chat_read_times from public, anon, authenticated/);
  assert.match(MIG, /using \(conversation_id in \(select public\.chat_my_conversation_ids\(\)\)\)/);
  assert.doesNotMatch(MIG, /create or replace function public\.chat_read\(/, 'chat_read is not changed');
  assert.doesNotMatch(MIG, /create or replace function public\.chat_send\(/, 'chat_send is not changed');
  assert.match(MIG, /-- Check row\. Expected:/);
});

test('migration: the read is gated (member, then sender, chat admin or owner) and only the service role runs it', () => {
  assert.match(MIG, /public\._chat_gate\(p_member, p_conversation\)/);
  assert.match(MIG, /v_sender is distinct from p_member and \(g\.m\)\.role <> 'admin' and g\.pw_level <> 'owner'/);
  assert.match(MIG, /distinct on \(t\.member_id\)[\s\S]*t\.message_id >= p_message[\s\S]*order by t\.member_id, t\.message_id/);
  assert.match(MIG, /revoke all on function public\.chat_seen_times\(uuid, uuid, bigint\) from public, anon, authenticated/);
  assert.match(MIG, /grant execute on function public\.chat_seen_times\(uuid, uuid, bigint\) to service_role/);
});

test('rollback drops the trigger, both functions and the table, with a check row', () => {
  assert.match(RB, /drop trigger if exists chat_members_read_time on public\.chat_members/);
  assert.match(RB, /drop function if exists public\._chat_read_time_log\(\)/);
  assert.match(RB, /drop function if exists public\.chat_seen_times\(uuid, uuid, bigint\)/);
  assert.match(RB, /drop table if exists public\.chat_read_times/);
  assert.match(RB, /CHECK\. Expected/);
});

// ── the server and the screen ────────────────────────────────────────────────
test('team-chat: seen.list calls chat_seen_times and answers not_ready (not a 500) before the SQL runs', () => {
  const at = FN.indexOf("case 'seen.list'");
  assert.ok(at > 0);
  const block = FN.slice(at, at + 700);
  assert.match(block, /rpc2\('chat_seen_times', \{ p_member: me, p_conversation: conv, p_message: id \}\)/);
  assert.match(block, /catch \(e\)[\s\S]*refuse\('not_ready'\)/);
  assert.match(FN, /OWNER_PIN_OK = new Set\(\[[^\]]*'seen\.list'/);
});

test('screen: the Seen by sheet lists times and a Not seen yet list, and works without times', () => {
  assert.match(UI, /seenDetails\(m, members, profiles\)/);
  assert.match(UI, /call\(\{ action: 'seen\.list', conversation_id: conv\.id, message_id: m\.id \}\)/);
  assert.match(UI, /r && r\.ok && Array\.isArray\(r\.reads\) \? r\.reads : \[\]/);
  assert.match(UI, /timeLabel\(p\.at, locale\)/);
  assert.match(UI, /NOT SEEN YET \(\{seenFor\.notSeen\.length\}\)/);
  // still only for announcements, and only the sender or an admin sees it
  assert.match(UI, /conv\.kind === 'announce' && \(mineMsg \|\| isAdmin\)/);
});
