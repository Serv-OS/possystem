/**
 * Set agreed terms: Agreed until and Allowed difference % for the ticked rows of a supplier's Items
 * tab in one go, for a supplier with agreed prices (a contract renewed for a whole price list). Each
 * pack is saved through stock_save_supplier_item with its row version, one after another; what did
 * not save is said by name. Only a box that is filled is sent: an empty box keeps each pack's own
 * value (renewing the date never resets each pack's Allowed difference %), and a Clear tick under a
 * box empties it on every ticked pack (agreedBulkPatch). Rules and words: lib/stock/agreedPriceRules.js.
 */
import { useState } from 'react';
import { stockApi } from '../../../../lib/stock/stockApi';
import { agreedBulkPatch, agreedBulkSaves, agreedBulkWords, agreedBulkHelp } from '../../../../lib/stock/agreedPriceRules';
import AgreedTermsFields from '../items/AgreedTermsFields';
import { Btn, Modal, uiSv as ui } from '../stockUi';

const EMPTY = { agreed_until: '', allowed_diff_pct: '', clear_until: false, clear_pct: false };

export default function SetAgreedTermsModal({ rows, supplierName = '', siteIds = [], today = null, venue = null, onDone, onClose }) {
  const [draft, setDraft] = useState(EMPTY);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(null);   // { done, total } while saving
  const upd = (k, v) => { setProblem(''); setDraft((d) => ({ ...d, [k]: v })); };
  const n = (rows || []).length;
  const touched = !!(draft.agreed_until || draft.allowed_diff_pct || draft.clear_until || draft.clear_pct);

  const save = async () => {
    setProblem('');
    const agreed = agreedBulkPatch(draft);
    if (agreed.problem) { setProblem(agreed.problem); return; }
    const saves = agreedBulkSaves(rows, agreed.patch, siteIds);
    const failed = [];
    for (let i = 0; i < saves.length; i++) {
      setBusy({ done: i, total: saves.length });
      const s = saves[i];
      let r;
      try { r = await stockApi.saveSupplierItem(s.si, s.version, 'purchasing'); } catch (e) { r = { error: e }; }
      if (r?.error) failed.push({ name: s.name, message: r.error.message });
    }
    setBusy(null);
    onDone?.(agreedBulkWords(saves.length, failed));
  };

  return (
    <Modal title="Set agreed terms" onClose={busy ? () => {} : onClose} width={560} dirty={!busy && touched}
      footer={<><span style={ui.sub}>{busy ? `Saving ${busy.done + 1} of ${busy.total}` : ''}</span><span style={{ flex: 1 }} /><Btn onClick={onClose} disabled={!!busy}>Cancel</Btn><Btn kind="primary" onClick={save} disabled={!!busy || !n || !touched}>{busy ? 'Saving…' : 'Save'}</Btn></>}>
      <div style={{ ...ui.sub, marginBottom: 10 }}>{agreedBulkHelp(n, supplierName)}</div>
      <AgreedTermsFields value={draft} onChange={upd} today={today} venue={venue} bulk />
      {problem && <div style={{ ...ui.err, marginTop: 10 }}>{problem}</div>}
    </Modal>
  );
}
