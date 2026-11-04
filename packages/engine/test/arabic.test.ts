import { describe, expect, it } from 'vitest';
import { shapeArabic, toVisualOrder, shapeForPdf } from '../src/arabic.js';

describe('shapeArabic', () => {
  it('picks the isolated form for a lone letter', () => {
    expect(shapeArabic('م')).toBe(String.fromCodePoint(0xfee1));
  });

  it('uses initial + final forms for a two-letter connected word', () => {
    // بيت: ب initial, ي medial, ت final
    const shaped = shapeArabic('بيت');
    expect(shaped).toBe(
      String.fromCodePoint(0xfe91) + String.fromCodePoint(0xfef4) + String.fromCodePoint(0xfe96),
    );
  });

  it('does not join a letter that only has isolated and final forms', () => {
    // None of د / ا / ر join forward, so all three stay isolated.
    const shaped = shapeArabic('دار');
    expect(shaped).toBe(
      String.fromCodePoint(0xfea9) + String.fromCodePoint(0xfe8d) + String.fromCodePoint(0xfead),
    );
  });

  it('forms the lam-alef ligature', () => {
    // لا -> U+FEFB (isolated) or U+FEFC (final)
    expect(shapeArabic('لا')).toBe(String.fromCodePoint(0xfefb));
    // بلا -> ب initial then lam-alef final ligature
    expect(shapeArabic('بلا')).toBe(String.fromCodePoint(0xfe91) + String.fromCodePoint(0xfefc));
  });

  it('leaves latin and digits untouched', () => {
    expect(shapeArabic('QT-2026')).toBe('QT-2026');
  });

  it('keeps latin embedded in arabic readable after shaping', () => {
    const shaped = shapeArabic('فاتورة QT-12');
    expect(shaped).toContain('QT-12');
  });
});

describe('toVisualOrder', () => {
  it('reverses an arabic run', () => {
    expect(toVisualOrder('ابج')).toBe('جبا');
  });

  it('keeps a pure latin run in order', () => {
    expect(toVisualOrder('ABC')).toBe('ABC');
  });

  it('keeps an arabic word with an embedded number readable', () => {
    // Visual order must place the digits in reading order within the number.
    const out = toVisualOrder('عرض 100');
    expect(out).toContain('100');
    expect(out.indexOf('1')).toBeLessThan(out.indexOf('0', out.indexOf('1')));
  });

  it('reorders a mixed sentence so the first word appears rightmost', () => {
    const out = toVisualOrder('مرحبا بك');
    // "بك" was last, so it must come first in visual order.
    expect(out.indexOf('ك')).toBeLessThan(out.indexOf('م'));
  });
});

describe('shapeForPdf', () => {
  it('returns presentation forms in visual order', () => {
    const out = shapeForPdf('بلا');
    expect(out).toBe(String.fromCodePoint(0xfefc) + String.fromCodePoint(0xfe91));
  });

  it('is a no-op for latin in ltr mode', () => {
    expect(shapeForPdf('Total 100', 'ltr')).toBe('Total 100');
  });
});
