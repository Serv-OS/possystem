// supabase/functions/_shared/walletPassPack.js (24 Dec 2026)
//
// TURNS pass.json + pictures INTO A SIGNED .pkpass (Apple Wallet).
//
// A .pkpass is a zip of pass.json, the pictures, manifest.json (the SHA-1 of every file) and
// `signature`: a detached PKCS#7 signature of manifest.json made with the Pass Type ID
// certificate, carrying Apple's WWDR intermediate certificate.
//
// The libraries are passed in (node-forge, fflate, imagescript's Image), so the edge function
// loads them from esm.sh / deno.land and the node tests from npm: src/lib/walletPass.test.js
// builds a real pass with a throwaway certificate and checks the signature.

/** Accepts the WWDR certificate as PEM text or as base64 of the DER file. */
export function wwdrToPem(value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  if (v.includes('-----BEGIN')) return v;
  const b64 = v.replace(/\s+/g, '');
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

async function sha1Hex(bytes) {
  const h = await crypto.subtle.digest('SHA-1', bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A picture scaled down (never up) to fit maxW x maxH, as PNG. Image = imagescript's Image.
 * Returns null when the bytes cannot be read, so a bad logo never stops the pass.
 */
export async function fitPng(bytes, maxW, maxH, Image) {
  try {
    const img = await Image.decode(bytes);
    const scale = Math.min(1, maxW / img.width, maxH / img.height);
    if (scale < 1) img.resize(Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale)));
    return await img.encode();
  } catch {
    return null;
  }
}

/** A solid square PNG, for a brand with no icon. */
export async function solidPng(size, rgb, Image) {
  const img = new Image(size, size);
  img.fill(Image.rgbaToColor(rgb[0], rgb[1], rgb[2], 255));
  return await img.encode();
}

/**
 * The pictures for a pass: icon (required by Wallet) and logo (optional), at 1x, 2x and 3x.
 * iconBytes / logoBytes: the brand's files (any PNG or JPEG) or null.
 */
export async function passImages({ iconBytes, logoBytes, background, Image }) {
  const out = {};
  const icon = iconBytes ? await fitPng(iconBytes, 87, 87, Image) : null;
  const icon1 = icon ? await fitPng(iconBytes, 29, 29, Image) : await solidPng(29, background, Image);
  const icon2 = icon ? await fitPng(iconBytes, 58, 58, Image) : await solidPng(58, background, Image);
  const icon3 = icon || await solidPng(87, background, Image);
  out['icon.png'] = icon1;
  out['icon@2x.png'] = icon2;
  out['icon@3x.png'] = icon3;
  if (logoBytes) {
    // Wallet gives the logo 160 x 50 points.
    const l1 = await fitPng(logoBytes, 160, 50, Image);
    if (l1) {
      out['logo.png'] = l1;
      out['logo@2x.png'] = await fitPng(logoBytes, 320, 100, Image);
      out['logo@3x.png'] = await fitPng(logoBytes, 480, 150, Image);
    }
  }
  return out;
}

/** The signed .pkpass bytes. */
export async function packApplePass({ passJson, images, p12B64, p12Password, wwdr, forge, fflate, now = new Date() }) {
  const files = { 'pass.json': new TextEncoder().encode(JSON.stringify(passJson)) };
  for (const [name, bytes] of Object.entries(images || {})) if (bytes) files[name] = bytes;

  const manifest = {};
  for (const [name, bytes] of Object.entries(files)) manifest[name] = await sha1Hex(bytes);
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  files['manifest.json'] = manifestBytes;

  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(p12B64)), p12Password || '');
  const certBag = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]?.[0];
  const keyBag = (p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]
    || p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag])?.[0];
  if (!certBag?.cert || !keyBag?.key) throw new Error('pass certificate file has no certificate or key');

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(forge.util.binary.raw.encode(manifestBytes));
  p7.addCertificate(certBag.cert);
  p7.addCertificate(forge.pki.certificateFromPem(wwdrToPem(wwdr)));
  p7.addSigner({
    key: keyBag.key,
    certificate: certBag.cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: now },
    ],
  });
  p7.sign({ detached: true });
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
  files.signature = Uint8Array.from(der, (c) => c.charCodeAt(0));

  return fflate.zipSync(files);
}
