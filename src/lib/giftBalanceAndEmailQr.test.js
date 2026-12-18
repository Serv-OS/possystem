// src/lib/giftBalanceAndEmailQr.test.js (5.12.321)
// Peter, 18 Dec 2026: "can we add a balance check to the POS" and "Add qr code to the emailed gift card".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { qrTableHtml, giftQrText, giftEmailQrBlock, giftEmailQrFor } from '../../supabase/functions/_shared/giftEmailQr.js';
import { checkGiftBalanceAtTill, giftBalanceWords } from './giftAtTill.js';
import { giftCodeFromScan } from './scanText.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

// Read the squares back out of the email HTML: each row's cells, widths in squares.
function matrixFromHtml(html, cell) {
  const rows = [...html.matchAll(/<tr><td style="[^"]*"><table [^>]*><tr>(.*?)<\/tr><\/table><\/td><\/tr>/g)].map((m) => m[1]);
  return rows.map((r) => {
    const out = [];
    for (const c of r.matchAll(/<td width="(\d+)" height="\d+" bgcolor="(#[0-9a-f]{6})"/g)) {
      const k = Number(c[1]) / cell;
      for (let i = 0; i < k; i++) out.push(c[2] === '#000000' ? 1 : 0);
    }
    return out;
  });
}

test('the email QR code draws exactly the squares of the card code, with a white border', () => {
  const q = QRCode.create('ABCDEFGHJKLMNPQR', { errorCorrectionLevel: 'M' });
  const n = q.modules.size;
  const html = qrTableHtml(q.modules, 5);
  const m = matrixFromHtml(html, 5);
  assert.equal(m.length, n + 4, 'rows: the code and 2 white rows each side');
  for (const row of m) assert.equal(row.length, n + 4, 'every row is the full width');
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    assert.equal(m[y + 2][x + 2], q.modules.data[y * n + x] ? 1 : 0, `square ${x},${y}`);
  }
  assert.ok(m[0].every((v) => v === 0) && m[m.length - 1].every((v) => v === 0), 'white border');
});

test('the email QR code is small enough for Gmail and needs no picture', () => {
  const q = QRCode.create('ABCDEFGHJKLMNPQR', { errorCorrectionLevel: 'M' });
  const block = giftEmailQrBlock(q.modules);
  assert.ok(block.length < 40000, `about ${Math.round(block.length / 1000)} KB`);
  assert.doesNotMatch(block, /<img|<svg|data:/, 'no picture to block or strip');
  assert.match(block, /Show this at the counter to be scanned/);
  assert.equal(giftEmailQrBlock(null), '');
  assert.equal(qrTableHtml({ size: 3, data: [1] }), '', 'bad squares draw nothing');
});

test('the QR holds the 16 characters the POS scanner reads', () => {
  assert.equal(giftQrText('ABCD EFGH JKLM NPQR'), 'ABCDEFGHJKLMNPQR');
  assert.equal(giftQrText('abcd-efgh-jklm-npqr'), 'ABCDEFGHJKLMNPQR');
  assert.equal(giftQrText('SHORT'), '');
  assert.equal(giftCodeFromScan(giftQrText('ABCD EFGH JKLM NPQR')), 'ABCD-EFGH-JKLM-NPQR');
});

test('a QR code that cannot be made never stops the email', async () => {
  // Under node the Deno only npm: address cannot load: exactly the failure the guard is for.
  assert.equal(await giftEmailQrFor('ABCDEFGHJKLMNPQR'), '');
  assert.equal(await giftEmailQrFor(''), '');
});

test('both gift card emails carry the QR code', () => {
  for (const f of ['supabase/functions/gift-fulfill/index.ts', 'supabase/functions/gift-resend/index.ts']) {
    const src = read(f);
    assert.match(src, /import \{ giftEmailQrFor \} from '\.\.\/_shared\/giftEmailQr\.js'/, f);
    assert.match(src, /Present this code when ordering<\/div>\s*\$\{opts\.qrHtml \|\| ''\}/, `${f}: under the code`);
    assert.match(src, /qrHtml: await giftEmailQrFor\((normalized|resendCode)\)/, `${f}: made from the real code`);
  }
  assert.doesNotMatch(read('supabase/functions/_shared/giftEmailQr.js'), /^import .*qrcode/m, 'the package is not loaded at the top: a failure cannot stop the function');
});

const card = { ok: true, status: 'active', balance: 1250, initial_amount: 2500, code_last4: 'NPQR', expires_at: '2027-12-31T00:00:00Z' };
const fmt = (m) => `$${(m / 100).toFixed(2)}`;
const NOW = Date.parse('2026-12-18T12:00:00Z');

test('the balance words staff read out', () => {
  const w = giftBalanceWords(card, fmt, NOW);
  assert.equal(w.amount, '$12.50');
  assert.equal(w.usable, true);
  assert.deepEqual(w.lines, ['Card ending NPQR', 'Use by 2027-12-31', 'Loaded with $25.00 at first']);
  assert.match(giftBalanceWords({ ...card, status: 'voided' }, fmt, NOW).lines.join(' '), /voided/);
  assert.equal(giftBalanceWords({ ...card, status: 'voided' }, fmt, NOW).usable, false);
  assert.match(giftBalanceWords({ ...card, expires_at: '2026-01-01' }, fmt, NOW).lines.join(' '), /expired/);
  // The exact moment, not the date: a card that ran out an hour ago is expired, one with an hour left is not.
  assert.equal(giftBalanceWords({ ...card, expires_at: '2026-12-18T11:00:00Z' }, fmt, NOW).usable, false);
  assert.equal(giftBalanceWords({ ...card, expires_at: '2026-12-18T13:00:00Z' }, fmt, NOW).usable, true);
  assert.match(giftBalanceWords({ ...card, balance: 0, status: 'redeemed' }, fmt, NOW).lines.join(' '), /Nothing left/);
  assert.match(giftBalanceWords({ ...card, status: 'blank', balance: 0 }, fmt, NOW).lines.join(' '), /not been loaded/);
  assert.equal(giftBalanceWords({ ...card, balance: -5 }, fmt, NOW).amount, '$0.00');
});

test('the balance check only reads: gift-lookup with the 16 characters', async () => {
  let call = null;
  const fetchImpl = async (url, init) => { call = { url, body: JSON.parse(init.body), auth: init.headers.authorization }; return { ok: true, status: 200, json: async () => card }; };
  const r = await checkGiftBalanceAtTill({ code: 'abcd-efgh-jklm-npqr', locationId: 'loc-1' }, { functionsUrl: 'https://x/functions/v1', token: 't', fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.balance, 1250);
  assert.equal(r.status, 'active', 'the card status, not the web reply number (found in the browser test)');
  assert.equal(giftBalanceWords(r, fmt, NOW).usable, true);
  assert.equal(call.url, 'https://x/functions/v1/gift-lookup');
  assert.deepEqual(call.body, { code: 'ABCDEFGHJKLMNPQR', location_id: 'loc-1' });
  assert.equal(call.auth, 'Bearer t');
  const bad = await checkGiftBalanceAtTill({ code: 'ABC' }, { functionsUrl: 'https://x', token: 't', fetchImpl });
  assert.equal(bad.ok, false);
  const nf = await checkGiftBalanceAtTill({ code: 'ABCDEFGHJKLMNPQR' }, { functionsUrl: 'https://x', token: 't', fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({ error: 'Card not found' }) }) });
  assert.equal(nf.ok, false);
  assert.equal(nf.status, 404);
});

test('the balance check is on the POS: the Gift card window, a scan, and the scanner in the window', () => {
  const modal = read('src/components/GiftBalanceModal.jsx');
  assert.match(modal, /useScanBurst\(/, 'a scan is heard with the window open');
  assert.match(modal, /checkGiftBalanceAtTill\(/, 'read only lookup');
  assert.doesNotMatch(modal, /gift-redeem|gift-load|gift-issue/, 'never moves money');
  assert.match(read('src/surfaces/POSSurface.jsx'), /data-testid="gift-check-balance"[\s\S]{0,200}openGiftBalance\(''\)/, 'the Gift card window has Check a card\'s balance');
  const app = read('src/App.jsx');
  assert.match(app, /<GiftBalanceHost \/>/, 'drawn over every POS screen');
  assert.match(read('src/store/index.js'), /openGiftBalance: \(code = ''\) =>/);
});

test('review fixes: never behind another window, a second scan replaces, the real reason, every way in', () => {
  const app = read('src/App.jsx');
  assert.match(app, /document\.querySelector\('\.modal-back'\)\) showToast\?\.\('That is a gift card/, 'a scan with a payment or box open does not open a hidden balance');
  assert.match(app, /<MPOSSurface \/><GiftBalanceHost \/>/, 'MPOS draws the balance window');
  const modal = read('src/components/GiftBalanceModal.jsx');
  assert.match(modal, /zIndex: 600/, 'drawn over every other window');
  assert.match(modal, /inputRef\.current\?\.select\(\)/, 'the next card replaces the old code');
  assert.match(modal, /\/card not found\/i\.test\(r\.error/, 'a company without gift cards is told so');
  assert.match(read('src/surfaces/POSSurface.jsx'), /data-testid="drawer-gift-balance"[\s\S]{0,120}openGiftBalance\(''\)/, 'the POS cash menu, for when the Gift button is hidden');
  assert.match(read('src/surfaces/mpos/MHome.jsx'), /data-testid="mpos-gift-balance"[\s\S]{0,80}openGiftBalance\(''\)/, 'MPOS home');
  assert.match(read('supabase/functions/_shared/giftEmailQr.js'), /mso-line-height-rule:exactly/, 'Outlook keeps the squares square');
});
