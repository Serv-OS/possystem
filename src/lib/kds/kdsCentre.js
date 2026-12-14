// src/lib/kds/kdsCentre.js
//
// Which production centre is this kitchen screen for? (14 Dec 2026)
//
// Provo: KDS Test 1 was paired at 17:03, and its centre (Test Pizza) was made and linked to it at
// 17:04. It showed "All stations" for ever: one order appeared as four tickets, and a bump there
// closed the other screens' tickets, because they were the other screens' own rows.
// A screen is told its centre at pairing. The two things meant to keep it right afterwards did not:
//   1. the live update (postgres_changes on public.devices): that table is not in the realtime feed;
//   2. the read of its own devices row on start: devices_read refuses it while the pairing code is
//      kept, and a demo venue's code is never used up.
// The answer every device already asks for, device_status(), now carries the centre
// (20270126a). This reads it. Pure: no React, no Supabase.

/** How often a screen asks again, so a centre linked after pairing arrives without a restart. */
export const CENTRE_CHECK_MS = 60 * 1000;

/**
 * The centre in a device_status() answer.
 * Returns { known: true, centreId } only when the answer is for THIS device and says a centre
 * (null is an answer too: the screen is linked to none, and shows every station).
 * { known: false } for anything else, so the screen keeps what it has:
 *   an error, a device that is not bound, another device's answer, or a database that has not had
 *   20270126a yet (no centre_id key in the answer).
 */
export function centreFromStatus(answer, deviceId) {
  const unknown = { known: false, centreId: null };
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return unknown;
  if (answer.bound !== true) return unknown;
  if (!deviceId || String(answer.device_id) !== String(deviceId)) return unknown;
  if (!('centre_id' in answer)) return unknown;
  const id = answer.centre_id;
  return { known: true, centreId: typeof id === 'string' && id.trim() ? id : null };
}
