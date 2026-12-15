/**
 * Set agreed terms: Agreed until and Allowed difference % for the ticked rows of a supplier's Items
 * tab in one go, for a supplier with agreed prices (a contract renewed for a whole price list). Each
 * pack is saved through stock_save_supplier_item with only those two fields and its row version, one
 * after another; what did not save is said by name. Rules and words: lib/stock/agreedPriceRules.js.
 */
import { useState } from 'react';
import { stockApi } from '../../../../lib/stock/stockApi';
import { agreedPatch, agreedBulkSaves, agreedBulkWords } from '../../../../lib/stock/agreedPriceRules';
import AgreedTermsFields from '../items/AgreedTermsFields';
import { Btn, Modal, uiSv as ui } from '../stockUi';

export default function SetAgreedTermsModal({ rows, supplierName = '', siteIds = [], today = null, venue = null, onDone, onClose }) {
  const [draft, setDraft] = useState({ agreed_until: '', allowed_diff_pct: '' });
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(null);   // { done, total } while saving
  const upd = (k, v) => setDraft((d) => ({ ...d, [k]: v }));
  const n = (rows || []).length;

  const save = async () => {
    setProblem('');
    const agreed = agreedPatch(draft, true);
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
    <Modal title="Set agreed terms" onClose={busy ? () => {} : onClose} width={560} dirty={!busy && !!(draft.agreed_until || draft.allowed_diff_pct)}
      footer={<><span style={ui.sub}>{busy ? `Saving ${busy.done + 1} of ${busy.total}` : ''}</span><span style={{ flex: 1 }} /><Btn onClick={onClose} disabled={!!busy}>Cancel</Btn><Btn kind="primary" onClick={save} disabled={!!busy || !n}>{busy ? 'Saving…' : 'Save'}</Btn></>}>
      <div style={{ ...ui.sub, marginBottom: 10 }}>
        {n === 1 ? '1 ticked item' : `${n} ticked items`}{supplierName ? ` from ${supplierName}` : ''}. Both boxes are set on every ticked item. Leave a box empty for no end date, or 0% allowed.
      </div>
      <AgreedTermsFields value={draft} onChange={upd} today={today} venue={venue} />
      {problem && <div style={{ ...ui.err, marginTop: 10 }}>{problem}</div>}
    </Modal>
  );
}
