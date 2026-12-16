/**
 * Produce > Prep, a day already passed (5.12.316, the Prep spec of 15 Dec 2026): what was made, by whom, what was
 * planned and never recorded, and an amount somebody set. Read only: a batch is corrected on Produce > Batches.
 * Data: stock_prep_past (20270201a).
 */
import { useEffect, useState } from 'react';
import { stockApi } from '../../../lib/stock/stockApi';
import { addDays, dayHead, makeParts, cookWords, pastFromServer, pastSummary, plannedWords } from '../../../lib/stock/prepPlan';
import { timeText } from '../../../lib/venueDates';
import { Btn, Notice, TableWrap, Th, Td, ErrorLine, EmptyLine, uiSv as ui } from '../stock/stockUi';

const small = { fontSize: 15, color: 'var(--t3)', marginTop: 3 };
const step = { minHeight: 48, minWidth: 48, padding: 0, borderRadius: 12, border: '1px solid var(--bdr2)', background: 'var(--bg1)', color: 'var(--t1)', fontFamily: 'inherit', fontSize: 20, fontWeight: 700, cursor: 'pointer' };

export default function PrepPast({ siteId, today, day, onDay, onToday, onBatches }) {
  const [state, setState] = useState({ day: null, past: null, error: null });
  useEffect(() => {
    let live = true;
    stockApi.prepPast(siteId, day).then((r) => { if (live) setState({ day, past: r.error ? null : pastFromServer(r.data), error: r.error || null }); });
    return () => { live = false; };
  }, [siteId, day]);

  const loading = state.day !== day;
  const past = loading ? null : state.past;
  const yesterday = addDays(today, -1);
  const oldest = addDays(today, -400);
  const go = (d) => { if (d && d >= oldest && d <= yesterday) onDay(d); };

  return (
    <>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '4px 0 18px' }}>
        <button type="button" style={step} aria-label="The day before" onClick={() => go(addDays(day, -1))} disabled={day <= oldest}>‹</button>
        <div style={{ fontSize: 20, fontWeight: 700, minWidth: 120, textAlign: 'center' }}>{day === yesterday ? 'Yesterday' : dayHead({ day })}</div>
        <button type="button" style={{ ...step, opacity: day >= yesterday ? 0.4 : 1 }} aria-label="The day after" onClick={() => go(addDays(day, 1))} disabled={day >= yesterday}>›</button>
        <input type="date" aria-label="Pick a day" value={day} min={oldest} max={yesterday} onChange={(e) => go(e.target.value)} style={{ ...ui.input, width: 'auto' }} />
        <span style={{ flex: 1 }} />
        <Btn kind="primary" onClick={onToday}>Back to today</Btn>
      </div>

      {loading && <EmptyLine>Loading…</EmptyLine>}
      {!loading && state.error?.needsUpdate && <Notice tone="warn">Past days need a database update. Ask ServOS to run it.</Notice>}
      {!loading && state.error && !state.error.needsUpdate && <ErrorLine error={state.error} />}
      {past && past.rows.length === 0 && <EmptyLine>Nothing was made or planned {day === yesterday ? 'yesterday' : `on ${dayHead({ day })}`}.</EmptyLine>}
      {past && past.rows.length > 0 && (
        <>
          <div style={{ ...ui.sub, marginBottom: 12 }}>{pastSummary(past)}</div>
          <TableWrap>
            <thead><tr><Th>Item</Th><Th right>Made</Th><Th>Made by</Th><Th>Planned</Th></tr></thead>
            <tbody>
              {past.rows.map((r) => {
                const parts = makeParts(r.made, r);
                return (
                  <tr key={r.itemId}>
                    <Td strong>{r.name}</Td>
                    <Td num>
                      {r.made > 0 ? <b>{parts.main}</b> : <span style={{ color: 'var(--t3)' }}>none</span>}
                      {parts.sub && <div style={small}>{parts.sub}</div>}
                    </Td>
                    <Td>
                      {r.batches.map((b) => (
                        <div key={b.id}>
                          {b.byName || 'Name not kept'}{b.at && <span style={{ color: 'var(--t3)' }}> {timeText(b.at, past.tz)}</span>}
                          {r.batches.length > 1 && <span style={{ color: 'var(--t3)' }}> · {cookWords(b.qty, r)}</span>}
                        </div>
                      ))}
                    </Td>
                    <Td>
                      {r.set && <div>{cookWords(r.set.qty, r) || 'none'}<span style={{ color: 'var(--t3)' }}> set by {r.set.byName || 'hand'}</span></div>}
                      {r.notMade.map((x, i) => <div key={i} style={{ color: 'var(--orn, #B45309)', fontWeight: 600 }}>{plannedWords(x)} planned, not recorded</div>)}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
          <div style={{ ...small, marginTop: 12 }}>To put a batch right, open <Btn kind="link" small onClick={onBatches}>Batches</Btn></div>
        </>
      )}
    </>
  );
}
