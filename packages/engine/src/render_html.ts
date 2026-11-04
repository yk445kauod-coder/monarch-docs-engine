/**
 * Web-artifact slide deck.
 *
 * A self-contained HTML presentation: one file, no build step, no network
 * dependency beyond the Google Fonts stylesheet. It applies the brand kit's
 * colours and the chosen Arabic and Latin fonts, and switches direction for
 * Arabic. Meant to be embedded in an iframe or opened directly.
 */
import { fontStack, googleFontsUrl } from '@monarch/schema';
import type { BrandKit, ComputedDoc, DocumentSpec, Slide } from '@monarch/schema';

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const LABELS = {
  ar: { total: 'الإجمالي', terms: 'شروط الدفع', next: 'التالي', prev: 'السابق' },
  en: { total: 'Total', terms: 'Payment terms', next: 'Next', prev: 'Previous' },
} as const;

/** Derive an outline from the line items when the extractor gave none. */
function outline(spec: DocumentSpec): Slide[] {
  if (spec.slides.length > 0) return spec.slides;
  const rtl = spec.language === 'ar';
  const slides: Slide[] = [];
  if (spec.items.length > 0) {
    slides.push({
      title: rtl ? 'نطاق العمل' : 'Scope of work',
      bullets: spec.items.slice(0, 8).map((i) => `${i.description} — ${i.qty} ${i.uom}`),
      layout: 'bullets',
    });
  }
  if (spec.notes) slides.push({ title: rtl ? 'ملاحظات' : 'Notes', bullets: [spec.notes], layout: 'bullets' });
  return slides;
}

export interface DeckHtmlOptions {
  /** Google Fonts stylesheet URL to inject. Defaults to one built from the brand fonts. */
  fontsUrl?: string;
  /** Include the keyboard/button navigation. Off when embedding a single frame. */
  interactive?: boolean;
}

/**
 * Brand-locked HTML deck. Pure: takes JSON + computed numbers + brand kit and
 * returns a UTF-8 HTML document.
 */
export function renderDeckHtml(
  spec: DocumentSpec,
  computed: ComputedDoc,
  brand: BrandKit,
  options: DeckHtmlOptions = {},
): Uint8Array {
  const rtl = spec.language === 'ar';
  const t = LABELS[spec.language];
  const arabicStack = fontStack(brand.arabicFont, 'arabic');
  const latinStack = fontStack(brand.latinFont, 'latin');
  const fontsUrl = options.fontsUrl ?? googleFontsUrl([brand.arabicFont, brand.latinFont].filter(Boolean) as string[]);
  const interactive = options.interactive ?? true;

  const cover = `
    <section class="slide cover" data-slide="0">
      <div class="band"></div>
      <div class="cover-body">
        <div class="brand">${escapeHtml(brand.name)}</div>
        <h1>${escapeHtml(spec.title)}</h1>
        <p class="meta">${escapeHtml(spec.client.name || '')}</p>
        <p class="meta small">${escapeHtml([spec.serial, spec.date].filter(Boolean).join('  ·  '))}</p>
      </div>
      <div class="accent-band"></div>
    </section>`;

  const contentSlides = outline(spec)
    .map((slide, i) => {
      const bullets = slide.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('');
      return `
    <section class="slide content" data-slide="${i + 1}">
      <div class="tab"></div>
      <h2>${escapeHtml(slide.title)}</h2>
      <ul>${bullets}</ul>
      <span class="page">${i + 1}</span>
    </section>`;
    })
    .join('');

  const closing = `
    <section class="slide closing" data-slide="${outline(spec).length + 1}">
      <div class="closing-body">
        <div class="label">${escapeHtml(t.total)}</div>
        <div class="total">${escapeHtml(computed.total)} <span class="cur">${escapeHtml(spec.currency)}</span></div>
        <div class="brand">${escapeHtml(brand.name)}</div>
        ${spec.paymentTerms ? `<div class="meta">${escapeHtml(t.terms)}: ${escapeHtml(spec.paymentTerms)}</div>` : ''}
      </div>
    </section>`;

  const nav = interactive
    ? `<nav class="nav">
      <button id="prev" aria-label="${escapeHtml(t.prev)}">‹</button>
      <span id="counter">1 / ${outline(spec).length + 2}</span>
      <button id="next" aria-label="${escapeHtml(t.next)}">›</button>
    </nav>`
    : '';

  const script = interactive
    ? `<script>
    const slides = [...document.querySelectorAll('.slide')];
    let i = 0;
    const counter = document.getElementById('counter');
    function show(n) {
      i = (n + slides.length) % slides.length;
      slides.forEach((s, k) => s.classList.toggle('active', k === i));
      if (counter) counter.textContent = (i + 1) + ' / ' + slides.length;
    }
    document.getElementById('next')?.addEventListener('click', () => show(i + 1));
    document.getElementById('prev')?.addEventListener('click', () => show(i - 1));
    addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ') show(i + 1);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') show(i - 1);
    });
    show(0);
  </script>`
    : '<script>document.querySelectorAll(".slide").forEach(s => s.classList.add("active"));</script>';

  const html = `<!doctype html>
<html lang="${spec.language}" dir="${rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(spec.title)} — ${escapeHtml(brand.name)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="${escapeHtml(fontsUrl)}" />
<style>
  :root {
    --primary: ${brand.primaryColor};
    --accent: ${brand.accentColor};
    --ink: ${brand.inkColor};
    --surface: ${brand.surfaceColor};
    --font-arabic: ${arabicStack};
    --font-latin: ${latinStack};
    --font: ${rtl ? arabicStack : latinStack};
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #0b1020; color: var(--ink); }
  body { font-family: var(--font); }
  .deck { position: relative; height: 100%; overflow: hidden; }
  .slide {
    position: absolute; inset: 0; display: none;
    background: #fff; padding: 6vh 7vw;
  }
  .slide.active { display: block; animation: fade .25s ease; }
  @keyframes fade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  h1, h2 { color: var(--primary); font-family: var(--font); line-height: 1.15; margin: 0 0 .6em; }
  h1 { font-size: clamp(2rem, 5vw, 3.6rem); }
  h2 { font-size: clamp(1.5rem, 3.4vw, 2.4rem); }
  .cover { display: none; }
  .cover.active { display: flex; flex-direction: column; justify-content: center; }
  .band { position: absolute; top: 0; inset-inline: 0; height: 1.1vh; background: var(--primary); }
  .accent-band { position: absolute; bottom: 0; inset-inline: 0; height: .7vh; background: var(--accent); }
  .cover-body { max-width: 60ch; }
  .brand { color: var(--primary); font-weight: 700; letter-spacing: .01em; }
  .cover .brand { font-size: 1.1rem; margin-bottom: 1.2rem; }
  .meta { color: var(--ink); opacity: .75; }
  .meta.small { font-size: .85rem; opacity: .55; }
  .tab { position: absolute; inset-inline-start: 0; top: 0; bottom: 0; width: .5vw; background: var(--accent); }
  .content ul { margin: 0; padding-inline-start: 1.4em; display: grid; gap: .55em; font-size: clamp(1rem, 1.7vw, 1.35rem); }
  .content li::marker { color: var(--accent); }
  .page { position: absolute; inset-inline-end: 3vw; bottom: 3vh; color: var(--accent); font-weight: 700; }
  .closing { display: none; background: var(--primary); color: #fff; }
  .closing.active { display: flex; align-items: center; }
  .closing .label { color: var(--accent); font-size: 1.1rem; }
  .closing .total { font-size: clamp(2.4rem, 6vw, 4.5rem); font-weight: 800; margin: .2em 0 .6em; }
  .closing .cur { font-size: .45em; opacity: .8; }
  .closing .brand { color: #fff; margin-bottom: .4rem; }
  .closing .meta { color: #fff; opacity: .8; }
  .nav {
    position: absolute; inset-inline-end: 2vw; bottom: 2vh; display: flex; align-items: center; gap: .6rem;
    background: rgba(0,0,0,.45); color: #fff; border-radius: 999px; padding: .35rem .8rem;
    font-size: .9rem; backdrop-filter: blur(6px);
  }
  .nav button {
    all: unset; cursor: pointer; width: 1.8rem; height: 1.8rem; text-align: center; line-height: 1.8rem;
    border-radius: 999px; background: rgba(255,255,255,.15); font-size: 1.2rem;
  }
  .nav button:hover { background: var(--accent); color: var(--primary); }
  @media print {
    .slide, .slide.active { display: block !important; position: relative; page-break-after: always; height: 100vh; }
    .nav { display: none; }
  }
</style>
</head>
<body>
<div class="deck">
  ${cover}
  ${contentSlides}
  ${closing}
  ${nav}
</div>
${script}
</body>
</html>`;

  return new TextEncoder().encode(html);
}
