// welcomeLink.js: the pure half of the loyalty welcome (v5.9.85), shared by send-welcome (Deno)
// and its node tests.
//
// Peter, 27 Sep 2026 (a real welcome text): "Hi Peter! Welcome to our venue! ... View your
// account:" with nothing after it. send-welcome read online_slug from the OPS locations table,
// where that column does not exist, so the whole read failed: no venue name ("our venue") and no
// portal link. The slug lives on PLATFORM locations (Leeds: coffee-boy-leeds).

/** The portal register link for a venue slug, or '' when there is no slug. */
export function welcomePortalUrl(slug, domain = 'serv-os.app') {
  const s = String(slug || '').trim().toLowerCase();
  if (!s || !/^[a-z0-9-]+$/.test(s)) return '';
  return `https://${s}.${String(domain || 'serv-os.app').trim()}/account/register`;
}

/**
 * A rendered message with an empty link never ends on a dangling "View your account:". A line that
 * is only a label and a colon (after the link was left blank) is dropped, and blank lines are
 * squeezed. A message with the link is returned exactly as it was.
 */
export function dropEmptyLinkLines(text) {
  const lines = String(text ?? '').split('\n');
  const kept = lines.filter((l) => !/^\s*[A-Za-z][^:\n]{0,60}:\s*$/.test(l));
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}

/** The venue name to greet with: the Ops name, else the Platform name, else a neutral phrase. */
export function welcomeVenueName(opsName, platformName) {
  const clean = (v) => String(v || '').replace(/\s+/g, ' ').replace(/\s+-\s+/g, ' ').trim();
  return clean(opsName) || clean(platformName) || 'us';
}

// ── One text part (1 Jan 2027) ─────────────────────────────────────────────────────────────
// 1 Jan 2027, from the Twilio bill: the welcome text was 220 characters, so Twilio billed
// every one as 2 parts (about 900 a month). The default welcome now fits in ONE part: the
// shortest wording that still fits is picked, and the link always stays. A company's own saved
// welcome text is sent exactly as they wrote it.

// The GSM 7 bit alphabet: a text of only these fits 160 characters in one part. Anything else
// (an emoji, most accents) makes the whole text UCS-2, where one part is 70 characters.
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';

/** How many parts Twilio bills a text as. */
export function smsParts(text) {
  const s = String(text ?? '');
  let gsm = 0;
  let isGsm = true;
  for (const ch of s) {
    if (GSM_BASIC.includes(ch)) gsm += 1;
    else if (GSM_EXT.includes(ch)) gsm += 2;
    else { isGsm = false; break; }
  }
  if (isGsm) return gsm <= 160 ? 1 : Math.ceil(gsm / 153);
  const units = [...s].reduce((n, ch) => n + (ch.codePointAt(0) > 0xffff ? 2 : 1), 0);
  return units <= 70 ? 1 : Math.ceil(units / 67);
}

/** The default welcome wording, longest first. {{tags}} match message-types.ts. */
export const WELCOME_SMS_DEFAULT = 'Hi {{customer_name}}, welcome to {{venue_name}} rewards! See your account: {{portal_url}}';

/**
 * The default welcome text in one part. finish() adds anything every text must end with (the US
 * "Reply STOP" line) and is counted too. Tried longest first; the first that fits is sent. If
 * none fits (a very long venue name and link), the shortest is sent: the link is never dropped.
 */
export function fitWelcomeSms({ firstName, venueName, portalUrl, finish = (t) => t }) {
  // A phone types curly quotes (Joe’s); one would make the whole text UCS-2 (70 a part) and lose
  // the venue name. Straight quotes mean the same and keep it at 160.
  const plain = (v) => String(v || '').replace(/[\u2018\u2019\u201A\u2032]/g, "'").replace(/[\u201C\u201D\u201E\u2033]/g, '"').trim();
  const name = plain(firstName) || 'there';
  const venue = plain(venueName);
  const url = String(portalUrl || '').trim();
  // No venue name at all: "welcome to our rewards", never "welcome to us rewards".
  const to = venue ? `${venue} rewards` : 'our rewards';
  const forms = url
    ? [
        `Hi ${name}, welcome to ${to}! See your account: ${url}`,
        `Welcome to ${to}! See your account: ${url}`,
        `Welcome to ${to}: ${url}`,
        `Your rewards account: ${url}`,
      ]
    : [
        `Hi ${name}, welcome to ${to}! You now earn rewards on every order.`,
        `Hi ${name}, welcome to ${to}!`,
        `Welcome to ${to}!`,
        'Welcome to our rewards!',
      ];
  const done = forms.map((f) => finish(f));
  return done.find((t) => smsParts(t) === 1) ?? done[done.length - 1];
}
