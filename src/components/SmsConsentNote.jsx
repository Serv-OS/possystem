// 5.12.262: the line under a guest's phone box at a US venue (see src/lib/smsConsent.js). Draws
// nothing at any other venue. Colour is inherited so it follows each page's own branding.
import { isUsSmsVenue, smsConsentWords, SMS_PRIVACY_URL, SMS_TERMS_URL } from '../lib/smsConsent';

export default function SmsConsentNote({ venue, venueName, about = 'order', style }) {
  if (!isUsSmsVenue(venue)) return null;
  const link = { color: 'inherit', textDecoration: 'underline' };
  return (
    <div data-sms-consent style={{ fontSize: 12, lineHeight: 1.45, opacity: 0.75, marginTop: 6, ...style }}>
      {smsConsentWords(venueName, about)}{' '}
      <a href={SMS_PRIVACY_URL} target="_blank" rel="noreferrer" style={link}>Privacy</a>{' and '}
      <a href={SMS_TERMS_URL} target="_blank" rel="noreferrer" style={link}>Terms</a>.
    </div>
  );
}
