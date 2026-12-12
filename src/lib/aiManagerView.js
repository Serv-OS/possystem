// src/lib/aiManagerView.js
//
// 5.12.237: the words and sorting for the new AI Manager page (Design Language v1, the page Peter
// voted Yes on 8 Dec 2026: a greeting by name, Do now and Today, buttons that say what happens,
// an All clear moment). Pure, so node --test can check every word. No em or en dashes, never "till".

/** The first name to greet, or '' when we only have an email. */
export function firstName(userName) {
  const s = String(userName || '').trim();
  if (!s || s.includes('@')) return '';
  return s.split(/\s+/)[0].replace(/^./, (c) => c.toUpperCase());
}

/** "Good morning", "Good afternoon" or "Good evening" for the local hour. */
export function greeting(hour) {
  const h = Number(hour);
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

/** The headline: hello, and how many things need you (or All clear). */
export function helloLine({ hour, userName, waiting }) {
  const name = firstName(userName);
  const hi = `${greeting(hour)}${name ? `, ${name}` : ''}.`;
  const n = Math.max(0, Number(waiting) || 0);
  return { hi, need: n ? `${n} thing${n === 1 ? ' needs' : 's need'} you.` : 'All clear.' };
}

/** Do now (urgent) or Today. */
export const laneOf = (item) => (item?.urgent ? 'now' : 'today');

/** Waiting items in their lanes, oldest first in each. */
export function lanes(waiting) {
  const list = Array.isArray(waiting) ? waiting : [];
  const by = (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''));
  return { now: list.filter((i) => laneOf(i) === 'now').sort(by), today: list.filter((i) => laneOf(i) === 'today').sort(by) };
}

/** "waiting 3 min", "waiting 2 hours", "waiting 1 day". */
export function waitingWords(createdAt, nowMs = Date.now()) {
  const t = Date.parse(createdAt || '');
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((nowMs - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `waiting ${mins} min`;
  const h = Math.round(mins / 60);
  if (h < 24) return `waiting ${h} hour${h === 1 ? '' : 's'}`;
  const d = Math.round(h / 24);
  return `waiting ${d} day${d === 1 ? '' : 's'}`;
}

/** The agent's name as a person reads it. */
export const AGENT_NAMES = Object.freeze({
  morning_brief: 'Morning brief', device_doctor: 'Device doctor', shift_manager: 'Shift manager',
  stock_watch: 'Stock', customer_care: 'Customers', cards_cash: 'Cards and cash',
});
export const agentName = (a) => AGENT_NAMES[a] || 'AI';

/** The Yes and No buttons, in words that say what happens. A note has Got it and Dismiss. */
export function buttonWords(item) {
  if (!item?.is_write) return { yes: 'Got it', no: 'Dismiss' };
  switch (item.kind) {
    case 'timesheet.approve': return { yes: 'Yes, approve it', no: 'No, leave it' };
    case 'timeoff.decide': return item.decision === 'denied' ? { yes: 'Yes, turn it down', no: 'No, leave it' } : { yes: 'Yes, approve it', no: 'No, leave it' };
    case 'po.raise': return { yes: 'Yes, send the order', no: "No, I'll order" };
    case 'timesheet.clock_out': return { yes: 'Yes, clock them out', no: "No, I'll check" };
    case 'swap.decide': return { yes: 'Yes, approve the swap', no: "No, I'll decide" };
    case 'printer.update_ip': return { yes: 'Yes, fix the printer', no: 'No, leave it' };
    case 'print.retry': return { yes: 'Yes, reprint', no: 'No, leave it' };
    case 'unifi.fixed_ip': return { yes: 'Yes, lock the address', no: 'No, leave it' };
    default: return { yes: 'Yes', no: 'No' };
  }
}

/** What Yes does, in one line, for writes (the "does" box). '' for a note. */
export function yesDoes(item) {
  if (!item?.is_write) return '';
  switch (item.kind) {
    case 'timesheet.approve': return 'Tap Yes and the timesheet is approved for payroll.';
    case 'timeoff.decide': return item.decision === 'denied' ? 'Tap Yes and the request is turned down.' : 'Tap Yes and the time off is approved.';
    case 'po.raise': return 'Tap Yes and the order is sent to the supplier.';
    case 'timesheet.clock_out': return 'Tap Yes and they are clocked out now.';
    case 'swap.decide': return 'Tap Yes and the shift moves to them. Both are told.';
    case 'printer.update_ip': return 'Tap Yes and every POS prints to the new address.';
    case 'print.retry': return 'Tap Yes and the stuck tickets print again.';
    case 'unifi.fixed_ip': return 'Tap Yes and the router keeps the printer on this address for good.';
    default: return '';
  }
}

/** Where a note's Open button goes (Back Office section), by the payload's open word. */
export const OPEN_SECTIONS = Object.freeze({
  invoices: { section: 'invoices', label: 'Open invoices' },
  reviews: { section: 'reviews', label: 'Open reviews' },
  bookings: { section: 'table-bookings', label: 'Open bookings' },
  payments: { section: 'card-payments', label: 'Open card payments' },
  cash: { section: 'cashdrawers', label: 'Open cash drawers' },
  status: { section: 'devices', label: 'Open devices' },
  menu: { section: 'menu', label: 'Open menu' },            // 5.12.255: sold out everywhere
  marketing: { section: 'campaigns', label: 'Open marketing' },   // 5.12.255: quiet day offer
  rota: { section: 'wf-rota', label: 'Open rota' },         // 5.12.255: rota gaps
  prep: { section: 'batches', label: 'Open prep list' },    // 5.12.296: made items that run out
});

/** Today's score for the ring: jobs done (24 h) out of done plus waiting. */
export function ringOf(doneCount, waitingCount) {
  const done = Math.max(0, Number(doneCount) || 0), waiting = Math.max(0, Number(waitingCount) || 0);
  const total = done + waiting;
  return { done, total, part: total ? done / total : 1 };
}
