import { describe, expect, it } from 'vitest';
import { buildContactLinks, telHref, waNumber, whatsappHref } from '../src/contact.js';

describe('waNumber', () => {
  it('strips the plus and any separators', () => {
    expect(waNumber('+20 127 759 3815')).toBe('201277593815');
  });
});

describe('whatsappHref', () => {
  it('builds a bare link without text', () => {
    expect(whatsappHref('+201277593815')).toBe('https://wa.me/201277593815');
  });

  it('url-encodes the prefilled message', () => {
    expect(whatsappHref('+201277593815', 'أريد تفعيل Plus')).toContain(
      'https://wa.me/201277593815?text=%D8%A3%D8%B1%D9%8A%D8%AF',
    );
  });
});

describe('telHref', () => {
  it('adds the plus back for a dialable number', () => {
    expect(telHref('+20 127 759 3815')).toBe('tel:+201277593815');
  });
});

describe('buildContactLinks', () => {
  it('always offers the in-app inbox first', () => {
    const links = buildContactLinks({ whatsapp: '+201277593815', email: 'a@b.com' });
    expect(links[0].kind).toBe('inapp');
  });

  it('includes whatsapp and email when provided', () => {
    const links = buildContactLinks({ whatsapp: '+201277593815', email: 'a@b.com' });
    expect(links.map((l) => l.kind)).toEqual(['inapp', 'whatsapp', 'email']);
  });

  it('omits channels that are not configured', () => {
    const links = buildContactLinks({ whatsapp: '', email: 'a@b.com' });
    expect(links.map((l) => l.kind)).toEqual(['inapp', 'email']);
  });
});
