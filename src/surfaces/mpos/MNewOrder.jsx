// MNewOrder — bottom-sheet picker for the kind of order this is.
// On pick:
//   - dine-in → caller switches to the Tables tab and waits for a table tap.
//   - takeaway / collection / delivery / drive-thru / bar → caller starts a fresh
//     walk-in order and routes straight to MMenu.
//
// Profile-aware: only shows order types the device's profile has enabled
// (deviceConfig.enabledOrderTypes). If only one type is enabled, that's
// auto-picked and this screen is bypassed by the caller.

import { useStore } from '../../store';
import { Sx } from './MShellStyles';
import MBottomSheet from './MBottomSheet';
import { Icon } from '../../components/ServOSIcons';
import { activeText, activeWord } from '../../lib/venueWords.js';   // 5.12.313: UK and US words

const TYPES = [
  { id:'dine-in',    label:'Dine in',     icon:'dinein',  desc:'Seat guests at a table' },
  { id:'takeaway',   get label() { return activeWord('Takeaway'); },    icon:'takeaway',  desc:'Customer takes the order with them now' },
  { id:'collection', get label() { return activeWord('Collection'); },  icon:'collect',  get desc() { return activeText('Customer [[collects]] later — capture name + time'); } },
  { id:'delivery',   label:'Delivery',    icon:'delivery',  desc:'Sent out for delivery — capture address' },
  // Drive thru (16 Sep 2026): off unless the profile ticks it, like every entry here.
  { id:'drive-thru', label:'Drive thru',  icon:'drivethru',  desc:'Handed over at the drive thru window, name or car only' },
];

export default function MNewOrder({ onPick, onClose }) {
  const { deviceConfig } = useStore();
  const enabled = deviceConfig?.enabledOrderTypes || ['takeaway','collection','delivery','dine-in'];
  const visible = TYPES.filter(t => enabled.includes(t.id));

  return (
    <MBottomSheet onClose={onClose}>
      <div style={{ fontSize:20, fontWeight:800, color:'var(--t1)', marginBottom:4 }}>Take a new order</div>
      <div style={{ fontSize:12, color:'var(--t3)', marginBottom:18 }}>What kind of order is this?</div>

      <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
        {visible.map(t => (
          <button key={t.id} onClick={() => onPick?.(t.id)} style={{
            padding:'14px 14px', borderRadius:14, border:'1px solid var(--bdr)',
            background:'var(--bg2)', cursor:'pointer', fontFamily:'inherit', textAlign:'left',
            display:'flex', alignItems:'center', gap:14, minHeight:72,
          }}>
            <div style={{ fontSize:30, flexShrink:0, width:48, textAlign:'center', display:'flex', justifyContent:'center', color:'var(--t2)' }}><Icon name={t.icon} size={28} /></div>
            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ fontSize:15, fontWeight:800, color:'var(--t1)' }}>{t.label}</div>
              <div style={{ fontSize:12, color:'var(--t3)', marginTop:2, lineHeight:1.4 }}>{t.desc}</div>
            </div>
            <div style={{ fontSize:20, color:'var(--t4)', flexShrink:0 }}>›</div>
          </button>
        ))}

        {visible.length === 0 && (
          <div style={{ ...Sx.emptyBlock, padding:'24px 8px' }}>
            <div style={{ fontSize:13, color:'var(--t3)' }}>No order types are enabled for this device.</div>
            <div style={{ fontSize:11, color:'var(--t4)', marginTop:6 }}>Update the profile in Back office → Devices → Profiles.</div>
          </div>
        )}
      </div>

      <button onClick={onClose} style={{ ...Sx.btnGhost, marginTop:12 }}>Cancel</button>
    </MBottomSheet>
  );
}
