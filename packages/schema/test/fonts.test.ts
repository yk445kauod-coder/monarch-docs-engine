import { describe, expect, it } from 'vitest';
import {
  ALL_FONTS,
  ARABIC_FONTS,
  LATIN_FONTS,
  findFont,
  fontStack,
  googleFontsUrl,
} from '../src/fonts.js';

describe('font catalogue', () => {
  it('offers a large choice of Arabic faces', () => {
    expect(ARABIC_FONTS.length).toBeGreaterThanOrEqual(25);
  });

  it('offers a large choice of Latin faces', () => {
    expect(LATIN_FONTS.length).toBeGreaterThanOrEqual(20);
  });

  it('marks every Arabic face as RTL capable', () => {
    for (const font of ARABIC_FONTS) {
      expect(font.rtl).toBe(true);
      expect(font.script).toBe('arabic');
    }
  });

  it('keeps ids unique across scripts', () => {
    const ids = ALL_FONTS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('ships at least two PDF-safe faces per script', () => {
    expect(ARABIC_FONTS.filter((f) => f.pdfSafe).length).toBeGreaterThanOrEqual(2);
    expect(LATIN_FONTS.filter((f) => f.pdfSafe).length).toBeGreaterThanOrEqual(2);
  });

  it('gives every font at least one weight', () => {
    for (const font of ALL_FONTS) {
      expect(font.weights.length).toBeGreaterThan(0);
    }
  });

  it('resolves a font by id', () => {
    expect(findFont('cairo')?.family).toBe('Cairo');
    expect(findFont('nope')).toBeUndefined();
  });

  it('builds a css stack with a script fallback', () => {
    expect(fontStack('cairo', 'arabic')).toContain('Cairo');
    expect(fontStack(undefined, 'arabic')).toContain('Noto Sans Arabic');
    expect(fontStack(undefined, 'latin')).toContain('Noto Sans');
  });

  it('builds a google fonts url without duplicates', () => {
    const url = googleFontsUrl(['cairo', 'inter', 'cairo']);
    expect(url.startsWith('https://fonts.googleapis.com/css2?')).toBe(true);
    expect(url.match(/family=Cairo/g)).toHaveLength(1);
  });
});
