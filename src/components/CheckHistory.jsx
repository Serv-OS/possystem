import { useState, useMemo, useEffect } from 'react';
import { useStore } from '../store';
import { printService } from '../lib/printer';
import { receiptRewardsOf } from '../lib/printDoc';
import { receiptDiscountLines } from '../lib/receiptDiscountLines';
import { money } from '../lib/currency';
import { computeOrderTaxUnified, taxCtxHasConfig } from '../lib/taxCompute';
import { recordCheckBasis } from '../lib/taxBasis';
import { bookedTaxRecord } from '../lib/taxShare';
import { shortOrderRef } from '../lib/db';
import { refundBreakdown, legRefundedMinor, toMinor, defaultLegPicks } from '../lib/payments/refundMath';
import { giftPartRefundPlan } from '../lib/giftCommit';
import { useRefundCardLegs } from '../lib/payments/useRefundCardLegs';
import { PROCESSOR_NAME, processorLabel, refundProcessorName } from '../lib/payments/refundProcessorLabel';
import GiftActivateModal from './GiftActivateModal';
import { giftLinesOf } from '../lib/giftCardLine';
import { giftFunctionsUrl, giftCardsOnCheck, giftLineSlots, giftActivationWords } from '../lib/giftAtTill';
import { ensureAuthToken, getActiveLocationSync } from '../lib/supabase';
// 5.12.57: the refund amount boxes show the venue's own symbol, never a typed pound.
import { moneyMinor, currencySymbol } from '../lib/currency';
import { Icon, hasIcon } from './ServOSIcons';
// 5.12.123 Combos: a Combo shows with its picks under it, and is refunded whole (lib/combo.js).
import { displayOrder, lineShow, isComboLine, isComboParent, comboUids, COMBO_WORDS } from '../lib/combo.js';
import { activeOrderType, activeText, activeWord } from '../lib/venueWords.js';   // 5.12.313: UK and US words
import { localeDateString, localeTimeString } from '../lib/venueDates.js';   // 5.12.313: the venue's way

const REFUND_REASONS = [
  'Wrong item served','Quality issue','Customer complaint',
  'Overcharge / pricing error','Allergy / dietary concern',
  'Item not received','Manager discretion','Other',
];
const managersFrom = (staffMembers) =>
  (staffMembers || [])
    .filter(s => s.role === 'Manager' && s.active !== false)
    .map(s => ({ pin: s.pin, name: s.name, id: s.id }));
const METHOD_ICON = {card:'card',cash:'money',split:'scale','bar-tab':'cocktail'};

// v5.6.78 — the refund screens used to name one processor on EVERY check, whichever
// actually took the money, at the exact moment staff are deciding whether to trust
// the screen with a customer's refund. Name the real one; say "the card
// terminal" when the check predates processor stamping.
// 30 Sep 2026 (Barnsley R3127): named from the card leg the refund will reverse, never from
// a column default (lib/payments/refundProcessorLabel.js).
const STATUS_META = {
  paid:           {color:'var(--grn)',bg:'var(--grn-d)',border:'var(--grn-b)',label:'Paid'},
  partial_refund: {color:'var(--acc)',bg:'var(--acc-d)',border:'var(--acc-b)',label:'Part refund'},
  refunded:       {color:'var(--red)',bg:'var(--red-d)',border:'var(--red-b)',label:'Refunded'},
};

function fmtTime(d){
  const date=new Date(d),now=new Date(),diff=now-date;
  if(diff<60000)    return 'Just now';
  if(diff<3600000)  return `${Math.floor(diff/60000)}m ago`;
  if(diff<86400000) return localeTimeString(date,{hour:'2-digit',minute:'2-digit'});
  return localeDateString(date,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
}

// ── Refund Modal ──────────────────────────────────────────────────────────────
function RefundModal({check, onConfirm, onCancel}){
  const { staffMembers, staff: currentUser } = useStore();
  const mgrs = managersFrom(staffMembers);
  const managerLoggedIn = currentUser?.role === 'Manager';

  const [step,setStep]=useState('select');  // select|pin|reason|tender|cash_confirm
  const [isFullRefund,setFull]=useState(false);
  const [selections,setSelections]=useState(()=>
    Object.fromEntries(check.items.map(i=>[i.uid,{selected:false,qty:i.qty}]))
  );
  const [pin,setPin]=useState('');
  const [pinErr,setPinErr]=useState('');
  const [manager,setManager]=useState(managerLoggedIn ? currentUser : null);
  const [reason,setReason]=useState('');
  const [freeText,setFreeText]=useState('');
  const [tenderMethod,setTenderMethod]=useState(null);   // 'card'|'cash'
  const [cashHandedOver,setCashHandedOver]=useState(false);
  // v5.6.79 — null means "use the pro-rata default"; a number is a deliberate
  // operator override (0 included).
  const [tipOverride,setTipOverride]=useState(null);
  const [svcOverride,setSvcOverride]=useState(null);
  const [legPicks,setLegPicks]=useState(null);           // { legId: £ } once the operator edits
  const [busy,setBusy]=useState(false);

  const refundedQtys=useMemo(()=>{
    const map={};
    // v5.6.79 — `r.items` is NOT guaranteed. A reconciliation refund written by a webhook
    // has no items key at all, and a tip-only refund has none either, so
    // the old unguarded `r.items.forEach` threw and took the whole panel down.
    (check.refunds||[]).forEach(r=>(Array.isArray(r.items)?r.items:[]).forEach(ri=>{
      map[ri.uid]=(map[ri.uid]||0)+ri.refundQty;
    }));
    return map;
  },[check.refunds]);

  // 5.12.123: a Combo is refunded whole. Ticking any line of one ticks its own line and every pick
  // (each for all that is left of it), and unticking unticks them all. The store refuses a refund
  // that cuts a Combo (refundCheck: keepsCombosWhole), so the screen never offers one.
  const toggleItem=uid=>{
    const group=comboUids(check.items,uid);
    if(group.length>1){
      setSelections(s=>{
        const on=!s[uid]?.selected;
        const next={...s};
        group.forEach(u=>{
          const line=check.items.find(i=>i.uid===u);
          const left=(line?.qty||1)-(refundedQtys[u]||0);
          next[u]={...next[u],selected:on&&left>0,qty:Math.max(1,left)};
        });
        return next;
      });
    }else{
      setSelections(s=>({...s,[uid]:{...s[uid],selected:!s[uid].selected}}));
    }
    if(isFullRefund)setFull(false);
  };
  const setQty=(uid,qty)=>setSelections(s=>({...s,[uid]:{...s[uid],qty}}));

  const toggleFull=()=>{
    const next=!isFullRefund;
    setFull(next);
    if(next){
      setSelections(Object.fromEntries(check.items.map(i=>{
        const remaining=i.qty-(refundedQtys[i.uid]||0);
        return [i.uid,{selected:remaining>0,qty:Math.max(1,remaining)}];
      })));
    }
  };

  const selectedItems=check.items
    .filter(i=>selections[i.uid]?.selected)
    .map(i=>({...i,refundQty:selections[i.uid]?.qty||1}));

  // v5.6.79 (#108) — the maths lives in refundMath so all three refund screens
  // (POS, Back Office, MPOS) and the store agree on one answer.
  const bd=useMemo(
    ()=>refundBreakdown(check,{items:selectedItems,isFullRefund,tipOverride,serviceOverride:svcOverride}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [check,JSON.stringify(selections),isFullRefund,tipOverride,svcOverride],
  );
  const refundTotal=bd.amount;
  const hasTipOrService=(check.tip||0)>0||(check.service||0)>0;

  // Card legs, for the per-leg picker on a split check.
  // 28 Sep 2026: the same legs the store will refund (this till's copy, else the sale's row),
  // so this screen never says "no card linked" while the store then refunds the card.
  const {legs,checking:legsChecking,failed:legsFailed,retry:retryLegs}=useRefundCardLegs(check);
  const legDone=useMemo(()=>legRefundedMinor(check),[check]);
  const legRoom=(l)=>l.amountMinor==null?null:Math.max(0,l.amountMinor-(legDone[l.id]||0));
  const isSplitCard=legs.length>1;
  // Legs read from the row AFTER staff chose Card: a split still goes through the picker.
  // Only when the split flag changes, never on a step change, or Continue on the picker
  // (legs -> card_terminal) would be sent straight back to the picker.
  useEffect(()=>{ if(isSplitCard)setStep(s=>s==='card_terminal'?'legs':s); },[isSplitCard]);
  // Default allocation: fill the legs from the front, exactly as the store would
  // if the operator never opens the picker.
  // v5.11.81 (round 1 fix): a part refund's gift card share goes back to the gift card
  // (giftPartRefundPlan, as the store does), so the cards are offered only the rest.
  const giftShareMinor=useMemo(
    ()=>isFullRefund?0:giftPartRefundPlan(check,toMinor(refundTotal)).totalMinor,
    [check,refundTotal,isFullRefund],
  );
  const cardShareMinor=Math.max(0,toMinor(refundTotal)-giftShareMinor);
  const defaultPicks=useMemo(
    ()=>defaultLegPicks(legs,legDone,cardShareMinor),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [legs,cardShareMinor,JSON.stringify(legDone)],
  );
  const picks=legPicks||defaultPicks;
  const pickedMinor=legs.reduce((s,l)=>s+(Number(picks[l.id])||0),0);

  const handleDigit=d=>{
    if(pin.length>=4)return;
    const next=pin+d;
    setPin(next);
    if(next.length===4){
      const m=mgrs.find(x=>x.pin===next);
      if(m){setManager(m);setPinErr('');setTimeout(()=>setStep('reason'),200);}
      else{setPinErr('Incorrect manager PIN');setTimeout(()=>setPin(''),600);}
    }
  };

  const handleTender=(method)=>{
    setTenderMethod(method);
    if(method==='cash')setStep('cash_confirm');
    // A split check goes through the per-leg picker first — which card gets what
    // is a decision, not a default.
    else setStep(isSplitCard?'legs':'card_terminal');
  };

  const handleComplete=async()=>{
    if(busy)return;
    setBusy(true);
    const finalReason=reason==='Other'?(freeText.trim()||'Other'):reason;
    await onConfirm({
      items:selectedItems, isFullRefund, manager,
      reason:finalReason, tenderMethod,
      // v5.6.79 — the operator's explicit tip/service decision travels with the
      // refund. The store re-derives and clamps it; these are the chosen figures,
      // not a trusted total.
      tipAmount:bd.tip, serviceAmount:bd.service,
      legRefunds:(tenderMethod==='card'&&isSplitCard)?picks:null,
    });
    setBusy(false);
  };

  return(
    <div className="modal-back" onClick={e=>e.target===e.currentTarget&&onCancel()}>
      <div style={{background:'var(--bg2)',border:'1px solid var(--bdr2)',borderRadius:20,width:'100%',maxWidth:460,maxHeight:'88vh',overflow:'auto',boxShadow:'var(--sh3)'}}>

        {/* Header */}
        <div style={{padding:'16px 20px 12px',borderBottom:'1px solid var(--bdr)',display:'flex',alignItems:'center',justifyContent:'space-between',flexShrink:0}}>
          <div>
            <div style={{fontSize:16,fontWeight:700,color:'var(--t1)'}}>
              {step==='select'?'Issue refund'
              :step==='pin'?activeText('Manager [[authorisation]]')
              :step==='reason'?'Refund reason'
              :step==='tender'?'Refund tender'
              :step==='cash_confirm'?'Hand back cash'
              :'Return to card'}
            </div>
            <div style={{fontSize:11,color:'var(--t3)',marginTop:2}}>{shortOrderRef(check.ref)} · {check.tableLabel||activeOrderType(check.orderType)} · {check.server}</div>
          </div>
          <button onClick={onCancel} style={{background:'none',border:'none',color:'var(--t3)',cursor:'pointer',fontSize:22}}>×</button>
        </div>

        {/* Progress steps */}
        <div style={{padding:'8px 20px',borderBottom:'1px solid var(--bdr)',display:'flex',gap:4,alignItems:'center'}}>
          {['select','pin','reason','tender'].map((s,i,arr)=>{
            const done=['select','pin','reason','tender','cash_confirm','card_terminal'].indexOf(step)>i;
            const active=step===s||(step==='cash_confirm'&&s==='tender')||(step==='card_terminal'&&s==='tender');
            return(<>
              <div key={s} style={{display:'flex',alignItems:'center',gap:4}}>
                <div style={{width:20,height:20,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:10,fontWeight:700,
                  background:done?'var(--grn)':active?'var(--acc-d)':'var(--bg4)',
                  border:`2px solid ${done?'var(--grn)':active?'var(--acc)':'var(--bdr2)'}`,
                  color:done?'#fff':active?'var(--acc)':'var(--t4)'}}>
                  {done?'✓':i+1}
                </div>
                <span style={{fontSize:10,fontWeight:600,color:done?'var(--grn)':active?'var(--acc)':'var(--t4)',textTransform:'capitalize'}}>{s}</span>
              </div>
              {i<arr.length-1&&<div style={{flex:1,height:1,background:'var(--bdr)'}}/>}
            </>);
          })}
        </div>

        <div style={{padding:'16px 20px'}}>

          {/* ── Step 1: Select items ── */}
          {step==='select'&&(
            <>
              {/* Full check toggle */}
              <div onClick={toggleFull} style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:'12px 14px',borderRadius:12,cursor:'pointer',marginBottom:14,border:`1.5px solid ${isFullRefund?'var(--acc)':'var(--bdr)'}`,background:isFullRefund?'var(--acc-d)':'var(--bg3)'}}>
                <div>
                  <div style={{fontSize:13,fontWeight:700,color:isFullRefund?'var(--acc)':'var(--t1)'}}>Entire check</div>
                  {/* v5.6.79 — was −money(check.subtotal), which excluded the tip
                      and the service charge. A full refund gives back everything
                      the customer actually paid. */}
                  <div style={{fontSize:11,color:'var(--t3)',marginTop:1}}>
                    Everything still owed back{hasTipOrService?', including tip and service':''}
                  </div>
                </div>
                <span style={{fontSize:14,fontWeight:800,color:isFullRefund?'var(--acc)':'var(--t2)',fontFamily:'DM Mono,monospace'}}>−{money(bd.maxRefund)}</span>
              </div>
              <div style={{fontSize:11,fontWeight:700,color:'var(--t2)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:8}}>Or select items</div>
              {displayOrder(check.items).map(item=>{
                const alreadyRefunded=refundedQtys[item.uid]||0;
                const remaining=item.qty-alreadyRefunded;
                const sel=selections[item.uid];
                const isOn=sel?.selected;
                // A pick sits under its Combo and shows an amount only where it adds one.
                const show=lineShow(item,item.price);
                if(remaining<=0)return(
                  <div key={item.uid} style={{display:'flex',alignItems:'center',gap:10,padding:'8px 10px',borderRadius:8,marginBottom:4,opacity:.4,marginLeft:show.pick?18:0}}>
                    <div style={{width:16,height:16,borderRadius:3,border:'2px solid var(--red-b)',background:'var(--red-d)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                      <div style={{width:8,height:2,background:'var(--red)',borderRadius:1}}/>
                    </div>
                    <span style={{flex:1,fontSize:12,color:'var(--t3)'}}>{item.name}</span>
                    <span style={{fontSize:10,color:'var(--red)'}}>refunded</span>
                  </div>
                );
                return(
                  <div key={item.uid} data-combo-pick={show.pick?'1':undefined} style={{marginBottom:4,marginLeft:show.pick?18:0}}>
                    <div onClick={()=>toggleItem(item.uid)} style={{display:'flex',alignItems:'center',gap:10,padding:show.pick?'5px 10px':'8px 10px',borderRadius:8,cursor:'pointer',background:isOn?'var(--bg3)':'transparent',border:`1px solid ${isOn?'var(--bdr2)':'transparent'}`}}>
                      <div style={{width:16,height:16,borderRadius:3,border:`2px solid ${isOn?'var(--acc)':'var(--bdr2)'}`,background:isOn?'var(--acc)':'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                        {isOn&&<div style={{width:8,height:8,background:'#0e0f14',borderRadius:1}}/>}
                      </div>
                      <div style={{flex:1}}>
                        <div style={{fontSize:12,fontWeight:600,color:isOn?'var(--t1)':'var(--t2)'}}>{item.qty>1?`${item.qty}× `:''}{item.name}</div>
                        {item.mods?.length>0&&<div style={{fontSize:10,color:'var(--t3)'}}>{item.mods.map(m=>m.label).join(', ')}</div>}
                        {isComboParent(item)&&<div data-testid="refund-combo-whole" style={{fontSize:10,color:'var(--t3)'}}>{COMBO_WORDS.refundWhole}</div>}
                      </div>
                      <div style={{textAlign:'right',flexShrink:0}}>
                        <div style={{fontSize:12,fontWeight:700,color:isOn?'var(--acc)':'var(--t3)',fontFamily:'DM Mono,monospace'}}>{show.showAmount?money(item.price):''}</div>
                        {alreadyRefunded>0&&<div style={{fontSize:10,color:'var(--red)'}}>{alreadyRefunded} refunded</div>}
                      </div>
                    </div>
                    {isOn&&remaining>1&&!isComboLine(item)&&(
                      <div style={{display:'flex',alignItems:'center',gap:8,paddingLeft:36,paddingBottom:4}}>
                        <span style={{fontSize:11,color:'var(--t3)'}}>Qty:</span>
                        <div style={{display:'flex',alignItems:'center',gap:4,background:'var(--bg3)',border:'1px solid var(--bdr)',borderRadius:6,overflow:'hidden'}}>
                          <button onClick={()=>setQty(item.uid,Math.max(1,(sel.qty||1)-1))} style={{width:24,height:22,background:'transparent',border:'none',color:'var(--t2)',fontSize:14,cursor:'pointer',fontFamily:'inherit'}}>−</button>
                          <div style={{width:24,textAlign:'center',fontSize:12,fontWeight:700,color:'var(--t1)'}}>{sel.qty||1}</div>
                          <button onClick={()=>setQty(item.uid,Math.min(remaining,(sel.qty||1)+1))} style={{width:24,height:22,background:'transparent',border:'none',color:'var(--t2)',fontSize:14,cursor:'pointer',fontFamily:'inherit'}}>+</button>
                        </div>
                        <span style={{fontSize:11,color:'var(--t4)'}}>of {remaining} remaining</span>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* ── Tip + service charge (v5.6.79, #108) ──────────────────────
                  These were NEVER refundable before: the refund came off the
                  items alone, so a customer kept paying a gratuity on a meal
                  they did not have. On a part refund the default is pro-rata to
                  the items going back, and the operator can change either figure
                  — service is not always the thing being complained about, and
                  goodwill sometimes means the whole tip. */}
              {hasTipOrService&&(bd.tipRemaining>0||bd.serviceRemaining>0)&&(
                <div style={{marginTop:14,padding:'10px 12px',borderRadius:10,background:'var(--bg3)',border:'1px solid var(--bdr)'}}>
                  <div style={{fontSize:11,fontWeight:700,color:'var(--t2)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:8}}>
                    Tip &amp; service to return
                  </div>
                  {bd.serviceRemaining>0&&(
                    <AmountRow
                      label="Service charge" suffix={isFullRefund?'all of it':`pro-rata ${money(bd.proRataService)}`}
                      value={bd.service} max={bd.serviceRemaining} disabled={isFullRefund}
                      onChange={setSvcOverride} isOverridden={svcOverride!=null}
                      onReset={()=>setSvcOverride(null)}
                    />
                  )}
                  {bd.tipRemaining>0&&(
                    <AmountRow
                      label="Tip" suffix={isFullRefund?'all of it':`pro-rata ${money(bd.proRataTip)}`}
                      value={bd.tip} max={bd.tipRemaining} disabled={isFullRefund}
                      onChange={setTipOverride} isOverridden={tipOverride!=null}
                      onReset={()=>setTipOverride(null)}
                    />
                  )}
                  {isFullRefund&&(
                    <div style={{fontSize:10,color:'var(--t4)',marginTop:6,lineHeight:1.5}}>
                      A full refund returns everything. Use “select items” to give back part of the tip or service.
                    </div>
                  )}
                </div>
              )}

              {refundTotal>0&&<div style={{borderTop:'1px solid var(--bdr)',paddingTop:12,marginTop:12}}>
                {(bd.service>0||bd.tip>0||bd.tax>0||bd.discountBack>0)&&(
                  <div style={{fontSize:11,color:'var(--t3)',marginBottom:6,display:'flex',justifyContent:'space-between'}}>
                    {/* v5.11.81: a line goes back at what was paid for it, its share of the bill's discounts taken off */}
                    <span>Items {money(bd.itemsAmount)}{bd.discountBack>0?` (after ${money(bd.discountBack)} of discounts)`:''}{bd.service>0?` · service ${money(bd.service)}`:''}{bd.tax>0?` · sales tax ${money(bd.tax)}`:''}{bd.tip>0?` · tip ${money(bd.tip)}`:''}</span>
                  </div>
                )}
                <div style={{display:'flex',justifyContent:'space-between',fontSize:16,fontWeight:800}}>
                  <span style={{color:'var(--t2)'}}>Refund total</span>
                  <span style={{color:'var(--red)',fontFamily:'DM Mono,monospace'}}>−{money(refundTotal)}</span>
                </div>
              </div>}
              <div style={{display:'flex',gap:8,marginTop:16}}>
                <button className="btn btn-ghost" style={{flex:1}} onClick={onCancel}>Cancel</button>
                <button className="btn btn-acc" style={{flex:2,height:44}} disabled={refundTotal<=0} onClick={()=>setStep(managerLoggedIn ? 'reason' : 'pin')}>{activeWord('Authorise')} →</button>
              </div>
            </>
          )}

          {/* ── Step 2: Manager PIN ── */}
          {step==='pin'&&(
            <>
              <div style={{padding:'10px 14px',borderRadius:10,background:'var(--bg3)',border:'1px solid var(--bdr)',marginBottom:16,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                <span style={{fontSize:12,color:'var(--t3)'}}>{selectedItems.length} item{selectedItems.length!==1?'s':''} · manager PIN required</span>
                <span style={{fontSize:14,fontWeight:800,color:'var(--red)',fontFamily:'DM Mono,monospace'}}>−{money(refundTotal)}</span>
              </div>
              <div style={{display:'flex',justifyContent:'center',gap:12,marginBottom:pinErr?8:20}}>
                {[0,1,2,3].map(i=><div key={i} style={{width:14,height:14,borderRadius:'50%',background:i<pin.length?'var(--acc)':'var(--bg4)',border:`2px solid ${i<pin.length?'var(--acc)':'var(--bdr2)'}`,transition:'all .15s'}}/>)}
              </div>
              {pinErr&&<div style={{textAlign:'center',fontSize:12,color:'var(--red)',marginBottom:16,fontWeight:600}}>{pinErr}</div>}
              <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:8,maxWidth:240,margin:'0 auto 16px'}}>
                {[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map((d,i)=>(
                  <button key={i} onClick={()=>d==='⌫'?setPin(p=>p.slice(0,-1)):d!==''?handleDigit(String(d)):null}
                    style={{height:52,borderRadius:12,cursor:d===''?'default':'pointer',background:d===''?'transparent':'var(--bg3)',border:d===''?'none':'1px solid var(--bdr2)',color:d==='⌫'?'var(--t3)':'var(--t1)',fontSize:d==='⌫'?18:20,fontWeight:700,fontFamily:'inherit',opacity:d===''?0:1}}>{d}
                  </button>
                ))}
              </div>
              <button className="btn btn-ghost btn-full" onClick={()=>setStep('select')}>← Back</button>
            </>
          )}

          {/* ── Step 3: Reason ── */}
          {step==='reason'&&(
            <>
              <div style={{display:'flex',alignItems:'center',gap:8,padding:'8px 12px',borderRadius:10,background:'var(--grn-d)',border:'1px solid var(--grn-b)',marginBottom:16}}>
                <span style={{color:'var(--grn)',fontWeight:700}}>✓ {activeWord('Authorised')} by {manager?.name}</span>
              </div>
              <div style={{fontSize:11,fontWeight:700,color:'var(--t2)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:8}}>Reason for refund</div>
              <div style={{display:'flex',flexDirection:'column',gap:5,marginBottom:14}}>
                {REFUND_REASONS.map(r=>(
                  <button key={r} onClick={()=>setReason(r)} style={{padding:'10px 14px',borderRadius:10,cursor:'pointer',textAlign:'left',fontFamily:'inherit',border:`1.5px solid ${reason===r?'var(--acc)':'var(--bdr)'}`,background:reason===r?'var(--acc-d)':'var(--bg3)',color:reason===r?'var(--acc)':'var(--t2)',fontSize:13}}>{r}</button>
                ))}
              </div>
              {reason==='Other'&&<input className="input" placeholder="Describe the reason…" value={freeText} onChange={e=>setFreeText(e.target.value)} style={{marginBottom:14}} autoFocus/>}
              <div style={{display:'flex',gap:8}}>
                <button className="btn btn-ghost" style={{flex:1}} onClick={()=>setStep(managerLoggedIn ? 'select' : 'pin')}>← Back</button>
                <button className="btn btn-acc" style={{flex:2,height:44}}
                  disabled={!reason||(reason==='Other'&&!freeText.trim())}
                  onClick={()=>setStep('tender')}>Choose tender →</button>
              </div>
            </>
          )}

          {/* ── Step 4: Tender ── */}
          {step==='tender'&&(
            <>
              <div style={{textAlign:'center',marginBottom:20}}>
                <div style={{fontSize:28,fontWeight:800,color:'var(--red)',fontFamily:'DM Mono,monospace',marginBottom:4}}>−{money(refundTotal)}</div>
                <div style={{fontSize:12,color:'var(--t3)'}}>How should this refund be tendered?</div>
              </div>
              {/* Original method note */}
              <div style={{padding:'8px 12px',borderRadius:8,background:'var(--bg3)',border:'1px solid var(--bdr)',marginBottom:14,fontSize:12,color:'var(--t3)',display:'flex',alignItems:'center',gap:8}}>
                <Icon name={METHOD_ICON[check.method]||'card'} size={14}/>
                <span>Originally paid by <strong style={{color:'var(--t2)'}}>{check.method}</strong> — refund to same method is recommended</span>
              </div>
              <div style={{display:'flex',flexDirection:'column',gap:8,marginBottom:16}}>
                <button onClick={()=>handleTender('card')} style={{padding:'16px 18px',borderRadius:12,cursor:'pointer',fontFamily:'inherit',textAlign:'left',display:'flex',alignItems:'center',gap:14,background:'var(--bg3)',border:'1.5px solid var(--bdr)'}}>
                  <span style={{fontSize:28,display:'flex',color:'var(--t1)'}}><Icon name="card" size={28}/></span>
                  <div>
                    <div style={{fontSize:14,fontWeight:700,color:'var(--t1)'}}>Return to card</div>
                    {/* v5.6.78: name the processor that actually took the money. */}
                    <div style={{fontSize:11,color:'var(--t3)',marginTop:2}}>{processorLabel(check,legs)} · 1–3 business days</div>
                  </div>
                </button>
                <button onClick={()=>handleTender('cash')} style={{padding:'16px 18px',borderRadius:12,cursor:'pointer',fontFamily:'inherit',textAlign:'left',display:'flex',alignItems:'center',gap:14,background:'var(--bg3)',border:'1.5px solid var(--bdr)'}}>
                  <span style={{fontSize:28,display:'flex',color:'var(--t1)'}}><Icon name="money" size={28}/></span>
                  <div>
                    <div style={{fontSize:14,fontWeight:700,color:'var(--t1)'}}>Cash payout</div>
                    <div style={{fontSize:11,color:'var(--t3)',marginTop:2}}>Hand back from cash drawer immediately</div>
                  </div>
                </button>
              </div>
              <button className="btn btn-ghost btn-full" onClick={()=>setStep('reason')}>← Back</button>
            </>
          )}

          {/* ── Step 4b: Cash confirm ── */}
          {step==='cash_confirm'&&(
            <>
              <div style={{textAlign:'center',padding:'20px 0 24px'}}>
                <div style={{fontSize:48,marginBottom:12,display:'flex',justifyContent:'center',color:'var(--t2)'}}><Icon name="money" size={48}/></div>
                <div style={{fontSize:28,fontWeight:800,color:'var(--red)',fontFamily:'DM Mono,monospace',marginBottom:6}}>{money(refundTotal)}</div>
                <div style={{fontSize:14,color:'var(--t2)',marginBottom:20}}>Hand this amount back to the guest from the cash drawer</div>
                <div style={{display:'flex',flexDirection:'column',gap:6,background:'var(--bg3)',border:'1px solid var(--bdr)',borderRadius:12,padding:'12px 16px',textAlign:'left',marginBottom:20}}>
                  <div style={{fontSize:12,color:'var(--t3)',fontWeight:600}}>Summary</div>
                  {selectedItems.map((i,idx)=>(
                    <div key={idx} style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t2)'}}>
                      <span>{i.refundQty}× {i.name}</span>
                      <span style={{fontFamily:'DM Mono,monospace'}}>{money((i.price*i.refundQty))}</span>
                    </div>
                  ))}
                  {bd.discountBack>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t2)'}}><span>Less discounts on these items</span><span style={{fontFamily:'DM Mono,monospace'}}>−{money(bd.discountBack)}</span></div>}
                  {bd.service>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t2)'}}><span>Service charge</span><span style={{fontFamily:'DM Mono,monospace'}}>{money(bd.service)}</span></div>}
                  {bd.tax>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t2)'}}><span>Sales tax</span><span style={{fontFamily:'DM Mono,monospace'}}>{money(bd.tax)}</span></div>}
                  {bd.tip>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t2)'}}><span>Tip</span><span style={{fontFamily:'DM Mono,monospace'}}>{money(bd.tip)}</span></div>}
                  <div style={{borderTop:'1px solid var(--bdr)',paddingTop:6,marginTop:4,display:'flex',justifyContent:'space-between',fontWeight:700,fontSize:13}}>
                    <span>Cash to return</span>
                    <span style={{color:'var(--red)',fontFamily:'DM Mono,monospace'}}>{money(refundTotal)}</span>
                  </div>
                </div>
                <div style={{display:'flex',gap:8}}>
                  <button className="btn btn-ghost" style={{flex:1}} disabled={busy} onClick={()=>setStep('tender')}>← Back</button>
                  <button className="btn btn-grn" style={{flex:2,height:44}} disabled={busy} onClick={handleComplete}>{busy?'Recording…':'Cash handed back ✓'}</button>
                </div>
              </div>
            </>
          )}

          {/* ── Step 4d: Which card? (v5.6.79, #107) ──────────────────────────
              A split check was paid by several cards, and until now the refund
              UI had no concept of that at all — it refunded "the check" and the
              store quietly filled the legs front-to-back. Now the operator sees
              each card and decides. Each row is clamped to what THAT card paid
              (less anything already refunded to it), so one customer can never be
              refunded with another's money. */}
          {step==='legs'&&(
            <>
              <div style={{textAlign:'center',marginBottom:16}}>
                <div style={{fontSize:26,fontWeight:800,color:'var(--red)',fontFamily:'DM Mono,monospace'}}>−{money(refundTotal)}</div>
                <div style={{fontSize:12,color:'var(--t3)',marginTop:4}}>This check was paid on {legs.length} cards. Choose how much goes back to each.</div>
              </div>
              {legs.map((l,i)=>{
                const room=legRoom(l);
                const val=(Number(picks[l.id])||0)/100;
                return(
                  <div key={l.id} style={{padding:'10px 12px',borderRadius:10,background:'var(--bg3)',border:'1px solid var(--bdr)',marginBottom:8}}>
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:6}}>
                      <div>
                        <div style={{fontSize:13,fontWeight:700,color:'var(--t1)'}}>
                          {l.brand||'Card'}{l.last4?` ····${l.last4}`:''}{i===0?' · POS':''}
                        </div>
                        <div style={{fontSize:10,color:'var(--t4)',marginTop:1}}>
                          {l.amountMinor!=null?`paid ${money(l.amountMinor/100)}`:'amount unknown'}
                          {room!=null&&room!==l.amountMinor?` · ${money(room/100)} left`:''}
                          {' · '}{PROCESSOR_NAME[l.processor]||l.processor}
                        </div>
                      </div>
                      <div style={{display:'flex',alignItems:'center',gap:6}}>
                        <span style={{fontSize:12,color:'var(--t3)'}}>{currencySymbol()}</span>
                        <input className="input" type="number" step="0.01" min="0"
                          max={room!=null?(room/100):undefined}
                          value={val===0?'':val.toFixed(2)}
                          onChange={e=>{
                            const minor=Math.max(0,Math.round((Number(e.target.value)||0)*100));
                            const capped=room==null?minor:Math.min(minor,room);
                            setLegPicks({...picks,[l.id]:capped});
                          }}
                          style={{width:92,height:34,textAlign:'right',fontFamily:'DM Mono,monospace'}}/>
                      </div>
                    </div>
                  </div>
                );
              })}
              <div style={{display:'flex',justifyContent:'space-between',fontSize:13,fontWeight:700,padding:'8px 2px',borderTop:'1px solid var(--bdr)',marginTop:4}}>
                <span style={{color:'var(--t2)'}}>Allocated to cards</span>
                <span style={{color:pickedMinor===cardShareMinor?'var(--grn)':'var(--acc)',fontFamily:'DM Mono,monospace'}}>
                  {money(pickedMinor/100)} of {money(cardShareMinor/100)}
                </span>
              </div>
              {giftShareMinor>0&&(
                <div style={{fontSize:11,color:'var(--t3)',lineHeight:1.5,marginBottom:6}}>
                  {money(giftShareMinor/100)} goes back to the gift card.
                </div>
              )}
              {pickedMinor!==cardShareMinor&&(
                <div style={{fontSize:11,color:'var(--t3)',lineHeight:1.5,marginBottom:10}}>
                  {pickedMinor<cardShareMinor
                    ? `${money((cardShareMinor-pickedMinor)/100)} is not going back to any card. Only what you allocate here is reversed.`
                    : 'More is allocated than the card share of this refund. Trim a card before continuing.'}
                </div>
              )}
              <div style={{display:'flex',gap:8,marginTop:8}}>
                <button className="btn btn-ghost" style={{flex:1}} onClick={()=>setStep('tender')}>← Back</button>
                <button className="btn btn-acc" style={{flex:2,height:44}}
                  disabled={pickedMinor<=0||pickedMinor>cardShareMinor}
                  onClick={()=>setStep('card_terminal')}>Continue →</button>
              </div>
            </>
          )}

          {/* ── Step 4c: Card terminal ── */}
          {step==='card_terminal'&&(
            <>
              <div style={{textAlign:'center',padding:'20px 0 24px'}}>
                <div style={{fontSize:48,marginBottom:12,display:'flex',justifyContent:'center',color:'var(--t2)'}}><Icon name="card" size={48}/></div>
                <div style={{fontSize:28,fontWeight:800,color:'var(--red)',fontFamily:'DM Mono,monospace',marginBottom:6}}>−{money(refundTotal)}</div>
                <div style={{fontSize:14,color:'var(--t2)',marginBottom:8}}>Refund to original card · {processorLabel(check,legs).replace(/^Processed /,'')}</div>
                <div style={{fontSize:12,color:'var(--t3)',marginBottom:16}}>Customer does not need to re-present their card. Funds appear in 1–3 business days.</div>
                {/* v5.6.79 — this used to show a fake "Processing refund…" pill
                    NOTHING was doing, next to a button that recorded the refund
                    and never reversed a card. The button now sends the reversal
                    and waits; the result is reported honestly by the store. */}
                {legsChecking&&(
                  <div style={{padding:'10px 12px',borderRadius:10,background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t2)',fontSize:12,textAlign:'left',marginBottom:16,lineHeight:1.5}}>
                    Checking which card paid for this sale…
                  </div>
                )}
                {!legsChecking&&legsFailed&&(
                  <div style={{padding:'10px 12px',borderRadius:10,background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)',fontSize:12,textAlign:'left',marginBottom:16,lineHeight:1.5}}>
                    Could not reach this sale's record to find its card. Check the POS is online and linked, then try again. Nothing is recorded until the card is found.
                    <div style={{marginTop:8}}><button className="btn btn-ghost" style={{height:32,fontSize:12}} onClick={retryLegs}>Try again</button></div>
                  </div>
                )}
                {!legsChecking&&!legsFailed&&legs.length===0&&(
                  <div style={{padding:'10px 12px',borderRadius:10,background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)',fontSize:12,textAlign:'left',marginBottom:16,lineHeight:1.5}}>
                    No card payment is linked to this check, so nothing can be reversed automatically.
                    Record the refund here, then return the money in the {refundProcessorName(check,legs)||'processor'} dashboard.
                  </div>
                )}
                <div style={{display:'flex',gap:8,marginTop:8}}>
                  <button className="btn btn-ghost" style={{flex:1}} disabled={busy} onClick={()=>setStep(isSplitCard?'legs':'tender')}>← Back</button>
                  <button className="btn btn-grn" style={{flex:2,height:44}} disabled={busy||legsChecking||legsFailed} onClick={handleComplete}>
                    {busy?'Reversing…':`Refund ${money(refundTotal)} to card`}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// One editable money line (tip / service). Shows the pro-rata default and lets a
// manager override it; "reset" puts it back to pro-rata so an accidental edit is
// never sticky.
function AmountRow({label,suffix,value,max,disabled,onChange,isOverridden,onReset}){
  return(
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,padding:'5px 0'}}>
      <div style={{minWidth:0}}>
        <div style={{fontSize:12,fontWeight:600,color:'var(--t2)'}}>{label}</div>
        <div style={{fontSize:10,color:'var(--t4)'}}>
          {suffix} · max {money(max)}
          {isOverridden&&!disabled&&<button onClick={onReset} style={{marginLeft:6,background:'none',border:'none',padding:0,color:'var(--acc)',cursor:'pointer',fontSize:10,fontFamily:'inherit',textDecoration:'underline'}}>reset</button>}
        </div>
      </div>
      <div style={{display:'flex',alignItems:'center',gap:5,flexShrink:0}}>
        <span style={{fontSize:12,color:'var(--t3)'}}>{currencySymbol()}</span>
        <input className="input" type="number" step="0.01" min="0" max={max} disabled={disabled}
          value={Number(value||0).toFixed(2)}
          onChange={e=>onChange(Math.min(max,Math.max(0,Number(e.target.value)||0)))}
          style={{width:86,height:32,textAlign:'right',fontFamily:'DM Mono,monospace',opacity:disabled?0.55:1}}/>
      </div>
    </div>
  );
}

// How a recorded refund's card reversal actually went. 'succeeded' is the ONLY
// one that may look like a finished job.
const CARD_STATUS_META={
  succeeded:{label:'Returned to card',color:'var(--grn)',icon:'✓'},
  accepted: {label:'Accepted by processor, settling',color:'var(--acc)',icon:'clock'},
  partial:  {label:'SOME CARDS NOT REVERSED',color:'var(--red)',icon:'warn'},
  failed:   {label:'CARD REVERSAL FAILED — no money returned',color:'var(--red)',icon:'warn'},
  pending:  {label:'Reversal not confirmed',color:'var(--acc)',icon:'clock'},
  none:     {label:'No card reversal — handle manually',color:'var(--t3)',icon:'·'},
};

// ── v5.7.5 Tip on printed receipt (US signature flow) ────────────────────────
// A manual-capture card sale carries an OPEN TIP WINDOW on its payment leg
// (leg.capture): the card authorised but nothing captured yet. Staff read the
// signed merchant slip and either Add tip or Close with no tip; unhandled cards
// capture automatically at the ORIGINAL amount when the window closes, so the
// sale is never lost - only the tip is.
const CAPTURE_META = {
  pending:   { label: 'Tip pending',   color: 'var(--acc)', bg: 'var(--acc-d)', border: 'var(--acc-b)' },
  adjusting: { label: 'Adjusting',     color: 'var(--acc)', bg: 'var(--acc-d)', border: 'var(--acc-b)' },
  capturing: { label: 'Capturing',     color: 'var(--acc)', bg: 'var(--acc-d)', border: 'var(--acc-b)' },
  captured:  { label: 'Tip captured',  color: 'var(--grn)', bg: 'var(--grn-d)', border: 'var(--grn-b)' },
  failed:    { label: 'Tip failed',    color: 'var(--red)', bg: 'var(--red-d)', border: 'var(--red-b)' },
  expired:   { label: 'Window closed', color: 'var(--t3)',  bg: 'var(--bg3)',   border: 'var(--bdr)' },
  cancelled: { get label() { return activeWord('Cancelled'); },     color: 'var(--t3)',  bg: 'var(--bg3)',   border: 'var(--bdr)' },
};
const TIP_WINDOW_OPEN_MSG = 'Tip window open for this card. Add the tip or close it with no tip first.';

function captureLegOf(check){
  const legs = Array.isArray(check?.paymentIntents) ? check.paymentIntents : (check?.payment_intents || null);
  if (!Array.isArray(legs)) return null;
  return legs.find(l => l && l.capture && CAPTURE_META[l.capture]) || null;
}
// 'pending' and 'failed' both accept a new attempt server-side; adjusting and
// capturing are in flight (the webhook owns them) and refuse a second tap.
const captureIsOpen  = (leg) => !!leg && ['pending', 'adjusting', 'capturing'].includes(leg.capture);
const captureCanAct  = (leg) => !!leg && ['pending', 'failed'].includes(leg.capture);
const captureRef     = (leg) => leg?.captureId || leg?.capturePsp || leg?.id || null;

function fmtRemaining(ms){
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return 'any moment now';
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// The amount pad: whole tip in minor units, digits shift in from the right
// (type 4 5 0 for 4.50). Live new-total preview + the over-20-percent notice.
function TipEntryModal({ check, leg, onDone, onCancel }){
  const { tipCapture, showToast } = useStore();
  const [minor, setMinor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const authMinor = Number.isFinite(Number(leg?.captureAuthMinor)) ? Number(leg.captureAuthMinor)
    : (Number.isFinite(Number(leg?.amountMinor)) ? Number(leg.amountMinor) : Math.round((Number(check.total) || 0) * 100));
  const overTwenty = minor > 0 && minor * 5 > authMinor;   // the server's exact boundary rule
  const press = (k) => {
    setErr('');
    if (k === 'back') { setMinor(m => Math.floor(m / 10)); return; }
    if (k === '00') { setMinor(m => Math.min(m * 100, 99999999)); return; }
    setMinor(m => Math.min(m * 10 + k, 99999999));
  };
  const submit = async () => {
    if (busy) return;
    setBusy(true); setErr('');
    const r = await tipCapture(check.id, { reference: captureRef(leg), tipMinor: minor });
    setBusy(false);
    if (r?.ok) {
      showToast?.(
        r.status === 'captured' ? `Tip of ${money(minor / 100)} recorded. Payment captured.`
          : r.status === 'adjusting' ? `Tip of ${money(minor / 100)} sent. The bank ${activeWord('re-authorises')} the new total first.`
            : `Tip of ${money(minor / 100)} added. Capturing ${money((r.final_minor ?? (authMinor + minor)) / 100)}.`,
        'success');
      onDone();
    } else {
      setErr(r?.error || 'The tip could not be applied.');
    }
  };
  const keyStyle = { height: 52, borderRadius: 10, border: '1px solid var(--bdr2)', background: 'var(--bg3)', color: 'var(--t1)', fontSize: 18, fontWeight: 700, cursor: 'pointer', fontFamily: 'DM Mono,monospace' };
  return (
    <div className="modal-back" style={{ zIndex: 10001 }}>
      <div style={{ background: 'var(--bg1)', border: '1px solid var(--bdr2)', borderRadius: 18, width: '100%', maxWidth: 380, padding: '18px 20px', boxShadow: 'var(--sh3)' }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 2 }}>Add the written tip</div>
        <div style={{ fontSize: 11.5, color: 'var(--t3)', marginBottom: 12 }}>Type the tip exactly as the guest wrote it on the signed slip.</div>
        <div style={{ textAlign: 'center', padding: '10px 0 6px' }}>
          <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--t1)', fontFamily: 'DM Mono,monospace' }}>{money(minor / 100)}</div>
          <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 4 }}>
            Card total becomes <b style={{ color: 'var(--acc)', fontFamily: 'DM Mono,monospace' }}>{money((authMinor + minor) / 100)}</b>
            {' '}(was {money(authMinor / 100)})
          </div>
        </div>
        {overTwenty && (
          <div style={{ margin: '8px 0', padding: '8px 10px', borderRadius: 10, background: 'var(--acc-d)', border: '1px solid var(--acc-b)', color: 'var(--acc)', fontSize: 11.5, lineHeight: 1.5 }}>
            This tip is more than 20 percent of the card amount, so the bank {activeWord('re-authorises')}
            the card for the new total first. The charge completes once the bank confirms,
            usually within a minute.
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8, margin: '10px 0' }}>
          {[1,2,3,4,5,6,7,8,9].map(n => <button key={n} style={keyStyle} onClick={() => press(n)}>{n}</button>)}
          <button style={keyStyle} onClick={() => press('00')}>00</button>
          <button style={keyStyle} onClick={() => press(0)}>0</button>
          <button style={keyStyle} onClick={() => press('back')}>⌫</button>
        </div>
        {err && <div style={{ padding: '8px 10px', borderRadius: 10, background: 'var(--red-d)', border: '1px solid var(--red-b)', color: 'var(--red)', fontSize: 11.5, marginBottom: 8, lineHeight: 1.5 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={onCancel} disabled={busy} style={{ flex: 1, height: 44, borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', background: 'var(--bg3)', border: '1px solid var(--bdr2)', color: 'var(--t2)', fontSize: 13, fontWeight: 700 }}>Cancel</button>
          <button onClick={submit} disabled={busy || !(minor > 0)} style={{ flex: 2, height: 44, borderRadius: 10, cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit', background: 'var(--acc)', border: 'none', color: '#fff', fontSize: 13, fontWeight: 800, opacity: (busy || !(minor > 0)) ? .6 : 1 }}>
            {busy ? 'Applying…' : `Add ${money(minor / 100)} tip`}
          </button>
        </div>
      </div>
    </div>
  );
}

// The tip-window panel on a selected check: honest status, deadline countdown,
// and the two actions. Renders nothing for checks with no capture leg.
function TipWindowCard({ check }){
  const { tipCapture, tipOnReceipt, showToast } = useStore();
  const [showPad, setShowPad] = useState(false);
  const [closing, setClosing] = useState(false);
  // Clock held in state (never Date.now() during render - react-compiler rule);
  // ticks every 30s so the countdown moves while the panel sits open.
  const [now, setNow] = useState(() => Date.now());
  const leg = captureLegOf(check);
  useEffect(() => {
    if (!leg || !captureIsOpen(leg)) return undefined;
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [leg?.capture]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!leg) return null;
  const meta = CAPTURE_META[leg.capture] || CAPTURE_META.pending;
  const hours = Number(tipOnReceipt?.captureHours) || 24;
  const deadlineMs = leg.captureDeadline
    ? new Date(leg.captureDeadline).getTime()
    : (check.closedAt ? Number(check.closedAt) + hours * 3600000 : null);
  const remaining = deadlineMs != null ? fmtRemaining(deadlineMs - now) : null;

  const closeNoTip = async () => {
    if (closing) return;
    if (!window.confirm('Close this card with no tip? It charges the original amount and the tip window closes for good.')) return;
    setClosing(true);
    const r = await tipCapture(check.id, { reference: captureRef(leg), tipMinor: 0 });
    setClosing(false);
    if (r?.ok) showToast?.('Closed with no tip. Capturing the original amount.', 'success');
    else showToast?.(r?.error || 'Could not close the tip window.', 'error');
  };

  return (
    <div style={{ background: 'var(--bg2)', border: `1px solid ${meta.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 20, background: meta.bg, color: meta.color, border: `1px solid ${meta.border}`, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Icon name="signature" size={12}/>{meta.label}
          </span>
          {leg.capture === 'pending' && remaining && (
            <span style={{ fontSize: 11, color: 'var(--t3)' }}>window closes in {remaining}</span>
          )}
        </div>
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 8, lineHeight: 1.55 }}>
        {leg.capture === 'pending' && activeText('The card is [[authorised]] but not charged yet. Read the tip off the signed merchant slip and add it below, or close with no tip. If nobody acts, the card charges automatically at the original amount when the window closes.')}
        {leg.capture === 'adjusting' && activeText('The bank is [[re-authorising]] the card for the new total (tips over 20 percent need this). The charge completes automatically once the bank confirms.')}
        {leg.capture === 'capturing' && 'The charge has been sent to the bank and is settling. Nothing more to do.'}
        {leg.capture === 'captured' && 'The final amount is captured. All done.'}
        {leg.capture === 'failed' && (
          <span style={{ color: 'var(--red)' }}>
            The tip could not be applied{leg.tipError ? `: ${leg.tipError}` : '.'} The sale itself is safe. Try the tip again, or close with no tip and the card charges the original amount.
          </span>
        )}
        {(leg.capture === 'expired' || leg.capture === 'cancelled') && 'This tip window is closed.'}
      </div>
      {captureCanAct(leg) && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button onClick={() => setShowPad(true)} disabled={closing}
            style={{ flex: 1, height: 40, borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', background: 'var(--acc)', border: 'none', color: '#fff', fontSize: 12.5, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <Icon name="signature" size={14}/>Add tip
          </button>
          <button onClick={closeNoTip} disabled={closing}
            style={{ flex: 1, height: 40, borderRadius: 10, cursor: closing ? 'wait' : 'pointer', fontFamily: 'inherit', background: 'var(--bg3)', border: '1px solid var(--bdr2)', color: 'var(--t2)', fontSize: 12.5, fontWeight: 700 }}>
            {closing ? 'Closing…' : 'Close with no tip'}
          </button>
        </div>
      )}
      {showPad && <TipEntryModal check={check} leg={leg} onDone={() => setShowPad(false)} onCancel={() => setShowPad(false)} />}
    </div>
  );
}

// ── v5.11.118 (Drop C): the gift cards sold on a closed check ───────────────────────────────
// Asks gift-load `status` what the check recorded and shows one line per gift card line: "Card
// ending WXYZ loaded with £20.00", "New card ending WXYZ printed", or "Gift card not yet issued"
// with the same two choices the till offered at pay (both open GiftActivateModal on this check).
// `refreshKey` changes when the modal loads or issues a card, so the words update.
function GiftCardsCard({ check, location, onOpen, refreshKey = 0 }){
  const [state,setState]=useState({ loading:true, error:'', slots: giftLineSlots(check?.items, []) });
  const currency=location?.currency;
  const fmt=(m)=>moneyMinor(m,currency);
  useEffect(()=>{
    let alive=true;
    (async()=>{
      setState(s=>({...s,loading:true,error:''}));
      const token=await ensureAuthToken().catch(()=>null);
      const r=await giftCardsOnCheck({ locationId: check?.locationId || location?.id || getActiveLocationSync(), closedCheckId: check?.id }, { functionsUrl: giftFunctionsUrl(), token });
      if(!alive)return;
      if(!r.ok){ setState({ loading:false, error:r.error||'Could not read the gift card status', slots: giftLineSlots(check?.items, []) }); return; }
      setState({ loading:false, error:'', slots: giftLineSlots(check?.items, r.cards) });
    })();
    return ()=>{alive=false;};
  },[check?.id, refreshKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pending=state.slots.filter(s=>!s.card).length;
  return(
    <div data-testid="history-gift-cards" style={{background:'var(--bg3)',border:`1px solid ${pending?'var(--amber-b, rgba(245,166,35,.45))':'var(--bdr)'}`,borderRadius:12,padding:'12px 14px',marginBottom:12}}>
      <div style={{fontSize:11,fontWeight:700,color:'var(--t3)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:8}}>Gift cards</div>
      {state.loading&&<div style={{fontSize:12,color:'var(--t3)'}}>Checking…</div>}
      {!state.loading&&state.error&&<div style={{fontSize:12,color:'var(--red)',marginBottom:6}}>{state.error}</div>}
      {state.slots.map((s,i)=>(
        <div key={i} style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:12,padding:'5px 0',borderBottom:i<state.slots.length-1?'1px solid var(--bdr)':'none',color:s.card?'var(--t2)':'var(--amber, #F5A623)'}}>
          <span>Gift card {fmt(s.amountMinor)}</span>
          <span style={{fontWeight:600}}>{s.card?giftActivationWords(s.card,fmt):'Gift card not yet issued'}</span>
        </div>
      ))}
      {!state.loading&&pending>0&&(
        <div style={{display:'flex',gap:8,marginTop:10}}>
          <button className="btn btn-ghost" style={{flex:1,fontSize:12}} data-testid="history-gift-code" onClick={onOpen}>Card code</button>
          <button className="btn btn-acc" style={{flex:1,fontSize:12}} data-testid="history-gift-print" onClick={onOpen}>Print new card</button>
        </div>
      )}
    </div>
  );
}

// ── Check History Panel ───────────────────────────────────────────────────────
export default function CheckHistory(){
  const {closedChecks,refundCheck,retryRefundReversal,showToast,location,hydrateCaptureStatus}=useStore();
  const [search,setSearch]=useState('');
  const [dateFilter,setDateFilter]=useState('today');
  const [selected,setSelected]=useState(null);
  const [showRefund,setShowRefund]=useState(false);
  const [reprinting,setReprinting]=useState(false);
  const [retrying,setRetrying]=useState(null);
  // v5.11.118 (Drop C): finish a gift card sale left for Later (GiftActivateModal on this check).
  const [giftOpen,setGiftOpen]=useState(false);
  const [giftRefresh,setGiftRefresh]=useState(0);

  const selectedCheck=closedChecks.find(c=>c.id===selected);

  // 30 Sep 2026: "Open R5737" from the checkout's possible repeat warning (store.openCheckHistoryFor).
  // Search that ref on today's checks, open it when it is here, then clear the focus so the next
  // visit to History starts clean. The check may not be on this till yet (booked by another
  // device, realtime still catching up): the search stays so staff see it land.
  const checkHistoryFocus=useStore(s=>s.checkHistoryFocus);
  useEffect(()=>{
    const ref=checkHistoryFocus?.ref;
    if(!ref)return;
    setDateFilter('today');
    setSearch(ref);
    const hit=closedChecks.find(c=>c.ref===ref);
    if(hit)setSelected(hit.id);
    useStore.getState().openCheckHistoryFor?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[checkHistoryFocus]);

  // v5.7.8 - reconciler-closed checks can hold a live tip window whose leg
  // stamping never landed (no capture flag on the card leg), so TipWindowCard
  // renders nothing. On opening a check detail, let the store re-read the
  // capture rows and patch the legs. The store action does all the gating
  // (Adyen-looking un-stamped leg, once per check per session, silent failure).
  useEffect(()=>{
    if(selected) hydrateCaptureStatus?.(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[selected]);
  const now=new Date();
  const startOfDay=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  const startOfWeek=new Date(startOfDay.getTime()-startOfDay.getDay()*86400000);
  // 30 days is the furthest back the till will look. See the filter buttons below for why.
  const startOf30Days=new Date(startOfDay.getTime()-30*86400000);

  const filtered=useMemo(()=>closedChecks.filter(c=>{
    const d=new Date(c.closedAt);
    if(dateFilter==='today'&&d<startOfDay)return false;
    if(dateFilter==='week'&&d<startOfWeek)return false;
    // Applies to '30d' AND to any unrecognised value, so the cap cannot be escaped by a stale
    // saved filter or a future button that forgets to add its own branch.
    if(dateFilter!=='today'&&dateFilter!=='week'&&d<startOf30Days)return false;
    if(search){
      const q=search.toLowerCase();
      // Match the FULL ref and the short form. Staff read '47' off the screen, so typing 47
      // has to find R1147; an operator with the full ref must still find it too.
      return c.ref?.toLowerCase().includes(q)||shortOrderRef(c.ref)?.toLowerCase().includes(q)||c.tableLabel?.toLowerCase().includes(q)||c.server?.toLowerCase().includes(q)||c.customer?.name?.toLowerCase().includes(q);
    }
    return true;
  }),[closedChecks,dateFilter,search]);

  const totals=useMemo(()=>({
    count:filtered.length,
    revenue:filtered.reduce((s,c)=>s+c.total,0),
    refunds:filtered.reduce((s,c)=>s+c.refunds.reduce((r,rf)=>r+rf.amount,0),0),
  }),[filtered]);

  // v5.6.79 — AWAIT the refund and say what actually happened. This used to fire
  // refundCheck and immediately toast "processed" on a path that had not yet
  // called any processor and, for Adyen, never would. refundCheck now owns the
  // message (it is the only thing that knows how each card leg went).
  const handleRefund=async(opts)=>{
    const res=await refundCheck(selectedCheck.id,opts);
    // Only close the modal when the money genuinely moved. A failed reversal
    // keeps the screen up with the error, so nobody walks away believing a
    // customer has been refunded when nothing left the account.
    if(res?.ok!==false)setShowRefund(false);
    return res;
  };

  const handleRetryReversal=async(refundId)=>{
    if(retrying)return;
    setRetrying(refundId);
    await retryRefundReversal(selectedCheck.id,refundId);
    setRetrying(null);
  };

  const handleReprint = async () => {
    if (!selectedCheck || reprinting) return;
    setReprinting(true);
    try {
      // Build a fresh tax breakdown from the stored items so the reprinted
      // receipt matches what was printed originally.
      const nonVoided = (selectedCheck.items || []).filter(i => !i.voided);
      let taxBreakdown = null;
      const reprintTaxCtx = useStore.getState().getTaxContext();
      const booked = bookedTaxRecord(selectedCheck);
      if (booked) {
        // v5.9.12: a check that charged added-on (US) tax reprints the tax it
        // CHARGED (its discounts, service and credits were in the basis), never a
        // recompute from the items under today's setup. 27 Sep 2026: so does a
        // scaled record (a discounted UK bill, a comp, a QR tab closed short).
        taxBreakdown = booked;
      } else if (taxCtxHasConfig(reprintTaxCtx)) {
        // v5.7.34: unified seam (legacy parity or profiles cascade).
        // v5.9.12: on the record's own basis (inclusive VAT ignores it: UK identical).
        try {
          taxBreakdown = computeOrderTaxUnified(nonVoided, reprintTaxCtx, selectedCheck.orderType || 'dine-in', recordCheckBasis(selectedCheck));
        } catch {}
      }
      const result = await printService.printReceipt({
        location,
        check: {
          ref: selectedCheck.ref,
          server: selectedCheck.server,
          tableLabel: selectedCheck.tableLabel,
          orderType: selectedCheck.orderType,
          covers: selectedCheck.covers,
          method: selectedCheck.method,
          customer: selectedCheck.customer,
          // 29 Oct 2026 (v5.11.114): the discounts the bill took print again as named lines.
          discounts: receiptDiscountLines(nonVoided, selectedCheck.discounts),
          // v5.5.720: carry the card-scheme block into re-prints (in-memory checks stamp
          // cardReceipt; DB-loaded checks carry it on paymentIntents[0].card)
          cardReceipt: selectedCheck.cardReceipt || null,
          paymentIntents: selectedCheck.paymentIntents || selectedCheck.payment_intents || null,
          // 30 Sep 2026: the rewards the check used print again (off the loyalty tender, or the
          // staged object on an in-memory record).
          loyaltyRewards: receiptRewardsOf(selectedCheck),
        },
        items: nonVoided,
        totals: {
          subtotal: selectedCheck.subtotal,
          service: selectedCheck.service || 0,
          tip: selectedCheck.tip || 0,
          grand: selectedCheck.total,
          taxBreakdown,
        },
      }, null, {
        // Distinct idempotency key so a reprint is never deduped against the
        // original close-check print.
        idempotencyKey: `reprint-${selectedCheck.ref}-${Date.now()}`,
        // v5.5.835: user-initiated reprint. Keeps the browser-print fallback so a
        // back-office laptop with no thermal printer can still print / save a PDF.
        allowBrowserFallback: true,
      });
      if (result?.ok === false) {
        showToast(`Reprint failed: ${result.error || 'unknown error'}`, 'error');
      } else {
        showToast(`Reprinted ${shortOrderRef(selectedCheck.ref)}`, 'success');
      }
    } catch (err) {
      showToast(`Reprint failed: ${err?.message || err}`, 'error');
    } finally {
      setReprinting(false);
    }
  };

  return(
    <div style={{flex:1,display:'flex',overflow:'hidden'}}>

      {/* Left: list */}
      <div style={{width:280,flexShrink:0,display:'flex',flexDirection:'column',borderRight:'1px solid var(--bdr2)',overflow:'hidden',background:'var(--bg1)'}}>
        <div style={{padding:'10px 12px',borderBottom:'1px solid var(--bdr)',flexShrink:0}}>
          <div style={{position:'relative',marginBottom:8}}>
            <span style={{position:'absolute',left:10,top:'50%',transform:'translateY(-50%)',color:'var(--t3)',fontSize:13,display:'flex'}}><Icon name="search" size={14}/></span>
            <input className="input" placeholder="Ref, table, server…" value={search} onChange={e=>setSearch(e.target.value)} style={{paddingLeft:30,height:32,fontSize:12}}/>
            {search&&<button onClick={()=>setSearch('')} style={{position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',background:'none',border:'none',color:'var(--t3)',cursor:'pointer',fontSize:14}}>×</button>}
          </div>
          <div style={{display:'flex',gap:4,marginBottom:8}}>
            {/* v5.5.984: "All" replaced by "30 days". There is no unbounded option on the till:
                as a venue accumulates years of sales, an all-time view is the one query that
                grows without limit, and the POS is the worst place to discover that. Anything
                older belongs in Back Office → Reports, which is built for ranged queries. */}
            {[['today','Today'],['week','Week'],['30d','30 days']].map(([f,l])=>(
              <button key={f} onClick={()=>setDateFilter(f)} style={{flex:1,padding:'4px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',border:`1px solid ${dateFilter===f?'var(--acc-b)':'var(--bdr)'}`,background:dateFilter===f?'var(--acc-d)':'transparent',color:dateFilter===f?'var(--acc)':'var(--t3)',fontSize:11,fontWeight:600}}>{l}</button>
            ))}
          </div>
          <div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'var(--t3)'}}>
            <span>{totals.count} check{totals.count!==1?'s':''}</span>
            <span style={{fontFamily:'DM Mono,monospace',color:'var(--t2)'}}>{money(totals.revenue)}</span>
          </div>
          {totals.refunds>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'var(--red)',marginTop:2}}>
            <span>↩ Refunded</span>
            <span style={{fontFamily:'DM Mono,monospace'}}>−{money(totals.refunds)}</span>
          </div>}
        </div>

        <div style={{flex:1,overflowY:'auto',padding:'6px 8px'}}>
          {filtered.length===0&&<div style={{textAlign:'center',padding:'40px 0',color:'var(--t3)'}}>
            <div style={{fontSize:32,marginBottom:8,opacity:.4,display:'flex',justifyContent:'center'}}><Icon name="receipt" size={32}/></div>
            <div style={{fontSize:13,fontWeight:600,color:'var(--t2)',marginBottom:4}}>No checks</div>
            <div style={{fontSize:12}}>Completed orders appear here</div>
          </div>}
          {filtered.map(chk=>{
            const sm=STATUS_META[chk.status]||STATUS_META.paid;
            const isActive=selected===chk.id;
            const totalRefunded=chk.refunds.reduce((s,r)=>s+r.amount,0);
            return(
              <div key={chk.id} onClick={()=>setSelected(chk.id)} style={{
                padding:'10px',borderRadius:10,marginBottom:5,cursor:'pointer',
                background:isActive?'var(--bg3)':'var(--bg2)',
                border:`1.5px solid ${isActive?'var(--acc-b)':'var(--bdr)'}`,
              }}>
                <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:3}}>
                  <div style={{display:'flex',alignItems:'center',gap:6}}>
                    <span style={{fontSize:12,fontWeight:800,color:'var(--t1)',fontFamily:'DM Mono,monospace'}}>{shortOrderRef(chk.ref)}</span>
                    <span style={{fontSize:10,fontWeight:700,padding:'1px 6px',borderRadius:20,background:sm.bg,color:sm.color,border:`1px solid ${sm.border}`}}>{sm.label}</span>
                    {(()=>{ // v5.7.5: open tip window flag in the list, so it can't hide behind a scroll
                      const cl=captureLegOf(chk);
                      if(!cl||!captureIsOpen(cl))return null;
                      const cm=CAPTURE_META[cl.capture];
                      return <span style={{fontSize:10,fontWeight:700,padding:'1px 6px',borderRadius:20,background:cm.bg,color:cm.color,border:`1px solid ${cm.border}`,display:'inline-flex',alignItems:'center',gap:3}}><Icon name="signature" size={10}/>{cm.label}</span>;
                    })()}
                  </div>
                  <span style={{fontSize:13,fontWeight:700,color:'var(--acc)',fontFamily:'DM Mono,monospace'}}>{money(chk.total)}</span>
                </div>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'var(--t3)',marginBottom:totalRefunded>0?3:0}}>
                  <span>{chk.tableLabel||chk.customer?.name||activeOrderType(chk.orderType)} · {chk.server}</span>
                  <span>{fmtTime(chk.closedAt)}</span>
                </div>
                {totalRefunded>0&&<div style={{fontSize:11,color:'var(--red)',fontFamily:'DM Mono,monospace'}}>↩ −{money(totalRefunded)} refunded</div>}
                <div style={{display:'flex',alignItems:'center',gap:5,marginTop:3}}>
                  <span style={{fontSize:11,display:'flex',color:'var(--t3)'}}><Icon name={METHOD_ICON[chk.method]||'card'} size={12}/></span>
                  <span style={{fontSize:10,color:'var(--t4)'}}>{chk.items.length} items{chk.covers>1?` · ${chk.covers} cvr`:''}{chk.tip>0?` · tip ${money(chk.tip)}`:''}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: detail */}
      <div style={{flex:1,display:'flex',flexDirection:'column',overflow:'hidden'}}>
        {!selectedCheck?(
          <div style={{flex:1,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',color:'var(--t3)',padding:24,textAlign:'center'}}>
            <div style={{fontSize:40,marginBottom:12,opacity:.4,display:'flex',justifyContent:'center'}}><Icon name="receipt" size={40}/></div>
            <div style={{fontSize:14,fontWeight:600,color:'var(--t2)',marginBottom:6}}>Select a check</div>
            <div style={{fontSize:12,lineHeight:1.6}}>Tap a check to view the full audit trail and issue refunds</div>
          </div>
        ):(
          <>
            {/* Check header */}
            <div style={{padding:'14px 18px',borderBottom:'1px solid var(--bdr)',flexShrink:0}}>
              {(()=>{
                const sm=STATUS_META[selectedCheck.status]||STATUS_META.paid;
                const totalRefunded=selectedCheck.refunds.reduce((s,r)=>s+r.amount,0);
                return(
                  <div style={{display:'flex',alignItems:'flex-start',justifyContent:'space-between',gap:16}}>
                    <div>
                      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:4}}>
                        <span style={{fontSize:16,fontWeight:800,color:'var(--t1)',fontFamily:'DM Mono,monospace'}}>{selectedCheck.ref}</span>
                        <span style={{fontSize:11,fontWeight:700,padding:'2px 8px',borderRadius:20,background:sm.bg,color:sm.color,border:`1px solid ${sm.border}`}}>{sm.label}</span>
                        {(()=>{ // v5.7.5: tip-window chip beside the status
                          const cl=captureLegOf(selectedCheck);
                          if(!cl)return null;
                          const cm=CAPTURE_META[cl.capture]||CAPTURE_META.pending;
                          return <span style={{fontSize:11,fontWeight:700,padding:'2px 8px',borderRadius:20,background:cm.bg,color:cm.color,border:`1px solid ${cm.border}`,display:'inline-flex',alignItems:'center',gap:4}}><Icon name="signature" size={11}/>{cm.label}</span>;
                        })()}
                      </div>
                      <div style={{fontSize:12,color:'var(--t3)',lineHeight:1.8}}>
                        {selectedCheck.tableLabel||activeOrderType(selectedCheck.orderType)}{selectedCheck.server?` · ${selectedCheck.server}`:''}{selectedCheck.covers>1?` · ${selectedCheck.covers} covers`:''}{selectedCheck.customer?.name?` · ${selectedCheck.customer.name}`:''}
                        <br/>
                        <Icon name={METHOD_ICON[selectedCheck.method]||'card'} size={13} style={{display:'inline-block',verticalAlign:'-2px'}}/> paid by {selectedCheck.method} · {fmtTime(selectedCheck.closedAt)}
                      </div>
                    </div>
                    <div style={{textAlign:'right',flexShrink:0}}>
                      <div style={{fontSize:22,fontWeight:800,color:'var(--acc)',fontFamily:'DM Mono,monospace'}}>{money(selectedCheck.total)}</div>
                      {totalRefunded>0&&<div style={{fontSize:12,color:'var(--red)',fontFamily:'DM Mono,monospace'}}>↩ −{money(totalRefunded)}</div>}
                      {totalRefunded>0&&<div style={{fontSize:11,color:'var(--t3)'}}>net {money((selectedCheck.total-totalRefunded))}</div>}
                    </div>
                  </div>
                );
              })()}
            </div>

            <div style={{flex:1,overflowY:'auto',padding:'12px 18px'}}>

              {/* Items */}
              <div style={{fontSize:11,fontWeight:700,color:'var(--t3)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:8}}>Items</div>
              {displayOrder(selectedCheck.items).map((item,i)=>{
                const refundedQty=selectedCheck.refunds.reduce((s,r)=>{
                  const ri=r.items.find(ri=>ri.uid===item.uid);
                  return s+(ri?.refundQty||0);
                },0);
                const fullyRefunded=refundedQty>=item.qty;
                // 5.12.123 Combos: a pick sits under its Combo, with an amount only where it adds one.
                const show=lineShow(item);
                return(
                  <div key={i} data-combo-pick={show.pick?'1':undefined} style={{display:'flex',justifyContent:'space-between',marginBottom:6,padding:show.pick?'5px 0 5px 16px':'7px 0',borderBottom:'1px solid var(--bdr)',opacity:fullyRefunded?.5:1}}>
                    <div style={{flex:1}}>
                      <div style={{fontSize:13,fontWeight:500,color:fullyRefunded?'var(--t4)':'var(--t2)',textDecoration:fullyRefunded?'line-through':'none'}}>
                        {item.qty>1?`${item.qty}× `:''}{item.name}
                        {refundedQty>0&&!fullyRefunded&&<span style={{fontSize:10,color:'var(--acc)',marginLeft:6,fontWeight:600}}>{item.qty-refundedQty} remaining</span>}
                        {fullyRefunded&&<span style={{fontSize:10,color:'var(--red)',marginLeft:6}}>refunded</span>}
                      </div>
                      {item.mods?.length>0&&<div style={{fontSize:11,color:'var(--t3)'}}>{item.mods.map(m=>m.label).join(', ')}</div>}
                      {item.notes&&<div style={{fontSize:11,color:'#f97316',fontStyle:'italic'}}>{item.notes}</div>}
                    </div>
                    <span style={{fontSize:13,fontWeight:600,color:'var(--t2)',fontFamily:'DM Mono,monospace',flexShrink:0}}>{show.showAmount?money((item.price*item.qty)):''}</span>
                  </div>
                );
              })}

              {/* Totals */}
              <div style={{padding:'10px 0',marginBottom:12}}>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t3)',marginBottom:3}}><span>Subtotal</span><span style={{fontFamily:'DM Mono,monospace'}}>{money(selectedCheck.subtotal)}</span></div>
                {/* 29 Oct 2026 (v5.11.114): each discount the bill took, by name, as Back Office and the receipt show it */}
                {receiptDiscountLines(selectedCheck.items, selectedCheck.discounts).map((d, i) => (
                  <div key={`d${i}`} style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--grn)',marginBottom:3}}><span>{d.label}</span><span style={{fontFamily:'DM Mono,monospace'}}>{String.fromCodePoint(0x2212)}{money(d.amount)}</span></div>
                ))}
                {/* 30 Sep 2026: each loyalty reward the check used (several stamp cards on one order) */}
                {receiptRewardsOf(selectedCheck).map((l, i) => (
                  <div key={i} style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--grn)',marginBottom:3}}><span>{l.label}</span><span style={{fontFamily:'DM Mono,monospace'}}>{String.fromCodePoint(0x2212)}{money(l.amount)}</span></div>
                ))}
                {selectedCheck.service>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t3)',marginBottom:3}}><span>Service (12.5%)</span><span style={{fontFamily:'DM Mono,monospace'}}>{money(selectedCheck.service)}</span></div>}
                {selectedCheck.tip>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t3)',marginBottom:3}}><span>Tip</span><span style={{fontFamily:'DM Mono,monospace'}}>{money(selectedCheck.tip)}</span></div>}
                <div style={{display:'flex',justifyContent:'space-between',fontSize:16,fontWeight:700,borderTop:'1px solid var(--bdr3)',paddingTop:8,marginTop:4}}>
                  <span>Total paid</span><span style={{color:'var(--acc)',fontFamily:'DM Mono,monospace'}}>{money(selectedCheck.total)}</span>
                </div>
              </div>

              {/* v5.7.5 - tip on printed receipt: the open/settling window */}
              <TipWindowCard check={selectedCheck}/>

              {/* v5.11.118 (Drop C): the gift cards sold on this check, and the way to finish one */}
              {giftLinesOf(selectedCheck.items).length>0&&(
                <GiftCardsCard check={selectedCheck} location={location} refreshKey={giftRefresh} onOpen={()=>setGiftOpen(true)}/>
              )}
              {giftOpen&&(
                <GiftActivateModal
                  closedCheckId={selectedCheck.id}
                  checkRef={selectedCheck.ref}
                  items={selectedCheck.items}
                  server={selectedCheck.server}
                  location={location}
                  onChanged={()=>setGiftRefresh(n=>n+1)}
                  onClose={()=>{setGiftOpen(false);setGiftRefresh(n=>n+1);}}
                />
              )}

              {/* Refund audit trail */}
              {selectedCheck.refunds.length>0&&(
                <div style={{background:'var(--red-d)',border:'1px solid var(--red-b)',borderRadius:12,padding:'12px 14px',marginBottom:12}}>
                  <div style={{fontSize:11,fontWeight:700,color:'var(--red)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:10}}>↩ Refund history</div>
                  {selectedCheck.refunds.map((r,i)=>(
                    <div key={i} style={{marginBottom:i<selectedCheck.refunds.length-1?12:0,paddingBottom:i<selectedCheck.refunds.length-1?12:0,borderBottom:i<selectedCheck.refunds.length-1?'1px solid var(--red-b)':'none'}}>
                      <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:4}}>
                        <div>
                          <div style={{fontSize:13,fontWeight:700,color:'var(--red)',fontFamily:'DM Mono,monospace'}}>−{money(r.amount)}</div>
                          <div style={{fontSize:11,color:'var(--t3)',marginTop:1}}>{fmtTime(r.timestamp)} · {r.manager}</div>
                        </div>
                        <div style={{textAlign:'right'}}>
                          <span style={{fontSize:11,fontWeight:700,padding:'2px 7px',borderRadius:20,background:r.tenderMethod==='cash'?'var(--bg3)':'var(--bg3)',color:'var(--t2)',border:'1px solid var(--bdr)'}}>
                            <Icon name={METHOD_ICON[r.tenderMethod]||'card'} size={12} style={{display:'inline-block',verticalAlign:'-2px'}}/> {r.tenderMethod==='cash'?'Cash':'Card'}
                          </span>
                        </div>
                      </div>
                      <div style={{fontSize:11,color:'var(--t3)',marginBottom:3}}>Reason: {r.reason}</div>
                      {/* v5.6.79 — guarded. A reconciliation refund written by a webhook
                          carries no items key, and the unguarded .map threw here. */}
                      {Array.isArray(r.items)&&r.items.length>0&&(
                        <div style={{fontSize:11,color:'var(--t3)'}}>{r.items.map(ri=>`${ri.refundQty}× ${ri.name}`).join(', ')}</div>
                      )}
                      {/* The three-way split, so it is obvious a tip went back */}
                      {((r.serviceAmount||0)>0||(r.tipAmount||0)>0)&&(
                        <div style={{fontSize:11,color:'var(--t3)',marginTop:2}}>
                          {(r.serviceAmount||0)>0?`Service ${money(r.serviceAmount)}`:''}
                          {(r.serviceAmount||0)>0&&(r.tipAmount||0)>0?' · ':''}
                          {(r.tipAmount||0)>0?`Tip ${money(r.tipAmount)}`:''}
                        </div>
                      )}
                      {/* ── Did the card actually get reversed? (v5.6.79, #107) ──
                          Before this, a refund that never reached a processor was
                          indistinguishable from one that did. */}
                      {r.cardStatus&&(()=>{
                        const meta=CARD_STATUS_META[r.cardStatus]||CARD_STATUS_META.pending;
                        const canRetry=(r.legs||[]).some(l=>l?.status==='failed');
                        return(
                          <div style={{marginTop:6,paddingTop:6,borderTop:'1px dashed var(--red-b)'}}>
                            <div style={{fontSize:11,fontWeight:700,color:meta.color}}>{hasIcon(meta.icon) ? <Icon name={meta.icon} size={12} style={{display:'inline-block',verticalAlign:'-2px'}}/> : meta.icon} {meta.label}</div>
                            {(r.legs||[]).map((l,li)=>(
                              <div key={li} style={{fontSize:10,color:'var(--t3)',marginTop:2,fontFamily:'DM Mono,monospace'}}>
                                {l.brand||'card'}{l.last4?` ····${l.last4}`:''} {money((l.amountMinor||0)/100)} · {PROCESSOR_NAME[l.processor]||l.processor} ·{' '}
                                <span style={{color:l.status==='failed'?'var(--red)':'var(--t3)'}}>{l.status}</span>
                                {l.ref?` · ${l.ref}`:''}
                                {l.error?<span style={{color:'var(--red)'}}> · {l.error}</span>:''}
                              </div>
                            ))}
                            {canRetry&&(
                              <button onClick={()=>handleRetryReversal(r.id)} disabled={retrying===r.id}
                                style={{marginTop:6,padding:'5px 10px',borderRadius:8,cursor:retrying===r.id?'wait':'pointer',fontFamily:'inherit',background:'var(--red)',border:'none',color:'#fff',fontSize:11,fontWeight:700}}>
                                {retrying===r.id?'Retrying…':'↻ Retry card reversal'}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  ))}
                  {/* Net summary */}
                  <div style={{borderTop:'1px solid var(--red-b)',paddingTop:8,marginTop:10,display:'flex',justifyContent:'space-between',fontSize:12,fontWeight:700}}>
                    <span style={{color:'var(--red)'}}>Total refunded</span>
                    <span style={{color:'var(--red)',fontFamily:'DM Mono,monospace'}}>−{money(selectedCheck.refunds.reduce((s,r)=>s+r.amount,0))}</span>
                  </div>
                  <div style={{display:'flex',justifyContent:'space-between',fontSize:12,fontWeight:700,marginTop:3}}>
                    <span style={{color:'var(--t2)'}}>Net revenue</span>
                    <span style={{color:'var(--acc)',fontFamily:'DM Mono,monospace'}}>{money((selectedCheck.total-selectedCheck.refunds.reduce((s,r)=>s+r.amount,0)))}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Reprint + Refund CTAs */}
            <div style={{padding:'12px 18px',borderTop:'1px solid var(--bdr)',flexShrink:0,display:'flex',gap:8}}>
              <button onClick={handleReprint} disabled={reprinting} style={{flex:selectedCheck.status!=='refunded'?1:undefined,width:selectedCheck.status==='refunded'?'100%':undefined,height:42,borderRadius:10,cursor:reprinting?'wait':'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr2)',color:'var(--t2)',fontSize:13,fontWeight:700,opacity:reprinting?0.6:1,display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
                {reprinting ? '…' : <><Icon name="print" size={15}/>Print receipt</>}
              </button>
              {selectedCheck.status!=='refunded'&&(()=>{
                // v5.7.5 - REFUND GUARD. While a tip window is open (pending /
                // adjusting / capturing) there is nothing captured to refund and
                // racing the capture would strand money; adyen-modify refuses
                // with the same words (409 TIP_WINDOW_OPEN). Say it here first.
                const cl=captureLegOf(selectedCheck);
                const blocked=captureIsOpen(cl);
                return (
                  <button
                    onClick={()=>{ if(blocked){ showToast(TIP_WINDOW_OPEN_MSG,'error'); return; } setShowRefund(true); }}
                    title={blocked?TIP_WINDOW_OPEN_MSG:undefined}
                    style={{flex:1,height:42,borderRadius:10,cursor:'pointer',fontFamily:'inherit',background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)',fontSize:13,fontWeight:700,opacity:blocked?.55:1}}>
                    ↩ Issue refund
                  </button>
                );
              })()}
            </div>
          </>
        )}
      </div>

      {showRefund&&selectedCheck&&(
        <RefundModal check={selectedCheck} onConfirm={handleRefund} onCancel={()=>setShowRefund(false)}/>
      )}
    </div>
  );
}
