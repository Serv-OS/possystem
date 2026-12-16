// supabase/functions/_shared/exitSurvey.js
//
// 5.12.220 (HR feedback, 5 Dec 2026): exit surveys. When a team member is archived as a leaver, they
// are sent a short survey by email and text (and an app push if they have the staff app). Their
// answers go to the owner, any head office emails, and (when the site chooses) the managers, and show
// on Workforce, Staff, Leavers with a "Why people leave" summary.
//
// One copy of the rules, shared by the workforce-exit edge function, the public survey page and
// Back Office (tested from src/lib/exitSurvey.test.js). Pure: no network, no database.

import { venueWord, venueWordsIn } from './venueWords.js';

/** Main reason for leaving. Order is the order shown. */
export const EXIT_REASONS = [
  { key: 'pay', label: 'Pay' },
  { key: 'hours', label: 'Not enough hours, or too many' },
  { key: 'rota', label: 'Rota or shift patterns' },
  { key: 'management', label: 'How I was managed' },
  { key: 'team', label: 'The team or atmosphere' },
  { key: 'progression', label: 'No chance to progress' },
  { key: 'training', label: 'Training and support' },
  { key: 'conditions', label: 'Working conditions' },
  { key: 'newjob', label: 'A new job elsewhere' },
  { key: 'studies', label: 'Studies' },
  { key: 'moving', label: 'Moving away' },
  { key: 'personal', label: 'Personal or family reasons' },
  { key: 'other', label: 'Something else' },
];

/** A reason's words for this venue (5.12.311: a US leaver reads 'Schedule or shift patterns'). */
export const reasonLabel = (r, venue = null) => venueWordsIn(r.label, ['rota'], venue);

/** 1 to 5 ratings. */
export const EXIT_RATINGS = [
  { key: 'overall', label: 'Working here overall' },
  { key: 'management', label: 'How well you were managed' },
  { key: 'training', label: 'Training and support' },
  { key: 'team', label: 'The team you worked with' },
];

export const YES_MAYBE_NO = [
  { key: 'yes', label: 'Yes' },
  { key: 'maybe', label: 'Maybe' },
  { key: 'no', label: 'No' },
];

export const EXIT_TEXT_MAX = 2000;
export const EXIT_LINK_DAYS = 30;

const REASON_KEYS = new Set(EXIT_REASONS.map((r) => r.key));
const YMN = new Set(YES_MAYBE_NO.map((r) => r.key));

// Control characters out (tabs and new lines stay), without a control character regex.
const stripControl = (t) => Array.from(t).filter((ch) => { const c = ch.charCodeAt(0); return c >= 32 || c === 9 || c === 10 || c === 13; }).join('');
const cleanText = (v, max = EXIT_TEXT_MAX) => stripControl(String(v ?? '')).trim().slice(0, max);

/**
 * Check and tidy what the leaver sent. Answers { ok: true, answers } or { ok: false, error } with words
 * the page can show. Only the reason is required: everything else may be left blank.
 */
export function cleanAnswers(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const reason = String(a.reason || '');
  if (!REASON_KEYS.has(reason)) return { ok: false, error: 'Please choose the main reason you left.' };
  const out = { reason };
  if (reason === 'other') out.reasonOther = cleanText(a.reasonOther, 200);
  const ratings = {};
  for (const r of EXIT_RATINGS) {
    const v = Number(a.ratings?.[r.key]);
    if (Number.isInteger(v) && v >= 1 && v <= 5) ratings[r.key] = v;
  }
  out.ratings = ratings;
  if (YMN.has(a.wouldReturn)) out.wouldReturn = a.wouldReturn;
  if (YMN.has(a.recommend)) out.recommend = a.recommend;
  out.better = cleanText(a.better);
  out.anythingElse = cleanText(a.anythingElse);
  return { ok: true, answers: out };
}

/** A reason key's words ("Something else: moving abroad" for other with a note). */
export function reasonWords(answers, venue = null) {
  const r = EXIT_REASONS.find((x) => x.key === answers?.reason);
  if (!r) return 'Not given';
  return r.key === 'other' && answers?.reasonOther ? `${r.label}: ${answers.reasonOther}` : reasonLabel(r, venue);
}

/**
 * The site's exit survey settings, with defaults. Lives in wf_venue_settings.settings.exitSurvey.
 *   enabled        send a survey when someone is archived as a leaver (default on)
 *   managersGet    site managers are emailed the answers and can read them in Back Office (default off:
 *                  leavers often talk about their manager). Owners always get them.
 *   extraEmails    more people to email the answers to, for example a head office people team
 */
export function exitSurveyCfg(settings) {
  const s = (settings && typeof settings === 'object' && settings.exitSurvey && typeof settings.exitSurvey === 'object') ? settings.exitSurvey : {};
  return {
    enabled: s.enabled !== false,
    managersGet: s.managersGet === true,
    extraEmails: parseEmails(s.extraEmails),
  };
}

const EMAIL_RE = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']{2,}$/;

/** "a@x.com, b@y.com; c@z.com" (or a list) to clean, lower case, de-duplicated addresses (max 10). */
export function parseEmails(v) {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/);
  const out = [];
  for (const e of list) {
    const t = String(e || '').trim().toLowerCase();
    if (t && EMAIL_RE.test(t) && !out.includes(t)) out.push(t);
    if (out.length >= 10) break;
  }
  return out;
}

/** Any typed address that is not an email, so Settings can say which one. */
export function badEmails(v) {
  return String(v ?? '').split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x && !EMAIL_RE.test(x.toLowerCase()));
}

/**
 * Who gets the answers. people: [{ email, role }] for the logins at the site (role from user_profiles:
 * owner, manager, super_admin ...). Owners always; managers only when managersGet; ServOS super admins
 * never; then the extra emails. De-duplicated, lower case.
 */
export function answerRecipients(people, cfg) {
  const out = [];
  const add = (e) => { const t = String(e || '').trim().toLowerCase(); if (t && EMAIL_RE.test(t) && !out.includes(t)) out.push(t); };
  for (const p of people || []) {
    const role = String(p?.role || '').toLowerCase();
    if (role === 'owner' || role === 'admin') add(p.email);
    else if (role === 'manager' && cfg?.managersGet) add(p.email);
  }
  for (const e of cfg?.extraEmails || []) add(e);
  return out;
}

/** Can this login read answers in Back Office? Owners and admins always, managers when managersGet. */
export function canReadAnswers(role, cfg) {
  const r = String(role || '').toLowerCase();
  if (r === 'owner' || r === 'admin' || r === 'super_admin') return true;
  return r === 'manager' && !!cfg?.managersGet;
}

/** The state of one survey row: 'answered' | 'expired' | 'sent'. */
export function surveyState(row, nowMs = Date.now()) {
  if (!row) return 'none';
  if (row.completed_at) return 'answered';
  if (row.expires_at && Date.parse(row.expires_at) < nowMs) return 'expired';
  return 'sent';
}

/**
 * "Why people leave": from the survey rows of a site.
 *   { sent, answered, responseRate (0..1 or null), reasons: [{ key, label, count }] most first,
 *     ratings: { overall: avg|null, ... }, wouldReturn: { yes, maybe, no }, recommend: { ... } }
 */
export function exitSummary(rows, venue = null) {
  const list = rows || [];
  const done = list.filter((r) => r && r.completed_at && r.answers);
  const reasons = Object.fromEntries(EXIT_REASONS.map((r) => [r.key, 0]));
  const sums = {}; const counts = {};
  const wr = { yes: 0, maybe: 0, no: 0 }; const rec = { yes: 0, maybe: 0, no: 0 };
  for (const r of done) {
    const a = r.answers || {};
    if (reasons[a.reason] != null) reasons[a.reason] += 1;
    for (const k of EXIT_RATINGS.map((x) => x.key)) {
      const v = Number(a.ratings?.[k]);
      if (Number.isInteger(v) && v >= 1 && v <= 5) { sums[k] = (sums[k] || 0) + v; counts[k] = (counts[k] || 0) + 1; }
    }
    if (wr[a.wouldReturn] != null) wr[a.wouldReturn] += 1;
    if (rec[a.recommend] != null) rec[a.recommend] += 1;
  }
  const ratings = {};
  for (const k of EXIT_RATINGS.map((x) => x.key)) ratings[k] = counts[k] ? Math.round((sums[k] / counts[k]) * 10) / 10 : null;
  return {
    sent: list.length,
    answered: done.length,
    responseRate: list.length ? done.length / list.length : null,
    reasons: EXIT_REASONS.map((r) => ({ key: r.key, label: reasonLabel(r, venue), count: reasons[r.key] })).filter((r) => r.count > 0).sort((a, b) => b.count - a.count),
    ratings,
    wouldReturn: wr,
    recommend: rec,
  };
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const first = (name) => String(name || 'there').trim().split(/\s+/)[0] || 'there';

/** The email and text that ask the leaver. */
export function inviteMessages({ name, venueName, url }) {
  const v = venueName || 'us';
  const subject = `A quick question from ${v}`;
  const text = `Hi ${first(name)}, thank you for working at ${v}. Could you spare 2 minutes to tell us why you left and what we could do better? Your honest answers help us. ${url} (the link works for ${EXIT_LINK_DAYS} days)`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:560px;line-height:1.5">
    <p>Hi ${esc(first(name))},</p>
    <p>Thank you for working at <strong>${esc(v)}</strong>. Could you spare 2 minutes to tell us why you left and what we could do better? Your honest answers help us make it a better place to work.</p>
    <p style="margin:22px 0"><a href="${esc(url)}" style="background:#15C26A;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:700">Answer the survey</a></p>
    <p style="color:#667">The link works for ${EXIT_LINK_DAYS} days. Your answers go to the owner${v === 'us' ? '' : ` of ${esc(v)}`}.</p>
  </div>`;
  const sms = `${v}: thanks for working with us. Could you spare 2 minutes to tell us why you left? ${url}`;
  return { subject, text, html, sms };
}

/** The email that tells the owner (and the others) what a leaver said. */
export function answersEmail({ name, venueName, leftOn, answers, boUrl, venue = null }) {
  const a = answers || {};
  const ynm = (v) => (YES_MAYBE_NO.find((x) => x.key === v)?.label || 'Not answered');
  const rows = [
    ['Main reason', reasonWords(a, venue)],
    ...EXIT_RATINGS.map((r) => [r.label, a.ratings?.[r.key] ? `${a.ratings[r.key]} out of 5` : 'Not answered']),
    ['Would work here again', ynm(a.wouldReturn)],
    ['Would recommend us as a place to work', ynm(a.recommend)],
    ['What we could have done better', a.better || 'Nothing written'],
    ['Anything else', a.anythingElse || 'Nothing written'],
  ];
  const left = venueWord('leaver', venue);
  const list = venueWord('Leavers', venue);
  const subject = `Exit survey: ${name || `a ${left}`} (${venueName || 'your site'})`;
  const text = [`${name || `A ${left}`} answered the exit survey${leftOn ? ` (left on ${leftOn})` : ''}.`, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', boUrl ? `See every answer in Back Office, Workforce, Staff, ${list}: ${boUrl}` : ''].join('\n');
  const html = `<div style="font-family:system-ui,sans-serif;max-width:600px;line-height:1.5">
    <p><strong>${esc(name || `A ${left}`)}</strong> answered the exit survey${leftOn ? ` (left on ${esc(leftOn)})` : ''}.</p>
    <table style="border-collapse:collapse;width:100%">${rows.map(([k, v]) => `<tr><td style="padding:8px 10px;border-bottom:1px solid #e5e8e6;color:#556;vertical-align:top;width:42%">${esc(k)}</td><td style="padding:8px 10px;border-bottom:1px solid #e5e8e6;white-space:pre-wrap">${esc(v)}</td></tr>`).join('')}</table>
    ${boUrl ? `<p style="margin-top:18px;color:#667">See every answer, and the reasons people leave, in Back Office: Workforce, Staff, ${list}.</p>` : ''}
  </div>`;
  return { subject, text, html };
}
