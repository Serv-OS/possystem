/**
 * SupplierDetailsTab: the company fields of one supplier (mockup scrSupplier Details, Drop 1
 * contract 3.4 and 4.3): today's form fields plus Accept price changes, Minimum order, Maximum
 * order, Delivery fee and How orders reach them. One stock_save_supplier call with the company
 * row_version. Delivery days and the cut off are on the Order rules tab, and the account number is
 * each site's own (Sites tab).
 *
 * Someone saved first: SavedFirstModal shows each field the other person changed that this screen
 * says otherwise; "Save mine on top" saves this screen on their version (the table says what goes
 * back to "Yours", and both changes are in the log). When nothing of theirs clashes, the screen
 * simply saves again on their version.
 * Not an editor: the fields are greyed under the lock line, never hidden.
 *
 * 5.12.318 (one set of screens): with one site this form is the whole supplier. The site's own account number,
 * order email, CC emails, minimum, delivery fee and approval limit are on it (there is one value for each, the
 * one orders use), and a save writes the company's row and the site's row together (oneSiteRow, oneSitePayload
 * in lib/stock/supplierListRules.js). The approval limit has its own save in the database, so it goes second.
 */

import { useMemo, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { stockApi } from '../../../../lib/stock/stockApi';
import { getActiveCurrencyCode } from '../../../../lib/currency';
import {
  DETAILS_FIELDS, ORDER_METHODS, detailsDraft, detailsPayload, onTopPlan, savedWords, oneSiteRow, oneSiteDraft, oneSitePayload, oneSitePatch,
} from '../../../../lib/stock/supplierListRules';
import { ONE_SITE_WORDS } from '../../../../lib/stock/purchasingWords';
import { Btn, Field, uiSv as ui, ErrorLine, useConfirm } from '../stockUi';
import LockLine from '../LockLine';
import SavedFirstModal from '../SavedFirstModal';

const labelOf = (key) => DETAILS_FIELDS.find((f) => f.key === key)?.label || key;

// read: the supplier again without showing it (SupplierPage's own read), for Someone saved first
export default function SupplierDetailsTab({ detail, editable, reload, onArchived = null, read = null }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const one = !sc.multi;
  const siteId = one ? sc.oneSite?.id || null : null;
  const rowOf = (d) => (one ? oneSiteRow(d, siteId) : d?.supplier || {});
  const draftOf = (r) => (r?.link ? oneSiteDraft(r) : detailsDraft(r)); // one site it can be ordered at: its own fields too
  const s = rowOf(detail);
  // SupplierPage remounts this tab on a new row_version, so the form always starts from the row read
  const [loaded] = useState(s);
  const [form, setForm] = useState(() => draftOf(s));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [clash, setClash] = useState(null); // { byName, at, rows, patch, version }
  const [confirm, confirmDialog] = useConfirm();
  const version = detail?.row_version ?? s.row_version ?? null;
  // 5.12.57: no site currency known is the active venue's currency, never GBP.
  const currency = (sc.sites || []).find((x) => (detail?.sites || []).some((d) => d.location_id === x.id))?.currency || (sc.sites || [])[0]?.currency || getActiveCurrencyCode();
  // The site the save is named at: its own site for a local supplier, else a site in reach that has
  // its row. None known: the database picks a site of this login that has one.
  const placeOf = s.local_location_id || (detail?.sites || []).find((d) => d && d.site_supplier_id)?.location_id || null;
  const where = placeOf ? { location_id: placeOf } : {};

  const dirty = useMemo(() => JSON.stringify(draftOf(loaded)) !== JSON.stringify(form), [loaded, form]);
  const set = (k) => (e) => { const v = e?.target ? e.target.value : e; setForm((f) => ({ ...f, [k]: v })); };

  // site: the one site's own values that changed, in the same save (never sent with 2 or more sites)
  const send = async (supplier, v, site = null) => {
    setBusy(true); setError(null);
    const body = { id: s.id, ...where, ...supplier, ...(site && Object.keys(site).length ? { site } : {}) };
    // 5.12.174: before 20261228a is run the row has no delivery_time and the save would refuse the
    // field, so it is only sent once the database has it.
    if (!('delivery_time' in s)) delete body.delivery_time;
    const r = await stockApi.saveSupplier({ supplier: body, sites: null, version: v, section: 'purchasing' });
    setBusy(false);
    return r;
  };

  const save = async () => {
    const checked = loaded.link ? oneSitePayload(form, loaded) : detailsPayload(form);
    if (!checked.ok) { setError(new Error(checked.error)); return; }
    const r = await send(checked.supplier, version, checked.site);
    if (r.conflict) {
      const fresh = read ? await read() : await stockApi.supplierDetail(s.id);
      const theirs = fresh.data?.supplier ? rowOf(fresh.data) : null;
      if (!theirs) { setError(r.error); return; }
      const plan = onTopPlan(loaded, checked.supplier, theirs, currency);
      const freshVersion = fresh.data?.row_version ?? theirs.row_version ?? null;
      // this screen's values against the site's row as it is now, and the account number and CC typed here
      const { account_number: account, cc_emails: cc } = checked.site || {};
      const site = theirs.link ? { ...oneSitePatch(plan.patch, theirs.link), ...(account !== undefined ? { account_number: account } : {}), ...(cc !== undefined ? { cc_emails: cc } : {}) } : null;
      if (!plan.rows.length) {
        // nothing of theirs clashes with this screen: save it again on their version, no question
        const again = await send(plan.patch, freshVersion, site);
        if (again.error) { setError(again.error); return; }
        await done(again, checked.approval, theirs.link);
        return;
      }
      setClash({ byName: r.conflict.by_name || 'Someone', at: r.conflict.at || null, rows: plan.rows, patch: plan.patch, version: freshVersion, site, approval: checked.approval, link: theirs.link || null });
      return;
    }
    if (r.error) { setError(r.error); return; }
    await done(r, checked.approval, loaded.link);
  };
  // After the supplier saved: the one site's approval limit when it was changed (its own call), the words, and
  // the supplier read again. quiet: the Someone saved first window says its own words.
  const done = async (r, approval, link, { quiet = false } = {}) => {
    let failed = null;
    if (approval !== undefined && link) {
      setBusy(true);
      failed = (await stockApi.saveSupplierSite(s.id, siteId, { approval_limit: approval }, link.link_row_version ?? null)).error;
      setBusy(false);
    }
    if (failed) showToast?.(`Saved, but not the approval limit: ${failed.message}`, 'error');
    else if (!quiet) showToast?.(one ? 'Saved.' : savedWords(r.queued), 'success');
    await reload();
  };

  // v5.11.96 (multi site stock Drop 3): "No delivery fee over the minimum" saves on its own, at once
  // (fee_waived_over_min), with the version this tab read.
  const saveWaiver = async (on) => {
    const r = await send({ fee_waived_over_min: on === true }, version);
    if (r.error) { setError(r.error); return; }
    showToast?.(on ? 'No delivery fee over the minimum.' : 'The delivery fee is charged on every order.', 'success');
    await reload();
  };

  // 5.12.332 (Peter, 20 Dec 2026): "Email order reminders" saves on its own, at once. Off unless ticked: the
  // "Order by" reminder still shows on the bell, but is only emailed for a ticked supplier (20270206a).
  const saveReminders = async (on) => {
    setBusy(true); setError(null);
    const r = await stockApi.setOrderReminders(s.id, on);
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    showToast?.(on ? 'Order reminders will be emailed for this supplier.' : 'No more order reminder emails for this supplier.', 'success');
    await reload();
  };

  // SavedFirstModal says "Saved on top of <First>'s version..." itself, and only when this answers
  // with no error: a refused save never gets a toast.
  const saveOnTop = async () => {
    if (!clash) return false;
    const { approval, link } = clash;
    const r = await send(clash.patch, clash.version, clash.site);
    setClash(null);
    // refused: the form keeps what was typed and says why (no reload, which would wipe it)
    if (r.error) { setError(r.error); return { error: r.error }; }
    await done(r, approval, link, { quiet: true });
    return true;
  };

  const keepTheirs = async () => { setClash(null); await reload(); };

  const archive = async () => {
    const yes = await confirm({
      title: `Archive ${s.name}?`,
      words: one ? 'You cannot order from it after this. Its orders, invoices and price history are kept, and you can bring it back any time.' : 'No site can order from it after this. Its orders, invoices and price history are kept.',
      yes: 'Archive', no: 'Go back', danger: true,
    });
    if (!yes) return;
    setBusy(true);
    const r = await stockApi.archiveSupplier(s.id, version, true);
    setBusy(false);
    if (r.error) { showToast?.(r.error.message, 'error'); await reload(); return; }
    showToast?.(`${s.name} archived.`, 'info');
    if (onArchived) onArchived(); else await reload();
  };

  const restore = async () => {
    setBusy(true);
    const r = await stockApi.archiveSupplier(s.id, version, false);
    setBusy(false);
    if (r.error) { showToast?.(r.error.message, 'error'); return; }
    showToast?.(`${s.name} is back.`, 'success');
    await reload();
  };

  const locked = !editable;
  const box = { ...ui.input, ...(locked ? { opacity: 0.55 } : null) };
  const text = (key, extra = {}) => (
    <Field label={labelOf(key)}>
      <input value={form[key]} onChange={set(key)} disabled={locked || busy} style={box} {...extra} />
    </Field>
  );

  // the site's own three, with one site (2 or more sites: each site's row on the Sites tab)
  const own = (key, label, extra = {}) => ('link' in s && s.link && (
    <Field label={label} hint={extra.hint}>
      <input value={form[key] ?? ''} onChange={set(key)} disabled={locked || busy} style={box} inputMode={extra.inputMode} placeholder={extra.placeholder} aria-label={label} />
    </Field>
  ));

  return (
    <div>
      {confirmDialog}
      {locked && <div style={{ marginBottom: 12 }}><LockLine entity="supplier" id={s.id} recordName={s.name} kind="company" /></div>}
      <div style={{ ...ui.card }}>
        {text('name')}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', columnGap: 16 }}>
          {text('email', { placeholder: 'orders@example.com', inputMode: 'email' })}
          {own('cc_emails', 'CC emails', { placeholder: 'chef@example.com, office@example.com', inputMode: 'email' })}
          {own('account_number', 'Account number/name')}
          {text('phone', { inputMode: 'tel' })}
          {text('contact_name')}
          {text('payment_terms_days', { inputMode: 'numeric' })}
          {text('min_order_value', { inputMode: 'decimal' })}
          {text('max_order_value', { inputMode: 'decimal' })}
          {text('delivery_fee', { inputMode: 'decimal' })}
          {'delivery_time' in s && text('delivery_time', { placeholder: 'e.g. 7:00 to 10:00', maxLength: 40 })}
        </div>
        <label style={{ ...ui.row, fontSize:16, marginBottom: 12, cursor: locked ? 'default' : 'pointer', opacity: locked ? 0.55 : 1 }}>
          <input type="checkbox" checked={s.fee_waived_over_min === true} disabled={locked || busy} onChange={(e) => saveWaiver(e.target.checked)} />
          <span>No delivery fee over the minimum</span>
        </label>
        {'order_reminder_email' in s && (
          <label style={{ ...ui.row, fontSize:16, marginBottom: 12, cursor: locked ? 'default' : 'pointer', opacity: locked ? 0.55 : 1 }}>
            <input type="checkbox" checked={s.order_reminder_email === true} disabled={locked || busy} onChange={(e) => saveReminders(e.target.checked)} />
            <span>Email order reminders <span style={{ color: 'var(--t3)' }}>(an email an hour before the order by time when nothing is ordered)</span></span>
          </label>
        )}
        {own('approval_limit', 'Approval limit', { inputMode: 'decimal', hint: ONE_SITE_WORDS.approvalHint })}
        <Field label={labelOf('order_method')}>
          <div style={{ display: 'grid', gap: 6 }}>
            {ORDER_METHODS.map((m) => (
              <label key={m.value} style={{ ...ui.row, fontSize:16, cursor: locked ? 'default' : 'pointer', opacity: locked ? 0.55 : 1 }}>
                <input type="radio" name={`order-method-${s.id}`} checked={form.order_method === m.value} disabled={locked || busy}
                  onChange={() => setForm((f) => ({ ...f, order_method: m.value }))} />
                <span>{m.label}</span>
              </label>
            ))}
          </div>
        </Field>
        <Field label={labelOf('notes')}>
          <textarea value={form.notes} onChange={set('notes')} disabled={locked || busy} style={{ ...box, minHeight: 56, resize: 'vertical' }} />
        </Field>
        <label style={{ ...ui.row, fontSize:16, cursor: locked ? 'default' : 'pointer', opacity: locked ? 0.55 : 1 }}>
          <input type="checkbox" checked={form.accepts_price_changes} disabled={locked || busy}
            onChange={(e) => setForm((f) => ({ ...f, accepts_price_changes: e.target.checked }))} />
          <span>Accept price changes from this supplier</span>
        </label>
        <div style={{ ...ui.sub, marginTop: 6 }}>Unchecked means agreed prices: each item carries an Agreed until date and an Allowed difference %. An invoice above it raises a credit request.</div>

        {error && <div style={{ marginTop: 12 }}><ErrorLine error={error} /></div>}
        {!locked && (
          <div style={{ ...ui.row, marginTop: 18, flexWrap: 'wrap' }}>
            <Btn kind="primary" onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</Btn>
            {dirty && <Btn onClick={() => { setForm(draftOf(loaded)); setError(null); }} disabled={busy}>Cancel</Btn>}
            <span style={{ flex: 1 }} />
            {s.archived_at
              ? <Btn onClick={restore} disabled={busy}>Bring it back</Btn>
              : <Btn kind="danger" onClick={archive} disabled={busy}>Archive</Btn>}
          </div>
        )}
      </div>

      {clash && (
        <SavedFirstModal byName={clash.byName} at={clash.at} rows={clash.rows} busy={busy}
          onKeepTheirs={keepTheirs} onSaveMine={saveOnTop} onClose={() => setClash(null)} />
      )}
    </div>
  );
}
