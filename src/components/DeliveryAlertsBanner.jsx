// src/components/DeliveryAlertsBanner.jsx
//
// Round 2 (UrbanPiper): what device_status says is wrong (a delivery app switched the store off,
// an order that failed, a menu that did not go) as a strip on the POS. Each alert can be dismissed;
// one that is still there 30 minutes later comes back. The words are the server's own sentences.

import { useEffect, useState } from 'react';
import { getActiveLocationSync } from '../lib/supabase';
import { getUrbanpiperAlerts, URBANPIPER_STATUS_EVENT } from '../lib/deliveryAppPush';
import { alertsToShow, alertKey } from '../lib/urbanpiperPos.js';

const DISMISSED_KEY = 'rpos-urbanpiper-alerts-dismissed';
const readDismissed = () => { try { return JSON.parse(localStorage.getItem(DISMISSED_KEY) || '{}') || {}; } catch { return {}; } };

export default function DeliveryAlertsBanner() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((x) => x + 1);
    window.addEventListener(URBANPIPER_STATUS_EVENT, bump);
    const t = setInterval(bump, 60_000);
    return () => { window.removeEventListener(URBANPIPER_STATUS_EVENT, bump); clearInterval(t); };
  }, []);
  const locId = getActiveLocationSync();
  if (!locId) return null;
  const list = alertsToShow(getUrbanpiperAlerts(locId), readDismissed(), Date.now());
  if (!list.length) return null;
  const dismiss = (a) => {
    const d = readDismissed();
    d[alertKey(a)] = Date.now();
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(d)); } catch { /* ignore */ }
    setTick((x) => x + 1);
  };
  return (
    <div data-delivery-alerts style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 16px 0' }}>
      {list.map((a) => {
        const bad = a.kind === 'order_failed';
        return (
          <div key={alertKey(a)} role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 10,
            background: bad ? '#ef444418' : '#f59e0b18', border: `1px solid ${bad ? '#ef444466' : '#f59e0b66'}`, color: 'var(--t1)', fontSize: 14, fontWeight: 600 }}>
            <span style={{ flex: 1, minWidth: 0 }}>{a.message}</span>
            <button type="button" onClick={() => dismiss(a)} style={{ minHeight: 36, padding: '0 12px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>
              Dismiss
            </button>
          </div>
        );
      })}
    </div>
  );
}
