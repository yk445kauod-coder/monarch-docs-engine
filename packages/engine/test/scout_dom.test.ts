import { describe, expect, it } from 'vitest';
import { parsePage, capBytes, text, attr } from '../src/scout/dom.js';

describe('capBytes', () => {
  it('truncates at the cap and reports it', () => {
    const big = 'a'.repeat(1000);
    const out = capBytes(big, 100);
    expect(out.html.length).toBe(100);
    expect(out.truncated).toBe(true);
  });
  it('leaves a small document untouched', () => {
    expect(capBytes('short', 100)).toEqual({ html: 'short', truncated: false });
  });
});

describe('parsePage', () => {
  it('parses and lets us select and read text', () => {
    const doc = parsePage('<html><head><title>T</title></head><body><h1>Hi</h1><a href="/x">L</a></body></html>');
    expect(doc.querySelector('h1')!.textContent).toBe('Hi');
    expect(text(doc.querySelector('h1'))).toBe('Hi');
    expect(attr(doc.querySelector('a'), 'href')).toBe('/x');
  });
  it('returns null attr and empty text for a missing element', () => {
    const doc = parsePage('<p>x</p>');
    expect(text(doc.querySelector('h9'))).toBe('');
    expect(attr(doc.querySelector('h9'), 'id')).toBeNull();
  });
});
