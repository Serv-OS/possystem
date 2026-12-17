/**
 * DayPicker: the seven days as buttons, Monday first, each on or off (5.12.318: the delivery days of one site,
 * as the older one site supplier form had them). value and onChange hold the day codes suppliers.delivery_days
 * does: ['mon', 'thu'].
 */

import { WEEK_COLUMNS, DAY_CODES, dayLabel, dayName } from '../../../../lib/stock/orderRules';

export default function DayPicker({ value = [], onChange, disabled = false }) {
  const on = new Set(value || []);
  return (
    <div role="group" aria-label="Days" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6, maxWidth: 560 }}>
      {WEEK_COLUMNS.map((d) => {
        const code = DAY_CODES[d];
        const is = on.has(code);
        return (
          <button key={d} type="button" aria-pressed={is} aria-label={dayName(d)} disabled={disabled}
            onClick={() => onChange?.(WEEK_COLUMNS.map((x) => DAY_CODES[x]).filter((c) => (c === code ? !is : on.has(c))))}
            style={{ minHeight: 48, borderRadius: 12, fontSize: 17, fontWeight: 700, fontFamily: 'inherit', cursor: disabled ? 'default' : 'pointer',
              background: is ? 'var(--acc-d)' : 'var(--bg2)', color: is ? 'var(--acc)' : 'var(--t3)', border: `1px solid ${is ? 'var(--acc-b, var(--acc))' : 'var(--bdr)'}` }}>
            {dayLabel(d)}
          </button>
        );
      })}
    </div>
  );
}
