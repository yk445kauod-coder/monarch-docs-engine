import { describe, expect, it } from 'vitest';
import { readColors, readFonts, classifyRole, readPage } from '../src/scout/page.js';
import { parsePage } from '../src/scout/dom.js';

describe('readColors', () => {
  it('reads theme-color and CSS custom properties in order', () => {
    const colors = readColors(parsePage('<meta name="theme-color" content="#FFA500">'), [':root{--gold:#FFD700;--deep:#07070f}']);
    expect(colors[0]).toBe('#ffa500');
    expect(colors).toContain('#ffd700');
  });
});

describe('readFonts', () => {
  it('reads Google Fonts families from links', () => {
    const html = `<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&family=Space+Mono:wght@400&display=swap" rel="stylesheet">`;
    const fonts = readFonts(parsePage(html), []);
    expect(fonts).toContain('Cairo');
    expect(fonts).toContain('Space Mono');
  });
});

describe('classifyRole', () => {
  it('classifies by URL path', () => {
    expect(classifyRole('https://a.example/', parsePage('<h1>Hi</h1>'))).toBe('home');
    expect(classifyRole('https://a.example/services/x', parsePage('<h1>s</h1>'))).toBe('services');
    expect(classifyRole('https://a.example/pricing', parsePage('<h1>p</h1>'))).toBe('pricing');
    expect(classifyRole('https://a.example/contact-us', parsePage('<h1>c</h1>'))).toBe('contact');
  });
  it('falls back to the title when the URL says nothing', () => {
    expect(classifyRole('https://a.example/x', parsePage('<title>منتجاتنا</title><h1>منتجاتنا</h1>'))).toBe('products');
  });
});

describe('readPage', () => {
  it('returns a PageDoc with a text hash and no raw HTML', () => {
    const doc = readPage('<html><head><title>T</title></head><body><h1>Hi</h1></body></html>', 'https://a.example/');
    expect(doc.url).toBe('https://a.example/');
    expect(doc.textHash).toMatch(/^[0-9a-f]+$/);
    expect(JSON.stringify(doc)).not.toContain('<html');
  });
  it('caps the stored text at 32 KB', () => {
    const doc = readPage(`<html><body><article><p>${'كلمة '.repeat(20000)}</p></article></body></html>`, 'https://a.example/');
    expect(doc.text.length).toBeLessThanOrEqual(32_000);
  });
});
