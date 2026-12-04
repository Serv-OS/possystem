// src/components/BillingNotice.jsx: a thin strip, "Your ServOS invoice is 3 days overdue."
//
// Billing lock, part 1: WARNING ONLY (Peter, 4 Dec 2026). Rules in lib/billingNotice.js, the
// read in lib/useBillingNotice.js. Nothing is locked or blocked; there is no button to put it off.
//
// WHERE IT IS MOUNTED (staff screens only; pinned by lib/billingNotice.test.js):
//   * App.jsx, the till shell (Floor, POS, Bar, Orders) under the shift bar, in the flow of the
//     page, so it pushes the screen down by one line and never covers an order button;
//   * App.jsx, a paired kitchen screen (KDSSurface billingNotice), at the top of the board;
//   * BackOfficeApp.jsx, over every section, with "Billing" as a link to the Billing section;
//   * ManagerSurface.jsx, the manager app, under its header.
// NEVER on a kiosk, online ordering, QR, customer display, menu board or any customer page.
// Fail open: no answer, or any error, and it renders nothing.
//
// 5.12.218 (parts 2 and 3): the words follow the pause. "ServOS pauses at the start of trading
// tomorrow", "...at the start of the next trading day" (paused in the database, this screen
// waiting for the trading day start), and once paused "ServOS is paused on this site." The
// kitchen (`kitchen`) is never paused: its strip says so and the board keeps working. After a
// pause lets go, a green "Thanks, ServOS is running again." for a few seconds.
import { useBillingPause } from '../lib/useBillingNotice';
import { noticeWords } from '../lib/billingNotice';

export const THANKS_TEXT = 'Thanks, ServOS is running again.';

export default function BillingNotice({ locationId, onOpenBilling = null, compact = false, style = null, kitchen = false }) {
  const { notice, paused, waiting, thanked } = useBillingPause(locationId);
  const w = notice ? noticeWords(notice, { paused, waiting, kitchen }) : null;
  if (!w && thanked) {
    return (
      <div role="status" data-testid="billing-thanks" style={{
        flex: 'none', display: 'flex', alignItems: 'center', gap: 10,
        padding: compact ? '6px 12px' : '7px 20px',
        background: 'rgba(34,197,94,0.14)', borderBottom: '1px solid rgba(34,197,94,0.45)',
        color: 'var(--t1, #f1f5f9)', fontSize: compact ? 12.5 : 13, lineHeight: 1.4, fontFamily: 'inherit', fontWeight: 700,
        ...style,
      }}>
        <span aria-hidden style={{ width: 8, height: 8, borderRadius: 99, background: '#22c55e', flex: 'none' }} />
        {THANKS_TEXT}
      </div>
    );
  }
  if (!w) return null;
  const red = paused;
  return (
    <div role="status" data-testid="billing-notice" style={{
      flex: 'none', display: 'flex', alignItems: 'center', gap: 10,
      padding: compact ? '6px 12px' : '7px 20px',
      background: red ? 'rgba(239,68,68,0.14)' : 'rgba(245,166,35,0.14)', borderBottom: `1px solid ${red ? 'rgba(239,68,68,0.45)' : 'rgba(245,166,35,0.45)'}`,
      color: 'var(--t1, #f1f5f9)', fontSize: compact ? 12.5 : 13, lineHeight: 1.4, fontFamily: 'inherit',
      ...style,
    }}>
      <span aria-hidden style={{ width: 8, height: 8, borderRadius: 99, background: red ? '#ef4444' : '#f5a623', flex: 'none' }} />
      <span style={{ minWidth: 0 }}>
        <strong style={{ fontWeight: 700 }}>{w.lead}</strong> {w.pause} {w.where}
        {onOpenBilling ? (
          <button type="button" onClick={onOpenBilling} style={{
            padding: 0, border: 'none', background: 'none', color: 'inherit', font: 'inherit',
            fontWeight: 700, textDecoration: 'underline', cursor: 'pointer',
          }}>{w.link}</button>
        ) : w.link}
        {w.end}
      </span>
    </div>
  );
}
