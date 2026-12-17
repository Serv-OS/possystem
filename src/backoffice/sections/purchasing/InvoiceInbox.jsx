// purchasing/InvoiceInbox.jsx: the invoice inbox (multi site stock Drop 3, v5.11.96, contract 3.2 and
// 4.2, decision 12). The address line (or, until the inbound provider exists, Upload only), Upload,
// the list of invoices waiting, "Which site?" to place one by hand, Ignore, Open the file, and Post
// (opens the site's invoice review with the scan).
//
// 5.12.318: with one site every file is for that site, so there is nothing to place: no Where, no Which site?,
// no Placed list (a file placed by itself is simply waiting), and Post is there at once.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { useStockScope } from '../../StockScope';
import { stockApi } from '../../../lib/stock/stockApi';
import { placedWords, inboxLine } from '../../../../supabase/functions/_shared/invoiceInbox.js';
import { atWords, pageOfStatuses, byCreatedAt } from '../../../lib/stock/purchasingWords';
import { Btn, Segmented, TableWrap, Th, Td, ShowMore, ErrorLine, EmptyLine, Notice, uiSv as ui } from '../stock/stockUi';
import { usePaged, useSiteZones } from './usePaged';

const STATUSES = [{ value: 'waiting', label: 'Waiting' }, { value: 'placed', label: 'Placed' }, { value: 'posted', label: 'Posted' }, { value: 'ignored', label: 'Ignored' }];

// with one site: the statuses that mean anything there, and the line about the address
const ONE_SITE_STATUSES = STATUSES.filter((s) => s.value !== 'placed');
const oneSiteInboxLine = (address) => (address
  ? `Send invoices to ${address}. They wait here until you post them.`
  : inboxLine(null));

export default function InvoiceInbox({ orgCtx = null, onPost = null }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  void orgCtx; // the contract's prop; the inbox needs only the company
  const [status, setStatus] = useState('waiting');
  const [address, setAddress] = useState(undefined);
  const [busy, setBusy] = useState(null);
  const file = useRef(null);
  const editor = sc.canEditCompany('purchasing');
  useEffect(() => {
    let on = true;
    if (!editor || !sc.orgId) return undefined;
    stockApi.inboxAddress(sc.orgId).then((r) => { if (on) setAddress(r.error ? null : (r.data?.address || null)); });
    return () => { on = false; };
  }, [editor, sc.orgId]);
  const one = !sc.multi;
  const fetchPage = useCallback((after) => {
    const read = (st, from) => stockApi.inboxPage({ orgId: sc.orgId, status: st, after: from });
    return one && status === 'waiting' ? pageOfStatuses(read, ['waiting', 'placed'], after, byCreatedAt) : read(status, after);
  }, [sc.orgId, status, one]);
  const p = usePaged(fetchPage, `${sc.orgId}|${status}`);
  // 5.12.57 (batch 8): the arrival time on the placed site's clock, else the active venue's (never London for a US company)
  const zones = useSiteZones(p.rows.map((r) => r.location_id));
  const upload = async (f) => {
    if (!f) return;
    setBusy('upload');
    const r = await stockApi.inboxUpload(sc.orgId, f);
    setBusy(null);
    if (file.current) file.current.value = '';
    showToast?.(r.error ? r.error.message : `${f.name} is in the inbox.`, r.error ? 'error' : 'success');
    p.reload();
  };
  const place = async (row, siteId) => {
    if (!siteId) return;
    setBusy(row.id);
    const r = await stockApi.inboxPlace(row.id, siteId);
    setBusy(null);
    showToast?.(r.error ? r.error.message : `Placed at ${sc.siteName(siteId)}.`, r.error ? 'error' : 'success');
    p.reload();
  };
  const ignore = async (row) => {
    setBusy(row.id);
    const r = await stockApi.inboxIgnore(row.id);
    setBusy(null);
    if (r.error) showToast?.(r.error.message, 'error');
    p.reload();
  };
  const [posting, setPosting] = useState(null);
  const post = async (row) => { setPosting(row.id); try { await onPost?.(row); } finally { setPosting(null); } };
  const openFile = async (row) => {
    const r = await stockApi.inboxFileUrl(row.file_path);
    if (r.error || !r.data) { showToast?.(r.error?.message || 'Could not open the file.', 'error'); return; }
    window.open(r.data, '_blank', 'noopener');
  };
  return (
    <div>
      <div style={{ marginBottom: 12 }}><Notice tone="info">{one ? oneSiteInboxLine((editor && sc.orgId && address) || null) : inboxLine((editor && sc.orgId && address) || null)}</Notice></div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <Segmented value={status} options={one ? ONE_SITE_STATUSES : STATUSES} onChange={setStatus} small />
        <span style={{ marginLeft: 'auto' }} />
        {editor && <input ref={file} type="file" accept="application/pdf,image/*" style={{ display: 'none' }} onChange={(e) => upload(e.target.files?.[0])} />}
        {editor && <Btn kind="primary" disabled={busy === 'upload'} onClick={() => file.current?.click()}>{busy === 'upload' ? 'Uploading…' : 'Upload'}</Btn>}
      </div>
      <ErrorLine error={p.error} />
      {p.loading ? <EmptyLine>Loading…</EmptyLine> : !p.rows.length && !p.error ? <EmptyLine>Nothing in the inbox.</EmptyLine> : (
        <TableWrap minWidth={one ? 680 : 860}>
          <thead><tr><Th>Arrived</Th><Th>From</Th><Th>File</Th><Th>Supplier</Th>{!one && <Th>Where</Th>}{!one && <Th>Which site?</Th>}<Th> </Th></tr></thead>
          <tbody>
            {p.rows.map((r) => (
              <tr key={r.id}>
                <Td grey>{atWords(r.created_at, zones[r.location_id] || null, { withDate: true })}</Td>
                <Td>{r.from_email || (r.source === 'upload' ? 'Uploaded' : '')}{r.subject ? <div style={ui.sub}>{r.subject}</div> : null}</Td>
                <Td><Btn small kind="link" onClick={() => openFile(r)}>{r.file_name || 'Open the file'}</Btn></Td>
                <Td>{r.supplier_name || ''}{r.account_number ? <div style={ui.sub}>Account {r.account_number}</div> : null}</Td>
                {!one && <Td grey>{placedWords(r)}</Td>}
                {!one && <Td>
                  {(r.status === 'waiting' || r.status === 'placed') && (
                    <select value={r.location_id || ''} disabled={busy === r.id} onChange={(e) => place(r, e.target.value)} style={{ ...ui.input, width: 170 }} aria-label="Which site?">
                      <option value="">Which site?</option>
                      {(sc.sites || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  )}
                </Td>}
                <Td right>
                  <span style={{ display: 'inline-flex', gap: 6 }}>
                    {(r.location_id || one) && r.status !== 'posted' && r.status !== 'ignored' && <Btn small kind="primary" disabled={posting === r.id} onClick={() => post(r)}>{posting === r.id ? 'Opening…' : 'Post'}</Btn>}
                    {editor && (r.status === 'waiting' || (one && r.status === 'placed')) && <Btn small disabled={busy === r.id} onClick={() => ignore(r)}>Ignore</Btn>}
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <ShowMore next={p.next} busy={p.more} onMore={p.showMore} />
    </div>
  );
}
