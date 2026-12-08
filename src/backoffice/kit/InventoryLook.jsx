// src/backoffice/kit/InventoryLook.jsx
//
// v5.12.247: the Inventory pages in the new look. The wrapper fills the whole page (bo-workspace:
// no width cap, the page owns its padding), brings the kit CSS, and turns on the new look for the
// shared Multi site menu and stock pieces inside it. Pages outside it look exactly as before.

import { SV_CSS } from './svKit';
import { SvLookProvider } from './svLook';

export default function InventoryLook({ children }) {
  return (
    <div className="sv bo-workspace" data-sv-look="inventory" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <style>{SV_CSS}</style>
      <SvLookProvider>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{children}</div>
      </SvLookProvider>
    </div>
  );
}
