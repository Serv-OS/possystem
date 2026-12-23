// 5.12.239: the Back Office Overview page in the new look (Design Language v1, page 2 of the revamp).
// Words and colours for the page live here so tests can check them without React.

/** POS online tile: green when every POS is on, red when any is off, grey when none are set up. */
export function posTone(online, total) {
  if (!total) return { tone: 'quiet', words: 'No POS set up yet' };
  if (online >= total) return { tone: 'good', words: total === 1 ? 'It is on' : `All ${total} are on` };
  const off = total - online;
  return { tone: 'bad', words: `${off} ${off === 1 ? 'is' : 'are'} off` };
}

/** "12 sales" / "1 sale" / "No sales yet". */
export function salesWords(n) {
  if (!n) return 'No sales yet';
  return `${n} sale${n === 1 ? '' : 's'}`;
}

export const OV_CSS = `
.ov{font-size:17px;line-height:1.5;color:var(--t1);padding-bottom:48px!important}
.ov h1,.ov h2,.ov h3{margin:0;text-wrap:balance}
.ov-hello{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:24px;align-items:center;padding:26px 28px;border-radius:20px;border:1px solid var(--bdr);
  background:radial-gradient(120% 140% at 0% 0%,var(--grn-d),transparent 60%),var(--bg2);margin-bottom:20px}
@media (max-width:760px){.ov-hello{grid-template-columns:1fr}}
.ov-where{font-family:var(--font-mono);font-size:15px;letter-spacing:.06em;color:var(--grn)}
.ov-h1{margin:8px 0 6px!important;font-size:clamp(28px,3.2vw,38px);line-height:1.12;letter-spacing:-.02em;font-weight:700}
.ov-sub{margin:0;font-size:18px;color:var(--t2)}
.ov-b{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 22px;border-radius:12px;font:inherit;font-size:17px;font-weight:700;
  border:2px solid var(--bdr2);background:var(--bg);color:var(--t1);cursor:pointer;box-shadow:0 2px 0 rgba(0,0,0,.08);transition:transform .08s ease,border-color .15s}
.ov-b:hover{border-color:var(--t2)} .ov-b:active{transform:translateY(1px)}
.ov-b:focus-visible,.ov-link:focus-visible,.ov-go:focus-visible{outline:3px solid var(--grn);outline-offset:2px}
.ov-warn{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:16px 20px;border-radius:16px;border:1px solid var(--orn);border-left:6px solid var(--orn);background:rgba(245,166,35,.12);margin-bottom:20px;font-size:17px}
.ov-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:24px}
@media (max-width:1100px){.ov-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:520px){.ov-kpis{grid-template-columns:1fr}}
.ov-kpi{background:var(--bg2);border:1px solid var(--bdr);border-radius:18px;padding:18px 20px;display:grid;gap:4px;align-content:start}
.ov-kpi-l{font-size:16px;font-weight:600;color:var(--t2)}
.ov-kpi-v{font-family:var(--font-mono);font-size:34px;line-height:1.15;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.ov-kpi-s{font-size:15px;color:var(--t3)}
.ov-good{border-left:6px solid var(--grn)} .ov-good .ov-kpi-s{color:var(--grn);font-weight:700}
.ov-bad{border:2px solid var(--red)} .ov-bad .ov-kpi-s{color:var(--red);font-weight:700}
.ov-cols{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(340px,1fr);gap:28px;align-items:start}
@media (max-width:1100px){.ov-cols{grid-template-columns:1fr}}
.ov-main,.ov-side{display:grid;gap:16px;min-width:0;align-content:start}
.ov-h2{font-size:21px;font-weight:700}
.ov-snaps{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
@media (max-width:760px){.ov-snaps{grid-template-columns:1fr}}
.ov-card{background:var(--bg2);border:1px solid var(--bdr);border-radius:18px;padding:18px 20px;display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-content:start;min-width:0}
.ov-card-h{display:flex;justify-content:space-between;align-items:center;gap:10px;min-height:48px;margin:-6px 0 -4px}
.ov-card-h h3{font-size:19px;font-weight:700}
.ov-link{min-height:48px;padding:0 6px;background:none;border:none;font:inherit;font-size:16px;font-weight:700;color:var(--grn);cursor:pointer;text-decoration:underline;text-underline-offset:4px}
.ov-row{display:grid;grid-template-columns:minmax(0,1fr);gap:5px;min-width:0}
.ov-row-t{display:flex;justify-content:space-between;gap:10px;font-size:16px;min-width:0}
.ov-row-t span{color:var(--t2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.ov-row-t b{font-family:var(--font-mono);font-variant-numeric:tabular-nums;flex-shrink:0}
.ov-bar{height:8px;border-radius:4px;background:var(--bg3);overflow:hidden}
.ov-bar i{display:block;height:100%;border-radius:4px}
.ov-off{opacity:.5}
.ov-empty{font-size:16px;color:var(--t3)}
.ov-money{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:14px}
.ov-money b{display:block;font-family:var(--font-mono);font-size:26px;font-weight:700;font-variant-numeric:tabular-nums}
.ov-money span{font-size:15px;color:var(--t3)}
.ov-go{display:flex;align-items:center;gap:14px;width:100%;min-height:64px;padding:10px 14px;border-radius:14px;border:1px solid var(--bdr);background:var(--bg2);
  text-align:left;font:inherit;color:var(--t1);cursor:pointer;transition:border-color .15s,transform .08s}
.ov-go:hover{border-color:var(--t2)} .ov-go:active{transform:translateY(1px)}
.ov-go-i{width:44px;height:44px;border-radius:12px;flex-shrink:0;display:grid;place-items:center;background:var(--bg3);color:var(--t2)}
.ov-go b{display:block;font-size:17px;font-weight:700}
.ov-go small{display:block;font-size:15px;color:var(--t3)}
.ov-go-list{display:grid;gap:10px}
@media (max-width:1100px) and (min-width:760px){.ov-go-list{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (prefers-reduced-motion:reduce){.ov-b,.ov-go{transition:none}}
`;
