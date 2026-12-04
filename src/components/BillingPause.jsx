// src/components/BillingPause.jsx: "ServOS is paused on this site", with Pay now and a QR code.
//
// Billing lock, parts 2 and 3 (v5.12.218, Peter 4 Dec 2026). Rules in lib/billingNotice.js, the
// read and the pause memory in lib/useBillingNotice.js. A SCREEN ONLY: no order guard anywhere,
// nothing in the database refuses anything. Off until the owner switches it on
// (billing_lock_settings.pause_enabled, 20270105a_OPS_billing_pause.sql).
//
// WHERE (staff screens only; pinned by lib/billingPause.test.js):
//   * POS shell (App.jsx TillPauseGate): the pause screen takes the place of the surface, under
//     the top bar and beside the side bar. Still open: Orders (find, pay, collect, refund), a
//     table check that already has items, a counter order already started, an open bar tab. The
//     pause screen lists the open tables and tabs ("Close open tabs"). The top bar (clock out,
//     sign out, end of day there) is never covered.
//   * Back Office: every section but Billing, Reports, End of day, Sign in security and ServOS
//     messages (BO_OPEN_WHILE_PAUSED).
//   * Manager app: every tab but Reports and Team (MANAGER_OPEN_WHILE_PAUSED).
//   * Kitchen screens: NEVER paused (online and kiosk orders keep coming in); the strip says so.
//   * NEVER on a kiosk, online ordering, QR ordering, customer display or menu board.
// Paying anywhere makes the CRM send the news at once; while paused the screen asks every 60
// seconds and on coming to the front, and lets go by itself.
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useStore } from '../store';
import { getActiveCurrencyCode } from '../lib/currency';
import { useBillingPause } from '../lib/useBillingNotice';
import { pauseWords, openChecks, tillOpenWhilePaused, moneyText } from '../lib/billingNotice';

function PayQr({ url, size = 168 }) {
  const [qr, setQr] = useState(null);
  useEffect(() => {
    if (!url) { setQr(null); return undefined; }
    let live = true;
    QRCode.toDataURL(url, { width: 480, margin: 1, errorCorrectionLevel: 'M' })
      .then((u) => { if (live) setQr(u); })
      .catch(() => { if (live) setQr(null); });
    return () => { live = false; };
  }, [url]);
  if (!url) return null;
  return qr
    ? <img src={qr} alt="QR code to pay the ServOS invoice" data-testid="billing-pause-qr" width={size} height={size} style={{ borderRadius: 12, background: '#fff', padding: 8, display: 'block' }} />
    : <div style={{ width: size, height: size, borderRadius: 12, background: 'var(--bg3, #1e293b)' }} />;
}

/** The pause card itself. `children` = what is still open on this screen. */
export function BillingPauseScreen({ notice, onOpenBilling = null, children = null, compact = false }) {
  const w = pauseWords(notice);
  if (!w) return null;
  return (
    <div data-testid="billing-pause" style={{
      flex: 1, minWidth: 0, minHeight: compact ? 0 : '100%', display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
      padding: compact ? '8px 0 96px' : '40px 24px', overflowY: 'auto', fontFamily: 'inherit', color: 'var(--t1, #f1f5f9)',
    }}>
      <div className="sv-glass" style={{
        width: '100%', maxWidth: 620, borderRadius: 20, border: '1px solid var(--bdr, rgba(148,163,184,0.25))',
        background: 'var(--bg2, rgba(15,23,42,0.92))', padding: compact ? 20 : 32, display: 'flex', flexDirection: 'column', gap: 18,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span aria-hidden style={{ width: 12, height: 12, borderRadius: 99, background: '#ef4444', flex: 'none' }} />
          <h2 style={{ margin: 0, fontSize: compact ? 20 : 24, fontWeight: 800, lineHeight: 1.25 }}>{w.title}</h2>
        </div>
        <div style={{ fontSize: 15, lineHeight: 1.55, color: 'var(--t2, #cbd5e1)' }}>
          {w.lead}{w.amount ? <> Amount due: <strong style={{ color: 'var(--t1, #f1f5f9)' }}>{w.amount}</strong>.</> : null}
        </div>
        {w.payUrl ? (
          <div style={{ display: 'flex', gap: 22, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 220px', minWidth: 0 }}>
              <a href={w.payUrl} target="_blank" rel="noopener noreferrer" data-testid="billing-pay-now" style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '14px 22px', borderRadius: 12,
                background: 'var(--acc, #6366f1)', color: '#fff', fontWeight: 800, fontSize: 16, textDecoration: 'none', minHeight: 48,
              }}>Pay now</a>
              <div style={{ fontSize: 13, color: 'var(--t3, #94a3b8)', lineHeight: 1.5 }}>{w.scan} {w.after}</div>
            </div>
            <PayQr url={w.payUrl} size={compact ? 140 : 168} />
          </div>
        ) : (
          <div style={{ fontSize: 14, color: 'var(--t2, #cbd5e1)', lineHeight: 1.5 }}>
            {onOpenBilling ? <>An owner can pay in <button type="button" onClick={onOpenBilling} style={{ padding: 0, border: 'none', background: 'none', color: 'inherit', font: 'inherit', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}>Billing</button>. </> : `${w.noLink} `}
            {w.after}
          </div>
        )}
        {w.payUrl && onOpenBilling && (
          <button type="button" onClick={onOpenBilling} style={{
            alignSelf: 'flex-start', padding: '10px 16px', borderRadius: 10, border: '1px solid var(--bdr2, rgba(148,163,184,0.35))',
            background: 'transparent', color: 'var(--t1, #f1f5f9)', fontWeight: 700, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
          }}>See all invoices in Billing</button>
        )}
        {children}
      </div>
    </div>
  );
}

const rowBtn = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, width: '100%', minHeight: 48,
  padding: '12px 14px', borderRadius: 12, border: '1px solid var(--bdr, rgba(148,163,184,0.25))', background: 'var(--bg3, rgba(30,41,59,0.8))',
  color: 'var(--t1, #f1f5f9)', fontFamily: 'inherit', fontSize: 15, fontWeight: 700, cursor: 'pointer', textAlign: 'left',
};

/** POS: what can still be closed. Open tables and bar tabs, and the Orders screen. */
export function CloseOpenTabs() {
  const tables = useStore((s) => s.tables);
  const tabs = useStore((s) => s.tabs);
  const openTableInPOS = useStore((s) => s.openTableInPOS);
  const setActiveTab = useStore((s) => s.setActiveTab);
  const setSurface = useStore((s) => s.setSurface);
  const currency = getActiveCurrencyCode();
  const list = openChecks({ tables, tabs });
  return (
    <div data-testid="billing-close-open" style={{ display: 'flex', flexDirection: 'column', gap: 10, borderTop: '1px solid var(--bdr, rgba(148,163,184,0.25))', paddingTop: 18 }}>
      <div style={{ fontSize: 16, fontWeight: 800 }}>Close open tabs</div>
      <div style={{ fontSize: 13, color: 'var(--t3, #94a3b8)', lineHeight: 1.5 }}>
        New orders are paused. Open tables and tabs can still be paid and closed, and the Orders screen still works.
      </div>
      {list.length === 0 && <div style={{ fontSize: 14, color: 'var(--t2, #cbd5e1)' }}>Nothing is open on this POS.</div>}
      {list.map((c) => (
        <button key={`${c.kind}-${c.id}`} type="button" style={rowBtn}
          onClick={() => { if (c.kind === 'table') openTableInPOS?.(c.id); else { setActiveTab?.(c.id); setSurface?.('bar'); } }}>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {c.kind === 'table' ? `Table ${c.label}` : `Tab: ${c.label}`}
          </span>
          <span style={{ fontSize: 13, color: 'var(--t3, #94a3b8)', fontWeight: 600, flex: 'none' }}>
            {c.kind === 'table' ? `${c.count} ${c.count === 1 ? 'item' : 'items'}` : (moneyText(c.total, currency) || 'Open')}
          </span>
        </button>
      ))}
      <button type="button" style={{ ...rowBtn, justifyContent: 'center', background: 'transparent' }} onClick={() => setSurface?.('orders')}>
        Open the Orders screen
      </button>
    </div>
  );
}

/** POS shell: the surface, or the pause screen when the site is paused and the surface is not one that closes open checks. */
export function TillPauseGate({ locationId, children }) {
  const { notice, paused } = useBillingPause(locationId);
  const surface = useStore((s) => s.surface);
  const activeTableId = useStore((s) => s.activeTableId);
  const tables = useStore((s) => s.tables);
  const activeTabId = useStore((s) => s.activeTabId);
  const tabs = useStore((s) => s.tabs);
  const walkInOrder = useStore((s) => s.walkInOrder);
  if (!paused || !notice) return children;
  if (tillOpenWhilePaused({ surface, activeTableId, tables, activeTabId, tabs, walkInOrder })) return children;
  return <BillingPauseScreen notice={notice}><CloseOpenTabs /></BillingPauseScreen>;
}

/** Back Office and manager app: the section, or the pause screen. */
export function PauseGate({ locationId, open, onOpenBilling = null, compact = false, children }) {
  const { notice, paused } = useBillingPause(locationId);
  if (!paused || !notice || open) return children;
  return <BillingPauseScreen notice={notice} onOpenBilling={onOpenBilling} compact={compact} />;
}

/** The phone POS (MPOS): compact pause screen. Open tables to close, the Orders tab, and Me (sign out, clock out). */
export function MposPauseScreen({ notice, onOpenTable, onOrders, onMe }) {
  const tables = useStore((s) => s.tables);
  const tabs = useStore((s) => s.tabs);
  const list = openChecks({ tables, tabs });
  const open = list.filter((c) => c.kind === 'table');
  const tabCount = list.length - open.length;
  return (
    <BillingPauseScreen notice={notice} compact>
      <div data-testid="billing-close-open" style={{ display: 'flex', flexDirection: 'column', gap: 10, borderTop: '1px solid var(--bdr, rgba(148,163,184,0.25))', paddingTop: 16 }}>
        <div style={{ fontSize: 16, fontWeight: 800 }}>Close open tabs</div>
        <div style={{ fontSize: 13, color: 'var(--t3, #94a3b8)', lineHeight: 1.5 }}>
          New orders are paused. Open tables can still be paid and closed, and Orders still works.
        </div>
        {open.length === 0 && <div style={{ fontSize: 14, color: 'var(--t2, #cbd5e1)' }}>No open tables.</div>}
        {open.map((c) => (
          <button key={c.id} type="button" style={rowBtn} onClick={() => onOpenTable?.(c.id)}>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Table {c.label}</span>
            <span style={{ fontSize: 13, color: 'var(--t3, #94a3b8)', fontWeight: 600, flex: 'none' }}>{c.count} {c.count === 1 ? 'item' : 'items'}</span>
          </button>
        ))}
        {tabCount > 0 && <div style={{ fontSize: 13, color: 'var(--t3, #94a3b8)' }}>Bar tabs can be closed on the main POS.</div>}
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="button" style={{ ...rowBtn, justifyContent: 'center', background: 'transparent' }} onClick={onOrders}>Orders</button>
          <button type="button" style={{ ...rowBtn, justifyContent: 'center', background: 'transparent' }} onClick={onMe}>Sign out or clock out</button>
        </div>
      </div>
    </BillingPauseScreen>
  );
}
