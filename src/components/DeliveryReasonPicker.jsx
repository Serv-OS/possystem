// src/components/DeliveryReasonPicker.jsx
//
// Round 2 (UrbanPiper): Reject on a delivery app order asks why, from the server's own list
// (UP_CANCEL_REASONS in supabase/functions/_shared/urbanpiper-map.ts, read through
// lib/urbanpiperPos cancelReasons). The platform gets the reason code; staff see plain words.

import { cancelReasons } from '../lib/urbanpiperPos.js';

export default function DeliveryReasonPicker({ who, orderRef, onPick, onClose }) {
  const reasons = cancelReasons();
  return (
    <div role="dialog" aria-modal="true" aria-label="Why are you rejecting this order?"
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: 'min(460px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', background: 'var(--bg2)', color: 'var(--t1)', borderRadius: 16, border: '1px solid var(--bdr)', padding: 18, boxShadow: '0 24px 70px rgba(0,0,0,0.5)' }}>
        <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 4 }}>Why are you rejecting this order?</div>
        <div style={{ fontSize: 14, color: 'var(--t3)', marginBottom: 12 }}>{who ? `${who} ` : ''}{orderRef ? `order ${orderRef}. ` : ''}The customer is told by the delivery app.</div>
        <div style={{ display: 'grid', gap: 8 }}>
          {reasons.map((r) => (
            <button key={r.code} type="button" onClick={() => onPick?.(r.code)} data-reason={r.code}
              style={{ minHeight: 48, textAlign: 'left', padding: '0 14px', borderRadius: 10, border: '1px solid var(--bdr2)', background: 'var(--bg1)', color: 'var(--t1)', fontSize: 16, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
              {r.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => onClose?.()}
          style={{ marginTop: 12, width: '100%', minHeight: 48, borderRadius: 10, border: 'none', background: '#475569', color: '#fff', fontSize: 16, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>
          Keep the order
        </button>
      </div>
    </div>
  );
}
