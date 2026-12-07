// src/lib/print/printerRegistrySync.js
//
// 5.12.226 (Device doctor): a printer's NEW ADDRESS reaches the POS straight away.
//
// The POS prints from its own copy of the printer list (localStorage 'rpos-printers'), read from
// public.printers when the app loads and replaced by a Push to POS. PrintOrchestrator sends to
// `printer.address || job.printer_ip`, so the copy's address wins. When a manager says Yes to "Kitchen
// printer moved from 10.0.0.104 to 10.0.0.112", the server changes printers.ip; without this the
// POS would keep printing to the old address until it was restarted. lib/realtime.js listens for
// UPDATEs on public.printers (already in the realtime publication) and hands each row here.
//
// PURE: only the address and port of a printer this device already has are changed. A printer it
// does not know is not added (a Push to POS or the next load does that), nothing else is touched.

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const isIPv4 = (ip) => { const m = IPV4.exec(String(ip || '').trim()); return !!m && m.slice(1).every((n) => Number(n) <= 255); };

/**
 * @param {object[]} list  the device's printer list (rpos-printers)
 * @param {object} row     a public.printers row from realtime
 * @param {string} locationId  this device's venue
 * @returns {object[] | null}  the new list, or null when nothing changes
 */
export function applyPrinterRow(list, row, locationId) {
  if (!Array.isArray(list) || !row?.id) return null;
  if (locationId && row.location_id && String(row.location_id) !== String(locationId)) return null;
  if (!isIPv4(row.ip)) return null;
  const port = Number(row.port) > 0 ? Number(row.port) : 9100;
  let changed = false;
  const next = list.map((p) => {
    if (!p || p.id !== row.id) return p;
    if (p.address === row.ip && (Number(p.port) || 9100) === port) return p;
    changed = true;
    return { ...p, address: row.ip, port };
  });
  return changed ? next : null;
}
