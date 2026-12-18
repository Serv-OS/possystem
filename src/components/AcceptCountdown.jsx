// src/components/AcceptCountdown.jsx
//
// Round 2 (UrbanPiper): how long staff have to accept a delivery app order before the platform
// cancels it (customer.acceptBy, set by the server only for orders that need a ServOS accept).
// The words are lib/urbanpiperPos acceptCountdown; this only ticks once a second.

import { useEffect, useState } from 'react';
import { acceptCountdown } from '../lib/urbanpiperPos.js';

const COLOURS = { info: 'var(--t2)', warn: '#d97706', bad: '#ef4444' };

export default function AcceptCountdown({ acceptBy, size = 11, style = null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!acceptBy) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [acceptBy]);
  const c = acceptCountdown(acceptBy, now);
  if (!c) return null;
  return (
    <span data-accept-countdown={c.tone} style={{ fontSize: size, fontWeight: 800, color: COLOURS[c.tone] || COLOURS.info, fontVariantNumeric: 'tabular-nums', ...(style || {}) }}>
      {c.text}
    </span>
  );
}
