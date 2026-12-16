import { useState } from 'react';
import { PRODUCTION_CENTRES } from '../data/seed';
import { printService } from '../lib/printer';
import { useStore } from '../store';
import { computeOrderTaxUnified, taxCtxHasConfig } from '../lib/taxCompute';
import { money, getActiveCurrencyCode } from '../lib/currency';
import { localeString } from '../lib/venueDates';
import { Icon } from './ServOSIcons';
// v5.7.34 rate-null guards: per-unit entries book rate: null in the breakdown —
// breakdownLabel prints name + amount with no percent, breakdownIsExclusive
// treats them as added-on. Byte-identical strings for every rate-backed entry.
import { breakdownLabel, breakdownIsExclusive } from '../lib/receiptTax';
// 5.12.123 Combos: a Combo's picks show under its own line, with an amount only where a pick adds one.
import { displayOrder, lineShow } from '../lib/combo.js';
import { receiptOrderType } from '../lib/venueWords';

// ── Receipt display & print ───────────────────────────────────────────────────
export function ReceiptModal({ items, subtotal, service, total, taxBreakdown: billTaxBreakdown, checkDiscount, discounts = [], orderType, tableLabel, server, covers, customer, ref: checkRef, method, tip, onClose }) {
  // On screen the walk in header shows the raw key ('takeaway'); drive thru (16 Sep 2026)
  // is the one key with a hyphen, so only it is mapped. The check object handed to the
  // printer keeps the raw key, as every type does.
  const { location, showToast } = useStore();
  // 5.12.310: Pickup, To go or Dine in at a US venue; every other venue shows what it did.
  const orderTypeLabel = receiptOrderType(orderType, location?.currency || getActiveCurrencyCode());
  const now = new Date();
  // 5.12.57: the date and time in the venue's words (11/3/2026, 2:05:09 PM at a US venue; UK as before)
  const nowText = localeString(now, undefined, location?.currency);
  const nonVoided = displayOrder(items.filter(i => !i.voided));
  const [printing, setPrinting] = useState(false);

  // Calculate tax breakdown for receipt — v5.7.34: through the unified seam
  // (byte-identical on legacy-equivalent venues; profiles cascade otherwise).
  // v5.9.12: a caller holding the bill's own tax (POSSurface: getPOSTotals, with
  // discounts / service / delivery in the basis) passes it, so the printed bill
  // matches the total. Omitted = the old items-only computation.
  const taxCtx = useStore.getState().getTaxContext();
  const taxBreakdown = (() => {
    if (billTaxBreakdown !== undefined) return billTaxBreakdown;
    if (!taxCtxHasConfig(taxCtx)) return null;
    try { return computeOrderTaxUnified(nonVoided, taxCtx, orderType || 'dine-in'); }
    catch { return null; }
  })();

  const handlePrint = async () => {
    setPrinting(true);
    try {
      const result = await printService.printReceipt({
        location,
        // 29 Oct 2026 (v5.11.114): named discount lines reach the printer (lib/receiptDiscountLines).
        check: { ref: checkRef, server, tableLabel, orderType, covers, method, discounts: Array.isArray(discounts) ? discounts : [] },
        items: nonVoided,
        totals: { subtotal, service, tip: tip || 0, grand: total + (tip || 0), taxBreakdown },
      }, null, {
        // v5.5.835: user pressed Print in the receipt dialog. Receipts now fail closed
        // when no printer is mapped, but this button is exactly how someone prints or
        // saves a PDF from a back-office laptop with no thermal printer — so it keeps
        // the browser-print fallback.
        allowBrowserFallback: true,
      });
      // v5.5.835: printReceipt returns { ok:false, error } rather than throwing when the
      // job is rejected, so the catch below never saw it. This button used to report
      // nothing at all in that case — the same silent-failure class as the modifier-group
      // saves. The browser fallback above means ok:false here is a real submit failure.
      if (!result?.ok) {
        showToast?.(`Receipt print failed: ${result?.error || 'printer rejected the job'}`, 'error');
      }
    } catch (err) {
      // Fallback to browser print on failure
      const win = window.open('', '_blank', 'width=380,height=700');
    win.document.write(`
      <html><head><title>Receipt</title>
      <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family: 'Courier New', monospace; font-size:12px; width:320px; padding:16px; color:#000; background:#fff; }
        .center { text-align:center; }
        .bold { font-weight:bold; }
        .big { font-size:16px; }
        .line { border-top:1px dashed #000; margin:8px 0; }
        .row { display:flex; justify-content:space-between; margin:3px 0; }
        .muted { color:#666; font-size:11px; }
        .allergen { color:#cc0000; font-size:10px; padding-left:12px; }
        .total-row { font-size:14px; font-weight:bold; border-top:2px solid #000; padding-top:6px; margin-top:4px; }
        .void { text-decoration:line-through; color:#999; }
      </style>
      </head><body>
      <div class="center bold big">Serv OS</div>
      <div class="center muted" style="margin:4px 0 8px">
        ${tableLabel ? tableLabel : customer?.name ? customer.name : orderTypeLabel}<br>
        ${server ? `Server: ${server}` : ''}${covers>1 ? ` · ${covers} covers` : ''}<br>
        ${nowText}
      </div>
      <div class="line"></div>
      ${nonVoided.map(item => {
        const disc = item.discount;
        const price = disc
          ? (disc.type==='percent' ? item.price*(1-disc.value/100) : Math.max(0,item.price-disc.value/item.qty))
          : item.price;
        const show = lineShow(item, price*item.qty);
        const pad = show.pick ? 24 : 12;
        return `
          <div class="row"${show.pick ? ' style="padding-left:12px"' : ''}>
            <span>${item.qty > 1 ? item.qty+"× " : ""}${item.receiptName||item.name}</span>
            <span>${show.showAmount ? money((price*item.qty)) : ''}</span>
          </div>
          ${item.mods?.length ? `<div class="muted" style="padding-left:${pad}px">${item.mods.map(m=>m.label).join(', ')}</div>` : ''}
          ${item.notes ? `<div class="muted" style="padding-left:${pad}px">${item.notes}</div>` : ''}
          ${disc && show.showAmount ? `<div class="muted" style="padding-left:${pad}px">${disc.label} (−${money((item.price*item.qty - price*item.qty))})</div>` : ''}
          ${item.allergens?.length ? `<div class="allergen"${show.pick ? ' style="padding-left:12px"' : ''}>ALLERGENS: ${item.allergens.map(a=>a.toUpperCase()).join(', ')}</div>` : ''}
        `;
      }).join('')}
      <div class="line"></div>
      <div class="row muted"><span>Subtotal</span><span>${money(subtotal)}</span></div>
      ${checkDiscount > 0 ? `<div class="row" style="color:#1a7a3a"><span>Discount</span><span>−${money(checkDiscount)}</span></div>` : ''}
      ${service > 0 ? `<div class="row muted"><span>Service charge (12.5%)</span><span>${money(service)}</span></div>` : ''}
      <div class="row total-row"><span>TOTAL</span><span>${money(total)}</span></div>
      ${(taxBreakdown?.breakdown||[]).filter(b=>b.tax>0).map(b => {
        const label = breakdownIsExclusive(b) ? breakdownLabel(b, 1) : `of which ${breakdownLabel(b, 1)}`;
        return `<div class="row muted" style="font-size:10px"><span>${label}</span><span>${money(b.tax)}</span></div>`;
      }).join('')}
      <div class="line"></div>
      <div class="center muted" style="margin-top:8px">Thank you for dining with us</div>
      </body></html>
    `);
      win.document.close();
      win.focus();
      setTimeout(() => { win.print(); }, 300);
    }
    setPrinting(false);
  };

  return (
    <div className="modal-back" onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:'var(--bg2)',border:'1px solid var(--bdr2)',borderRadius:20,width:'100%',maxWidth:380,maxHeight:'88vh',overflow:'auto',boxShadow:'var(--sh3)'}}>

        {/* Header */}
        <div style={{padding:'16px 20px 12px',borderBottom:'1px solid var(--bdr)',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
          <div style={{fontSize:15,fontWeight:700,color:'var(--t1)'}}>Check</div>
          <div style={{display:'flex',gap:8}}>
            <button onClick={handlePrint} disabled={printing} style={{padding:'6px 14px',borderRadius:8,cursor:'pointer',fontFamily:'inherit',background:'var(--acc)',border:'none',color:'#0e0f14',fontSize:12,fontWeight:700,display:'inline-flex',alignItems:'center',gap:6}}>{printing ? '…' : <><Icon name="print" size={14} />Print</>}</button>
            <button onClick={onClose} style={{background:'none',border:'none',color:'var(--t3)',cursor:'pointer',fontSize:22}}>×</button>
          </div>
        </div>

        {/* Receipt preview */}
        <div style={{padding:'16px 20px',fontFamily:'DM Mono, monospace'}}>
          <div style={{textAlign:'center',marginBottom:12}}>
            <div style={{fontSize:14,fontWeight:700,color:'var(--t1)'}}>Serv OS</div>
            <div style={{fontSize:11,color:'var(--t3)',marginTop:3}}>
              {tableLabel || orderTypeLabel}{server?` · ${server}`:''}{covers>1?` · ${covers} covers`:''}
            </div>
            <div style={{fontSize:11,color:'var(--t3)'}}>{nowText}</div>
          </div>

          <div style={{borderTop:'1px dashed var(--bdr2)',margin:'10px 0'}}/>

          {nonVoided.map(item => {
            const disc = item.discount;
            const price = disc
              ? (disc.type==='percent' ? item.price*(1-disc.value/100) : Math.max(0,item.price-disc.value/item.qty))
              : item.price;
            // A pick inside a Combo sits under the Combo's line, set in, with an amount only when it adds one.
            const show = lineShow(item, price*item.qty);
            return (
              <div key={item.uid} data-combo-pick={show.pick ? '1' : undefined} style={{marginBottom:6,paddingLeft:show.pick?12:0}}>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:show.pick?'var(--t2)':'var(--t1)'}}>
                  <span>{item.qty>1?`${item.qty}× `:''}{item.receiptName||item.name}</span>
                  <span>{show.showAmount?money((price*item.qty)):''}</span>
                </div>
                {item.mods?.length>0&&<div style={{fontSize:10,color:'var(--t3)',paddingLeft:12}}>{item.mods.map(m=>m.label).join(', ')}</div>}
                {item.notes&&<div style={{fontSize:10,color:'#f97316',paddingLeft:12,display:'flex',alignItems:'center',gap:4}}><Icon name="note" size={11} />{item.notes}</div>}
                {disc&&show.showAmount&&<div style={{fontSize:10,color:'var(--grn)',paddingLeft:12,display:'flex',alignItems:'center',gap:4}}><Icon name="tag" size={11} />{disc.label} −{money((item.price*item.qty-price*item.qty))}</div>}
                {item.allergens?.length>0&&<div style={{fontSize:10,color:'var(--red)',paddingLeft:12,fontWeight:600,display:'flex',alignItems:'center',gap:4}}><Icon name="warn" size={11} />{item.allergens.map(a=>a.toUpperCase()).join(' · ')}</div>}
              </div>
            );
          })}

          <div style={{borderTop:'1px dashed var(--bdr2)',margin:'10px 0'}}/>

          <div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'var(--t3)',marginBottom:3}}><span>Subtotal</span><span>{money(subtotal)}</span></div>
          {checkDiscount>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'var(--grn)',marginBottom:3}}><span>Discount</span><span>−{money(checkDiscount)}</span></div>}
          {service>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'var(--t3)',marginBottom:3}}><span>Service (12.5%)</span><span>{money(service)}</span></div>}

          {/* Tax breakdown (rate-null guarded: per-unit lines print name + amount) */}
          {taxBreakdown?.breakdown?.filter(b=>b.tax>0).map((b, i) => {
            const label = breakdownIsExclusive(b) ? breakdownLabel(b, 1) : `of which ${breakdownLabel(b, 1)}`;
            return <div key={b.rate?.id ?? `pu-${i}`} style={{display:'flex',justifyContent:'space-between',fontSize:10,color:'var(--t4)',marginBottom:2}}><span>{label}</span><span>{money(b.tax)}</span></div>;
          })}

          <div style={{display:'flex',justifyContent:'space-between',fontSize:16,fontWeight:700,borderTop:'1px solid var(--bdr3)',paddingTop:8,marginTop:6}}>
            <span style={{color:'var(--t1)'}}>Total</span>
            <span style={{color:'var(--acc)'}}>{money(total)}</span>
          </div>

          <div style={{borderTop:'1px dashed var(--bdr2)',margin:'12px 0 4px'}}/>
          <div style={{textAlign:'center',fontSize:10,color:'var(--t4)'}}>Thank you for dining with us</div>
        </div>
      </div>
    </div>
  );
}

// ── Reprint tickets modal ─────────────────────────────────────────────────────
export function ReprintModal({ items, tableLabel, onClose, onReprint }) {
  const [selected, setSelected] = useState(new Set(items.filter(i=>!i.voided).map(i=>i.uid)));

  // Group by production centre
  const centres = {};
  items.filter(i=>!i.voided).forEach(item => {
    const cid = item.centreId || 'pc1';
    if (!centres[cid]) centres[cid] = [];
    centres[cid].push(item);
  });

  const centreNames = { pc1:'Hot kitchen', pc2:'Cold section', pc3:'Pizza oven', pc4:'Bar', pc5:'Expo / pass' };

  const toggle = (uid) => setSelected(s => {
    const n = new Set(s);
    n.has(uid) ? n.delete(uid) : n.add(uid);
    return n;
  });

  return (
    <div className="modal-back" onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:'var(--bg2)',border:'1px solid var(--bdr2)',borderRadius:20,width:'100%',maxWidth:380,boxShadow:'var(--sh3)',overflow:'hidden'}}>
        <div style={{padding:'16px 20px 12px',borderBottom:'1px solid var(--bdr)',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
          <div>
            <div style={{fontSize:15,fontWeight:700,color:'var(--t1)'}}>Reprint production tickets</div>
            <div style={{fontSize:11,color:'var(--t3)',marginTop:2}}>{tableLabel} · Select items to reprint</div>
          </div>
          <button onClick={onClose} style={{background:'none',border:'none',color:'var(--t3)',cursor:'pointer',fontSize:22}}>×</button>
        </div>

        <div style={{padding:'12px 16px',maxHeight:340,overflowY:'auto'}}>
          {Object.entries(centres).map(([cid, citems]) => (
            <div key={cid} style={{marginBottom:14}}>
              <div style={{fontSize:10,fontWeight:700,color:'var(--t3)',textTransform:'uppercase',letterSpacing:'.07em',marginBottom:8,display:'flex',alignItems:'center',gap:6}}>
                <span style={{width:6,height:6,borderRadius:'50%',background:'var(--acc)',display:'inline-block'}}/>
                {centreNames[cid] || cid}
              </div>
              {citems.map(item => {
                const on = selected.has(item.uid);
                return (
                  <div key={item.uid} onClick={()=>toggle(item.uid)} style={{display:'flex',alignItems:'center',gap:10,padding:'8px 10px',borderRadius:8,cursor:'pointer',background:on?'var(--bg3)':'transparent',border:`1px solid ${on?'var(--bdr2)':'transparent'}`,marginBottom:4}}>
                    <div style={{width:16,height:16,borderRadius:3,border:`2px solid ${on?'var(--acc)':'var(--bdr2)'}`,background:on?'var(--acc)':'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                      {on&&<div style={{width:7,height:7,background:'#0e0f14',borderRadius:1}}/>}
                    </div>
                    <div style={{flex:1}}>
                      <div style={{fontSize:12,fontWeight:600,color:on?'var(--t1)':'var(--t3)'}}>{item.qty>1?`${item.qty}× `:''}{item.receiptName||item.name}</div>
                      {item.mods?.length>0&&<div style={{fontSize:10,color:'var(--t4)'}}>{item.mods.map(m=>m.label).join(', ')}</div>}
                      {item.notes&&<div style={{fontSize:10,color:'#f97316'}}>{item.notes}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <div style={{padding:'10px 16px 16px',borderTop:'1px solid var(--bdr)',display:'flex',gap:8}}>
          <button className="btn btn-ghost" style={{flex:1}} onClick={onClose}>Cancel</button>
          <button
            className="btn btn-acc" style={{flex:2,height:44}}
            disabled={selected.size===0}
            onClick={()=>{ onReprint([...selected]); onClose(); }}
          >
            <span style={{display:'inline-flex',alignItems:'center',gap:6}}><Icon name="print" size={16} />Reprint {selected.size} item{selected.size!==1?'s':''}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
