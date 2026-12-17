/**
 * AddSupplierOneSite: + Add supplier for a company with one site (5.12.318, one set of screens). Everything
 * the older one site form took in one go, in one save: the contact, the account number, the order email, the
 * minimum, the payment terms, the delivery days with one order by time (the day before), the comments and
 * Accept price changes. No site to choose: it is for the one site. Finer order by times, per day, are on the
 * supplier's Delivery days tab.
 */

import { useState } from 'react';
import { stockApi } from '../../../../lib/stock/stockApi';
import { oneSiteDraft, newOneSiteSupplier } from '../../../../lib/stock/supplierListRules';
import { stockPlaceholders } from '../../../../lib/stock/stockRegion';
import { useSiteCurrency } from '../useSiteCurrency';
import { Btn, Modal, Field, uiSv as ui, ErrorLine } from '../stockUi';
import DayPicker from './DayPicker';

const EMPTY = { ...oneSiteDraft(null), delivery_days: [], cutoff_time: '' };

export default function AddSupplierOneSite({ siteId, onSaved, onClose }) {
  const ph = stockPlaceholders(useSiteCurrency(siteId)); // a .com example at a US site
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => { const v = e?.target ? e.target.value : e; setForm((f) => ({ ...f, [k]: v })); };

  const save = async () => {
    const checked = newOneSiteSupplier(form, siteId);
    if (!checked.ok) { setError(new Error(checked.error)); return; }
    setBusy(true); setError(null);
    const r = await stockApi.saveSupplier({ supplier: checked.supplier, sites: [{ location_id: siteId, on: true }], version: null, section: 'purchasing' });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onSaved?.(r.data?.id || null, checked.supplier.name);
  };

  const box = (key, label, extra = {}) => (
    <Field label={label}><input value={form[key]} onChange={set(key)} style={ui.input} aria-label={label} {...extra} /></Field>
  );
  return (
    <Modal title="Add supplier" onClose={onClose} width={680} dirty={JSON.stringify(form) !== JSON.stringify(EMPTY)}
      footer={<>
        <div style={{ flex: 1 }}>{error && <ErrorLine error={error} />}</div>
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn kind="primary" onClick={save} disabled={busy || !form.name.trim()}>{busy ? 'Saving…' : 'Save'}</Btn>
      </>}>
      {box('name', 'Name', { autoFocus: true })}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', columnGap: 16 }}>
        {box('contact_name', 'Contact')}
        {box('phone', 'Phone', { inputMode: 'tel' })}
        {box('email', 'Order email', { inputMode: 'email', placeholder: ph.supplierEmail })}
        {box('account_number', 'Account number/name')}
        {box('payment_terms_days', 'Payment terms (days)', { inputMode: 'numeric' })}
        {box('min_order_value', 'Minimum order', { inputMode: 'decimal' })}
      </div>
      <Field label="Delivery days"><DayPicker value={form.delivery_days} onChange={set('delivery_days')} /></Field>
      <Field label="Order by, the day before" hint="The same time for every delivery day. You can set a day of its own for each on the Delivery days tab.">
        <input type="time" value={form.cutoff_time} onChange={set('cutoff_time')} style={{ ...ui.input, width: 160 }} aria-label="Order by time" />
      </Field>
      <Field label="Comments"><textarea value={form.notes} onChange={set('notes')} style={{ ...ui.input, minHeight: 72, resize: 'vertical' }} aria-label="Comments" /></Field>
      <label style={{ ...ui.row, fontSize: 17, cursor: 'pointer' }}>
        <input type="checkbox" checked={form.accepts_price_changes} onChange={(e) => set('accepts_price_changes')(e.target.checked)} />
        <span>Accept price changes from this supplier</span>
      </label>
      <div style={{ ...ui.sub, fontSize: 15, marginTop: 4 }}>Unchecked means agreed prices: each item carries an Agreed until date and an Allowed difference %. An invoice above it raises a credit request.</div>
    </Modal>
  );
}
