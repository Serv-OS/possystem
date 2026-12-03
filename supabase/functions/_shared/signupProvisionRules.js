// _shared/signupProvisionRules.js: website self serve sign up, the ServOS side (stage 2, 3 Dec 2026).
//
// The CRM takes the order and the payment, then asks ServOS (signup-provision, shared secret
// CRM_BILLING_SECRET) to create the account: the company, each site with its SV code, each site's
// plan, US tax rates, the owner login and the Platform mirror. Or to add sites to a company that
// already uses ServOS. These are the pure rules; node tests load them and the edge function
// imports them under Deno.

export const MAX_SITES = 20;
export const PLANS = ['starter', 'growth', 'scale'];
const CURRENCIES = ['GBP', 'USD', 'EUR'];

// Control characters (new lines, tabs) become spaces: a name is one line.
const text = (v, max = 200) => [...String(v ?? '')].map((c) => (c.charCodeAt(0) < 32 ? ' ' : c)).join('').trim().slice(0, max);
const email = (v) => text(v, 254).toLowerCase();
export const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || ''));
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

/** The organisation slug, the way the admin screens make one. */
export function slugify(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'company';
}

/** A site's time zone: what the CRM sent, else the region's default. A US site must say which. */
export function siteTimezone(currency, tz) {
  const t = text(tz, 64);
  if (t) return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(t) ? t : null;
  if (currency === 'USD') return null;
  return currency === 'EUR' ? 'Europe/Dublin' : 'Europe/London';
}

/**
 * US sales tax rows for a new site (the same rows as TaxManager's "Seed US rates", src/lib/tax.js
 * usSeedRates). null when no rate was sent: the owner then sets it in Back Office, Tax.
 */
export function usTaxRows(ratePct, name) {
  if (ratePct === '' || ratePct == null) return null;
  const pct = Number(String(ratePct).replace(/%$/, '').trim());
  if (!Number.isFinite(pct) || pct < 0 || pct > 20) return null;
  const rate = Math.round(pct * 10000) / 1000000;
  return [
    { name: text(name, 60) || 'Sales tax', code: 'US_SALES', rate, type: 'exclusive', applies_to: ['all'], is_default: true, active: true },
    { name: 'Tax Exempt', code: 'EXEMPT', rate: 0, type: 'exclusive', applies_to: ['all'], is_default: false, active: true },
  ];
}

/**
 * Check and tidy what the CRM sent. Returns { ok: true, input } or { ok: false, error }.
 * Body: {
 *   request_id,                          the CRM's sign up id: the same id twice never makes two accounts
 *   org: { id } | { name },              an existing ServOS company, or a new one
 *   owner: { email, full_name },
 *   sites: [{ key, name, address, currency, timezone, plan, monthly_fee, us_tax_rate, us_tax_name }]
 * }
 */
export function validateSignup(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Send a JSON body.' };
  const requestId = text(body.request_id, 80);
  if (!/^[A-Za-z0-9_.:-]{6,80}$/.test(requestId)) return { ok: false, error: 'request_id is missing or not valid.' };

  const org = body.org || {};
  const orgId = text(org.id, 40);
  if (orgId && !isUuid(orgId)) return { ok: false, error: 'org.id is not a valid id.' };
  const orgName = text(org.name, 120);
  if (!orgId && !orgName) return { ok: false, error: 'Send org.id (existing company) or org.name (new company).' };

  const owner = body.owner || {};
  const ownerEmail = email(owner.email);
  if (!isEmail(ownerEmail)) return { ok: false, error: 'owner.email is not a valid email.' };
  const fullName = text(owner.full_name, 120);

  const raw = Array.isArray(body.sites) ? body.sites : [];
  if (!raw.length) return { ok: false, error: 'Send at least one site.' };
  if (raw.length > MAX_SITES) return { ok: false, error: `At most ${MAX_SITES} sites in one sign up.` };
  const sites = [];
  const keys = new Set();
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i] || {};
    const n = i + 1;
    const key = text(s.key, 40) || `site${n}`;
    if (keys.has(key)) return { ok: false, error: `Site ${n}: key "${key}" is used twice.` };
    keys.add(key);
    const name = text(s.name, 120);
    if (!name) return { ok: false, error: `Site ${n}: name is missing.` };
    const currency = text(s.currency, 3).toUpperCase() || 'GBP';
    if (!CURRENCIES.includes(currency)) return { ok: false, error: `Site ${n}: currency must be GBP, USD or EUR.` };
    const timezone = siteTimezone(currency, s.timezone);
    if (!timezone) return { ok: false, error: `Site ${n}: send the time zone (for example America/Denver).` };
    const plan = text(s.plan, 20).toLowerCase();
    if (!PLANS.includes(plan)) return { ok: false, error: `Site ${n}: plan must be starter, growth or scale.` };
    const fee = s.monthly_fee === '' || s.monthly_fee == null ? NaN : Number(s.monthly_fee);
    if (!Number.isFinite(fee) || fee < 0 || fee > 100000) return { ok: false, error: `Site ${n}: monthly_fee is missing or not valid.` };
    let taxRows = null;
    if (currency === 'USD' && s.us_tax_rate != null && s.us_tax_rate !== '') {
      taxRows = usTaxRows(s.us_tax_rate, s.us_tax_name);
      if (!taxRows) return { ok: false, error: `Site ${n}: us_tax_rate must be a percent from 0 to 20.` };
    }
    sites.push({ key, name, address: text(s.address, 300) || null, currency, timezone, plan, monthly_fee: Math.round(fee * 100) / 100, taxRows });
  }
  return { ok: true, input: { requestId, orgId: orgId || null, orgName, ownerEmail, fullName, sites } };
}

/**
 * May this login own the new account?
 *   profile  the login's user_profiles row, or null (no login yet, or no profile)
 *   orgId    the company the sign up is for (existing company), or the one this sign up made
 * Returns { ok: true } or { ok: false, status, error } in words the CRM can show.
 */
export function ownerFits(profile, orgId, existingCompany) {
  if (existingCompany) {
    if (!profile) return { ok: false, status: 403, error: 'That email has no ServOS login. Sign up as a new business instead.' };
    if (profile.org_id !== orgId || !['owner', 'super_admin'].includes(profile.role)) {
      return { ok: false, status: 403, error: 'That email is not an owner of this company.' };
    }
    return { ok: true };
  }
  if (profile && profile.org_id && profile.org_id !== orgId) {
    return { ok: false, status: 409, error: 'That email already has a ServOS account. Sign in and add the site to it instead.' };
  }
  return { ok: true };
}

/** The set password email, plain and short. */
export function passwordEmail({ fullName, company, link, siteNames }) {
  const first = String(fullName || '').trim().split(/\s+/)[0] || 'there';
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sites = (siteNames || []).map(esc).join(', ');
  return {
    subject: `Your ServOS account for ${company} is ready`,
    html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#1d2320;max-width:520px">
<p>Hi ${esc(first)},</p>
<p>Your ServOS account for <b>${esc(company)}</b> is ready${sites ? ` with ${sites}` : ''}.</p>
<p>Set your password to open Back Office:</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#1d2320;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Set my password</a></p>
<p style="color:#5b625e;font-size:14px">The link works once and runs out in 1 hour. If it has run out, use "Forgot password" on the Back Office sign in page.</p>
</div>`,
  };
}
