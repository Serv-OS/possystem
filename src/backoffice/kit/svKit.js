// 5.12.240: the Back Office kit (Design Language v1), taken from the AI Manager and Overview pages.
// One set of sizes and colours for every Back Office page that is rebuilt, batch by batch.
// Back Office only: POS, kiosk, KDS and customer screens never use this.
//
// Rules: body text 17px, nothing under 15px, buttons 48px (56 for the big one),
// red = do now, amber = today, green = fine, violet = AI.

export const SV = {
  text: 17,
  small: 15,
  btn: 48,
  btnLg: 56,
  radius: 18,
};

export const TONES = {
  good: 'var(--grn)',
  warn: 'var(--orn)',
  bad: 'var(--red)',
  ai: 'var(--uv, #7C5CFF)',
  quiet: 'var(--t3)',
};

// Inline style pieces, for pages that build their look with style objects.
export const svCard = { background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 18, padding: '18px 20px', boxSizing: 'border-box' };
export const svBtn = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, padding: '0 20px', borderRadius: 12,
  border: '2px solid var(--bdr2)', background: 'var(--bg)', color: 'var(--t1)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 17, fontWeight: 700,
  boxShadow: '0 2px 0 rgba(0,0,0,.08)', boxSizing: 'border-box', whiteSpace: 'nowrap',
};
export const svBtnGo = { ...svBtn, background: 'var(--grn)', color: '#06130C', borderColor: 'transparent', boxShadow: '0 2px 0 rgba(0,0,0,.18),0 6px 16px rgba(21,194,106,.25)' };
export const svBtnSmall = { ...svBtn, minHeight: 44, padding: '0 14px', fontSize: 15 };
export const svField = {
  width: '100%', minHeight: 48, background: 'var(--bg)', color: 'var(--t1)', border: '2px solid var(--bdr2)', borderRadius: 12, padding: '10px 14px',
  fontSize: 17, outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit',
};
export const svLabel = { display: 'block', fontSize: 15, fontWeight: 600, color: 'var(--t2)', marginBottom: 6 };
export const svTh = { padding: '12px 14px', textAlign: 'left', fontSize: 15, fontWeight: 600, color: 'var(--t3)', borderBottom: '1px solid var(--bdr)', whiteSpace: 'nowrap' };
export const svTd = { padding: '14px', borderBottom: '1px solid var(--bdr)', verticalAlign: 'middle', fontSize: 16, color: 'var(--t1)' };

/** Page wide CSS: the page root carries className "sv bo-wide". */
export const SV_CSS = `
.sv{font-size:17px;line-height:1.5;color:var(--t1)}
.sv h1,.sv h2,.sv h3{margin:0;text-wrap:balance}
.sv button:focus-visible,.sv a:focus-visible,.sv input:focus-visible,.sv select:focus-visible,.sv textarea:focus-visible{outline:3px solid var(--grn);outline-offset:2px}
.sv input,.sv select,.sv textarea{font-size:17px}
/* 5.12.265: Safari draws a plain select at its own small size whatever height it is given (Peter's
   screenshots, 9 Dec 2026). Every select in the new look is drawn by us: 44px, with its own arrow. */
.sv select{-webkit-appearance:none!important;appearance:none!important;min-height:44px;box-sizing:border-box;padding-left:12px;padding-right:36px!important;border-radius:10px;cursor:pointer;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%236b7280' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E")!important;
  background-repeat:no-repeat!important;background-position:right 12px center!important}
.sv select[multiple],.sv select[size]:not([size="1"]){background-image:none!important;padding-right:12px!important;min-height:0}
.sv-hello{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:20px 24px;align-items:center;padding:24px 28px;border-radius:20px;border:1px solid var(--bdr);
  background:radial-gradient(120% 140% at 0% 0%,var(--grn-d),transparent 60%),var(--bg2);margin-bottom:20px}
@media (max-width:900px){.sv-hello{grid-template-columns:1fr}}
.sv-where{font-family:var(--font-mono);font-size:15px;letter-spacing:.06em;color:var(--grn)}
.sv-h1{margin:6px 0 4px!important;font-size:clamp(28px,3vw,36px);line-height:1.15;letter-spacing:-.02em;font-weight:700}
.sv-sub{margin:0;font-size:17px;color:var(--t2);max-width:75ch}
.sv-acts{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.sv-h2{font-size:21px;font-weight:700}
.sv-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.sv-tiles-3{grid-template-columns:repeat(3,minmax(0,1fr))}
@media (max-width:1100px){.sv-tiles,.sv-tiles-3{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:520px){.sv-tiles,.sv-tiles-3{grid-template-columns:1fr}}
.sv-cols{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(340px,1fr);gap:28px;align-items:start}
@media (max-width:1100px){.sv-cols{grid-template-columns:1fr}}
.sv-b:hover,.sv-b-out:hover{border-color:var(--t2)!important}
.sv-b:active{transform:translateY(1px)}
@media (prefers-reduced-motion:reduce){.sv *{transition:none!important}}
.sv-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--bdr);margin:0 0 22px}
.sv-tab{min-height:48px;padding:0 18px;border:none;background:none;cursor:pointer;font-family:inherit;font-size:17px;font-weight:600;color:var(--t3);border-bottom:3px solid transparent;margin-bottom:-1px}
.sv-tab[aria-selected=true]{color:var(--t1);font-weight:700;border-bottom-color:var(--grn)}
.sv-tab:hover{color:var(--t1)}
.sv-form button:not([data-sw]){min-height:44px}
.sv-page{padding:28px 32px 48px;box-sizing:border-box}
@media (max-width:700px){.sv-page{padding:18px 16px 40px}}
/* 5.12.257: report pages. Their own selects and boxes get the 44px size, and a grid table with no gap of its own gets one, so a bigger column name never runs into the next. */
.sv-report select,.sv-report input:not([type=checkbox]):not([type=radio]):not([type=range]){min-height:44px;font-size:16px;box-sizing:border-box}
.sv-report [style*="grid-template-columns"]{column-gap:14px}
/* 5.12.259: a button with no size of its own (the old .btn classes gave 13px) reads at 16px on these pages. */
.sv-report button,.sv-report .btn{font-size:16px}
`;
