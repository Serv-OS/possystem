// src/surfaces/foodhall/hallStyle.js
//
// FOOD HALL screens (5.12.330): the look Peter approved in the mockup (19 Dec 2026). A dark hall
// bar, the hall's own brand colour as the accent (brass when it has none), each kitchen in its
// own brand colour. Archivo for names, Instrument Sans for everything else.

const FONT_HREF = 'https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100..125,600..900&family=Instrument+Sans:wght@400..700&display=swap';

/** Loads the two hall fonts once. The page still reads well in the system font if this fails. */
export function loadHallFonts() {
  if (typeof document === 'undefined' || document.getElementById('fh-fonts')) return;
  const link = document.createElement('link');
  link.id = 'fh-fonts';
  link.rel = 'stylesheet';
  link.href = FONT_HREF;
  document.head.appendChild(link);
}

export const HALL = {
  bar: '#1d2125', bar2: '#2a3036', brass: '#c8923a', ground: '#eef0ee', card: '#ffffff',
  ink: '#15181b', ink2: '#4a525a', ink3: '#6f7881', line: '#dfe3e1',
  ok: '#1f8a4c', okBg: '#e3f4ea', shut: '#8a8f94', shutBg: '#eceeee', bad: '#b3261e',
  display: '"Archivo","Arial Narrow",system-ui,sans-serif',
  body: '"Instrument Sans",system-ui,-apple-system,"Segoe UI",sans-serif',
};

/** The hall page's own small style sheet (classes start fh-). */
export const HALL_CSS = `
.fh{position:fixed;inset:0;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;font-family:${HALL.body};color:${HALL.ink};background:${HALL.ground};-webkit-font-smoothing:antialiased}
.fh *{box-sizing:border-box}
:where(.fh) button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0}
.fh button:focus-visible,.fh input:focus-visible{outline:3px solid var(--fh-acc);outline-offset:2px}
.fh-bar{background:${HALL.bar};color:#fff;padding:18px 16px 16px;position:relative;overflow:hidden}
.fh-bar:after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(115deg,rgba(255,255,255,.035) 0 2px,transparent 2px 14px);pointer-events:none}
.fh-in,.fh-home{max-width:1100px;margin-left:auto;margin-right:auto;position:relative;z-index:1}
.fh-in .fh-howto,.fh-in .fh-tline{max-width:560px}
.fh-row{display:flex;align-items:center;gap:12px;position:relative;z-index:1}
.fh-mark{width:44px;height:44px;border-radius:10px;background:var(--fh-acc);color:var(--fh-acc-ink);display:grid;place-items:center;font-family:${HALL.display};font-weight:900;font-size:17px;overflow:hidden;flex:none}
.fh-mark img{width:100%;height:100%;object-fit:cover}
.fh-name{font-family:${HALL.display};font-stretch:120%;font-weight:850;font-size:22px;line-height:1.05}
.fh-sub{font-size:14px;color:#b9c0c6;margin-top:4px}
.fh-howto{position:relative;z-index:1;margin-top:14px;display:flex;background:${HALL.bar2};border-radius:14px;padding:4px;gap:4px}
.fh-howto button{flex:1;min-height:46px;border-radius:11px;font-weight:600;font-size:15.5px;color:#c9cfd4;display:flex;align-items:center;justify-content:center;gap:8px}
.fh-howto button[aria-pressed="true"]{background:#fff;color:${HALL.ink}}
.fh-howto.one button{cursor:default}
.fh-tline{position:relative;z-index:1;margin-top:10px;font-size:14px;color:#b9c0c6;display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:32px}
.fh-tline b{color:#fff;font-weight:600}
.fh-tline button{color:var(--fh-acc);font-weight:700;font-size:14px;min-height:36px;padding:0 4px}
.fh-search{margin:16px 16px 0;display:flex;align-items:center;gap:10px;background:#fff;border:1px solid ${HALL.line};border-radius:14px;padding:0 14px;min-height:50px}
.fh-search:focus-within{outline:3px solid var(--fh-acc);outline-offset:1px}
.fh .fh-search input:focus-visible{outline:0}
.fh-search input::-webkit-search-cancel-button{display:none}
.fh-search input{border:0;outline:0;font:inherit;font-size:17px;flex:1;background:none;color:${HALL.ink};min-width:0}
.fh-search button{color:${HALL.ink3};font-size:14px;font-weight:600;min-height:40px}
.fh-chips{display:flex;gap:8px;overflow-x:auto;padding:12px 16px 4px;scrollbar-width:none}
.fh-chips::-webkit-scrollbar{display:none}
.fh-chip{flex:none;min-height:40px;padding:0 15px;border-radius:999px;border:1px solid ${HALL.line};background:#fff;font-size:15px;font-weight:600;color:${HALL.ink2}}
.fh-chip[aria-pressed="true"]{background:${HALL.ink};border-color:${HALL.ink};color:#fff}
.fh-sect{display:flex;justify-content:space-between;align-items:baseline;padding:16px 16px 10px;gap:8px}
.fh-sect h2{font-family:${HALL.display};font-weight:800;font-size:19px;margin:0;white-space:nowrap}
.fh-sect span{font-size:14px;color:${HALL.ink3};text-align:right}
.fh-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px;padding:0 16px 130px;max-width:1100px}
.fh-tile{background:${HALL.card};border-radius:18px;overflow:hidden;text-align:left;display:flex;flex-direction:column;box-shadow:0 1px 0 ${HALL.line},0 6px 16px -12px rgba(0,0,0,.25);transition:transform .15s ease}
.fh-tile:active{transform:scale(.98)}
.fh-cover{height:100px;position:relative;display:flex;align-items:flex-end;padding:10px;background-size:cover;background-position:center}
.fh-pat{position:absolute;inset:0;opacity:.18;background:repeating-linear-gradient(135deg,rgba(255,255,255,.9) 0 3px,transparent 3px 16px)}
.fh-logo{width:48px;height:48px;border-radius:12px;display:grid;place-items:center;font-family:${HALL.display};font-weight:900;font-size:16px;position:relative;z-index:1;box-shadow:0 0 0 3px rgba(255,255,255,.95);overflow:hidden;flex:none;background:#fff}
.fh-logo img{width:100%;height:100%;object-fit:contain;padding:2px}
.fh-status{position:absolute;top:9px;right:9px;z-index:1;font-size:12.5px;font-weight:700;padding:4px 9px;border-radius:999px;display:flex;align-items:center;gap:5px}
.fh-status.open{background:${HALL.okBg};color:${HALL.ok}}
.fh-status.open:before{content:"";width:7px;height:7px;border-radius:50%;background:${HALL.ok}}
.fh-status.shut{background:rgba(255,255,255,.94);color:#444}
.fh-incart{position:absolute;top:9px;left:9px;z-index:1;background:${HALL.ink};color:#fff;font-size:12.5px;font-weight:700;min-width:26px;height:26px;padding:0 7px;border-radius:999px;display:grid;place-items:center}
.fh-tbody{padding:10px 12px 13px;display:flex;flex-direction:column;gap:3px;flex:1}
.fh-tname{font-weight:700;font-size:16.5px;line-height:1.2}
.fh-tdesc{font-size:14px;color:${HALL.ink2};line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.fh-tmeta{font-size:13px;color:${HALL.ink3};margin-top:auto;padding-top:6px}
.fh-tile.closed .fh-cover{filter:grayscale(1) brightness(1.05)}
.fh-tile.closed .fh-tname,.fh-tile.closed .fh-tdesc{color:${HALL.shut}}
.fh-res{background:#fff;border-radius:14px;padding:12px 14px;display:flex;gap:12px;align-items:center;text-align:left;width:100%}
.fh-res .fh-logo{width:38px;height:38px;font-size:12.5px;box-shadow:none;border-radius:9px}
.fh-res b{display:block;font-size:16px}
.fh-res small{font-size:13.5px;color:${HALL.ink3}}
.fh-res .pr{margin-left:auto;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}
.fh-ktop{position:fixed;top:0;left:0;right:0;z-index:45;height:64px;background:#fff;border-bottom:1px solid ${HALL.line};padding:0 8px 0 4px;display:flex;align-items:center;gap:6px}
.fh-back{display:flex;align-items:center;gap:2px;min-height:48px;padding:0 10px 0 6px;font-weight:700;font-size:16px;border-radius:12px;flex:none;color:${HALL.ink}}
.fh-strip{display:flex;gap:10px;overflow-x:auto;scrollbar-width:none;padding:6px 6px;flex:1;align-items:center}
.fh-strip::-webkit-scrollbar{display:none}
.fh-strip button{flex:none;width:42px;height:42px;border-radius:11px;display:grid;place-items:center;font-family:${HALL.display};font-weight:900;font-size:13px;position:relative;opacity:.55;transition:opacity .15s;overflow:visible}
.fh-strip .fh-logo{box-shadow:none;border-radius:11px}
.fh-strip button[aria-current="true"]{opacity:1;box-shadow:0 0 0 2px #fff,0 0 0 4px ${HALL.ink}}
.fh-strip button.shut{filter:grayscale(1)}
.fh-strip .n{position:absolute;top:-6px;right:-6px;background:${HALL.ink};color:#fff;font-family:${HALL.body};font-size:11px;min-width:19px;height:19px;border-radius:999px;display:grid;place-items:center;padding:0 4px;box-shadow:0 0 0 2px #fff}
.fh-bbar{position:fixed;left:12px;right:12px;bottom:calc(14px + env(safe-area-inset-bottom));z-index:60;max-width:560px;margin:0 auto}
.fh-bbar button{width:100%;min-height:60px;border-radius:18px;background:var(--fh-acc);color:var(--fh-acc-ink);display:flex;align-items:center;padding:0 18px;gap:12px;box-shadow:0 12px 24px -10px rgba(0,0,0,.45);font-weight:700}
.fh-bbar .count{background:var(--fh-acc-ink);color:var(--fh-acc);min-width:30px;height:30px;border-radius:9px;display:grid;place-items:center;font-size:14.5px}
.fh-bbar .lbl{flex:1;text-align:left;font-size:16.5px;line-height:1.15}
.fh-bbar .lbl small{display:block;font-weight:600;font-size:13px;opacity:.8}
.fh-bbar .tot{font-size:17px;font-variant-numeric:tabular-nums}
.fh-page{max-width:560px;margin:0 auto;padding:0 0 150px}
.fh-ptop{position:sticky;top:0;z-index:5;padding:14px 16px 12px;display:flex;align-items:center;gap:8px;background:#fff;border-bottom:1px solid ${HALL.line}}
.fh-ptop h2{font-family:${HALL.display};font-weight:850;font-size:22px;flex:1;margin:0}
.fh-pbody{padding:14px 16px;display:flex;flex-direction:column;gap:12px}
.fh-kbox{background:#fff;border-radius:18px;overflow:hidden}
.fh-khead{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid ${HALL.line}}
.fh-khead .fh-logo{width:36px;height:36px;font-size:12px;border-radius:9px;box-shadow:none}
.fh-khead b{flex:1;font-size:16px}
.fh-khead small{font-size:13px;color:${HALL.ink3}}
.fh-kline{display:flex;align-items:center;gap:8px;padding:8px 14px;font-size:16px}
.fh-kline .nm{flex:1;min-width:0}
.fh-kline .nm small{display:block;font-size:13px;color:${HALL.ink3}}
.fh-kline .pp{font-variant-numeric:tabular-nums;white-space:nowrap}
.fh-step{display:flex;align-items:center;border:1px solid ${HALL.line};border-radius:10px;flex:none}
.fh-step button{width:40px;height:40px;display:grid;place-items:center;font-size:19px;font-weight:700}
.fh-step span{min-width:18px;text-align:center;font-weight:700;font-variant-numeric:tabular-nums}
.fh-addmore{min-height:52px;border-radius:14px;border:1.5px dashed #b9c0c4;font-weight:700;font-size:16px;color:${HALL.ink2}}
.fh-card{background:#fff;border-radius:18px;padding:14px}
.fh-card h3{font-size:13.5px;text-transform:uppercase;letter-spacing:.06em;color:${HALL.ink3};font-weight:700;margin:0 0 10px}
.fh-opt{display:flex;align-items:center;gap:12px;min-height:60px;border:1.5px solid ${HALL.line};border-radius:14px;padding:6px 14px;width:100%;text-align:left;margin-bottom:8px}
.fh-opt[aria-pressed="true"]{border-color:${HALL.ink};background:#f6f7f6}
.fh-opt .rad{width:22px;height:22px;border-radius:50%;border:2px solid #b3babe;flex:none;display:grid;place-items:center}
.fh-opt[aria-pressed="true"] .rad{border-color:${HALL.ink}}
.fh-opt[aria-pressed="true"] .rad:after{content:"";width:11px;height:11px;border-radius:50%;background:${HALL.ink}}
.fh-opt b{display:block;font-size:16px}
.fh-opt small{font-size:13.5px;color:${HALL.ink3}}
.fh-field{display:flex;flex-direction:column;gap:4px;margin-top:10px}
.fh-field label{font-size:13.5px;color:${HALL.ink3};font-weight:600}
.fh-field input{min-height:50px;border:1.5px solid ${HALL.line};border-radius:12px;padding:0 12px;font:inherit;font-size:17px;background:#fff;color:${HALL.ink};width:100%}
.fh-sum{display:flex;justify-content:space-between;font-size:15.5px;padding:4px 0;font-variant-numeric:tabular-nums}
.fh-sum.tot{font-weight:800;font-size:19px;border-top:1px solid ${HALL.line};margin-top:6px;padding-top:10px}
.fh-pay{width:100%;min-height:58px;border-radius:16px;background:${HALL.ink};color:#fff;font-weight:800;font-size:17px}
.fh-pay[disabled]{opacity:.5}
.fh-note{font-size:14px;color:${HALL.ink2};line-height:1.45}
.fh-err{color:${HALL.bad};font-size:15px;line-height:1.4}
.fh-ghost{min-height:48px;border-radius:12px;border:1px solid #c9ced1;font-weight:700;padding:0 16px;background:#fff}
.fh-sheetbg{position:fixed;inset:0;z-index:90;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center}
.fh-sheet{background:#fff;width:100%;max-width:560px;border-radius:20px 20px 0 0;padding:20px 18px calc(20px + env(safe-area-inset-bottom))}
.fh-sheet h3{font-family:${HALL.display};font-weight:850;font-size:21px;margin:0 0 6px}
.fh-track{background:#fff;border-radius:18px;padding:14px}
.fh-steps{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:12px}
.fh-steps i{display:block;height:6px;border-radius:3px;background:#e3e6e4}
.fh-steps i.done{background:${HALL.ok}}
.fh-steps i.now{background:${HALL.ok};animation:fhpulse 1.4s ease-in-out infinite}
.fh-steplbl{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:6px;font-size:12px;color:${HALL.ink3}}
.fh-steplbl span.on{color:${HALL.ink};font-weight:700}
@keyframes fhpulse{0%,100%{opacity:1}50%{opacity:.45}}
@media (prefers-reduced-motion:reduce){.fh-steps i.now{animation:none}.fh-tile{transition:none}}
@media (min-width:700px){.fh-cover{height:120px}.fh-grid{padding-left:24px;padding-right:24px}}
`;
