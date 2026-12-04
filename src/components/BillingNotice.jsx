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
import { useBillingNotice } from '../lib/useBillingNotice';
import { noticeWords } from '../lib/billingNotice';

export default function BillingNotice({ locationId, onOpenBilling = null, compact = false, style = null }) {
  const notice = useBillingNotice(locationId);
  const w = notice ? noticeWords(notice) : null;
  if (!w) return null;
  return (
    <div role="status" data-testid="billing-notice" style={{
      flex: 'none', display: 'flex', alignItems: 'center', gap: 10,
      padding: compact ? '6px 12px' : '7px 20px',
      background: 'rgba(245,166,35,0.14)', borderBottom: '1px solid rgba(245,166,35,0.45)',
      color: 'var(--t1, #f1f5f9)', fontSize: compact ? 12.5 : 13, lineHeight: 1.4, fontFamily: 'inherit',
      ...style,
    }}>
      <span aria-hidden style={{ width: 8, height: 8, borderRadius: 99, background: '#f5a623', flex: 'none' }} />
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
