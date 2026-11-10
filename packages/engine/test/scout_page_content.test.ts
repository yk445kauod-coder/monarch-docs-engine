import { describe, expect, it } from 'vitest';
import { mainText, readContacts, logoCandidates } from '../src/scout/page.js';
import { parsePage } from '../src/scout/dom.js';

describe('mainText', () => {
  it('drops navigation chrome and keeps the article', () => {
    const html = `<html><body><nav>Home About Contact</nav><article><h1>خدماتنا</h1><p>${'صيانة مكيفات وتركيب. '.repeat(30)}</p></article><footer>© 2026</footer></body></html>`;
    const t = mainText(parsePage(html), 'https://a.example/');
    expect(t).toContain('صيانة مكيفات');
  });
});

describe('readContacts', () => {
  it('pulls email, phone and address out of the markup', () => {
    const html = `<a href="mailto:hi@nour.example">mail</a><a href="tel:+201234567890">call</a><address>12 Nile St, Cairo</address>`;
    const c = readContacts(parsePage(html));
    expect(c.email).toBe('hi@nour.example');
    expect(c.phone).toBe('+201234567890');
    expect(c.address).toBe('12 Nile St, Cairo');
  });
});

describe('logoCandidates', () => {
  it('prefers a real logo over og:image and reads a data-URI from scripts', () => {
    const html = `<head><meta property="og:image" content="/share.png"><link rel="icon" href="/favicon.ico"></head><body><header><img class="nav-logo" src="/brand.svg"></header></body>`;
    const cands = logoCandidates(parsePage(html), 'https://a.example/', ['const LOGO = "data:image/png;base64,iVBORw0KGgo=";']);
    expect(cands[0]).toContain('brand.svg');
    expect(cands.some((c) => c.startsWith('data:image/png;base64,'))).toBe(true);
  });
});
