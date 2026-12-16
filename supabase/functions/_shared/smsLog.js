// One place that writes a text into the sms_messages log (16 Dec 2026).
//
// Welcome texts were logged under "to_phone", a column the table does not have, with no from_number:
// every insert was refused and the refusal was swallowed, so no welcome text was ever in the log.
// Sign in codes go through Twilio Verify and were not logged at all. Both now come through here.
//
// Logging never stops or fails a send: it answers true or false and says why in the function log.
// No whole phone number goes into the function log.

/** What a sign in code row says. The code itself is never known to us and never stored. */
export const CODE_LOG_WORDS = 'Sign in code (the code is not stored)';

/** The row for sms_messages, or null when the table could not take it (no site, no number). */
export function smsLogRow({ locationId, to, from, message, type, referenceId = null, ok, sid = null, segments = null, error = null, at = new Date() }) {
  if (!locationId || !to) return null;
  const n = Number.parseInt(segments, 10);
  return {
    location_id: locationId,
    to_number: String(to),
    from_number: String(from || 'unknown'),
    message: String(message || ''),
    type: type || 'custom',
    reference_id: referenceId == null ? null : String(referenceId),
    status: ok ? 'sent' : 'failed',
    sent_at: ok ? at.toISOString() : null,
    provider_message_id: sid || null,
    segments: Number.isFinite(n) ? n : null,
    error: ok ? null : (error ? String(error).slice(0, 500) : 'not sent'),
  };
}

export async function logSms(sb, entry) {
  try {
    const row = smsLogRow(entry);
    if (!row) return false;
    const { error } = await sb.from('sms_messages').insert(row);
    if (error) { console.error('[sms-log] not logged', { type: row.type, code: error.code || null, message: error.message || null }); return false; }
    return true;
  } catch (e) {
    console.error('[sms-log] not logged', String(e?.message || e));
    return false;
  }
}
