import { describe, it, expect } from 'vitest';
import { readDeletionParams } from './AccountDeletionSurface.jsx';

describe('readDeletionParams', () => {
  it('reads the app name and a plain email', () => {
    expect(readDeletionParams('?app=Sample%20Cafe&email=hello@example.com')).toEqual({ app: 'Sample Cafe', email: 'hello@example.com' });
  });
  it('drops an email that is not a plain address', () => {
    expect(readDeletionParams('?email=javascript:alert(1)').email).toBe('');
    expect(readDeletionParams('?email=a@b.com?bcc=x@y.com').email).toBe('');
    expect(readDeletionParams('?email=<a>@b.com').email).toBe('');
  });
  it('trims, strips control characters and caps the app name', () => {
    expect(readDeletionParams('?app=%20Cafe%0A%20').app).toBe('Cafe');
    expect(readDeletionParams('?app=' + 'x'.repeat(100)).app).toHaveLength(60);
  });
  it('works with nothing given', () => {
    expect(readDeletionParams('')).toEqual({ app: '', email: '' });
  });
});
