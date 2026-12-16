// Deno twin of src/lib/collectionLabel.js. Keep the two in step.
import { clockShort, dayShort, hhmmText } from './venueDates.js';

function ymd(d: Date, tz: string) { return d.toLocaleDateString('en-CA', { timeZone: tz }); }
// venue (5.12.310): the venue's currency. A US venue's guest reads '4:30 PM' and 'Sat Dec 19, 9:30 AM';
// any other venue, or none, reads exactly what it did.
export function collectionLabel(source: unknown, tz = 'Europe/London', now = new Date(), venue: string | null = null): string {
  const s = String(source ?? '').trim();
  if (!s) return '';
  if (/^\d{1,2}:\d{2}$/.test(s)) return hhmmText(s, venue as string);
  const inst = new Date(s);
  if (Number.isNaN(inst.getTime())) return s;
  const clock = clockShort(inst, tz, venue as string);
  const that = ymd(inst, tz);
  if (that === ymd(now, tz)) return clock;
  if (that === ymd(new Date(now.getTime() + 86400000), tz)) return `Tomorrow ${clock}`;
  return `${dayShort(inst, venue as string, tz)}, ${clock}`;
}
