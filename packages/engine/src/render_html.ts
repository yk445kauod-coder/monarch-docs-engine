/**
 * Web-artifact slide deck.
 *
 * Renders the neutral slide model from the layout engine as one self-contained
 * HTML presentation: absolute-positioned blocks in the brand's colours and the
 * chosen Arabic and Latin fonts. One file, no build step, no runtime
 * dependency beyond the Google Fonts stylesheet.
 */
import { fontStack, googleFontsUrl } from '@monarch/schema';
import type { BrandKit, ColorRole, DeckDesign, SlideBlock } from '@monarch/schema';
import { SLIDE_SIZE } from './layout.js';

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface DeckHtmlOptions {
  /** Google Fonts stylesheet URL to inject. Defaults to one built from the brand fonts. */
  fontsUrl?: string;
  /** Include the keyboard/button navigation. Off when embedding a single frame. */
  interactive?: boolean;
}

/**
 * Brand-locked HTML deck. Pure: takes the laid-out design and brand kit and
 * returns a UTF-8 HTML document.
 */
export function renderDeckHtml(design: DeckDesign, brand: BrandKit, options: DeckHtmlOptions = {}): Uint8Array {
  const rtl = design.slides[0]?.rtl ?? false;
  const arabicStack = fontStack(brand.arabicFont, 'arabic');
  const latinStack = fontStack(brand.latinFont, 'latin');
  const fontsUrl =
    options.fontsUrl ?? googleFontsUrl([brand.arabicFont, brand.latinFont].filter(Boolean) as string[]);
  const interactive = options.interactive ?? true;

  const colorVars = (): string => {
    const vars: Record<ColorRole, string> = {
      primary: brand.primaryColor,
      accent: brand.accentColor,
      accent2: design.theme.accent2 ?? brand.accentColor,
      ink: brand.inkColor,
      surface: design.theme.surface ?? brand.surfaceColor,
      white: '#ffffff',
    };
    return Object.entries(vars)
      .map(([k, v]) => `--${k}: ${v};`)
      .join(' ');
  };

  const blockHtml = (block: SlideBlock): string => {
    const box = `left:${((block.block.x / SLIDE_SIZE.width) * 100).toFixed(3)}%;top:${((block.block.y / SLIDE_SIZE.height) * 100).toFixed(3)}%;width:${((block.block.w / SLIDE_SIZE.width) * 100).toFixed(3)}%;height:${((block.block.h / SLIDE_SIZE.height) * 100).toFixed(3)}%;`;
    if (block.kind === 'rule') {
      return `<div class="rule" style="${box}background:var(--${block.colorRole});"></div>`;
    }
    if (block.kind === 'image') {
      return block.url
        ? `<img class="image" src="${escapeHtml(block.url)}" alt="" style="${box}border-radius:${block.radius}px;" />`
        : `<div class="image placeholder" style="${box}border-radius:${block.radius}px;"></div>`;
    }
    if (block.kind === 'panel') {
      const kids = block.children
        .map(
          (child) =>
            `<div class="text" style="left:${((child.block.x - block.block.x) / block.block.w * 100).toFixed(2)}%;top:${((child.block.y - block.block.y) / block.block.h * 100).toFixed(2)}%;width:${(child.block.w / block.block.w * 100).toFixed(2)}%;height:${(child.block.h / block.block.h * 100).toFixed(2)}%;` +
            `font-size:${child.size}pt;font-weight:${child.weight};color:var(--${child.colorRole});text-align:${child.align === 'center' ? 'center' : child.align === 'end' ? (child.rtl ? 'left' : 'right') : child.rtl ? 'right' : 'left'};` +
            `display:flex;align-items:center;justify-content:${child.align === 'center' ? 'center' : child.align === 'end' ? 'flex-end' : 'flex-start'};">${escapeHtml(child.text)}</div>`,
        )
        .join('');
      return `<div class="panel" style="${box}background:var(--${block.fillRole});border-radius:${block.radius}px;">${kids}</div>`;
    }
    const align = block.align === 'center' ? 'center' : block.align === 'end' ? (block.rtl ? 'left' : 'right') : block.rtl ? 'right' : 'left';
    const justify = block.align === 'center' ? 'center' : block.align === 'end' ? 'flex-end' : 'flex-start';
    return (
      `<div class="text${block.bullet ? ' bullet' : ''}" style="${box}` +
      `font-size:${block.size}pt;font-weight:${block.weight};color:var(--${block.colorRole});text-align:${align};` +
      `display:flex;align-items:${block.size >= 30 ? 'center' : 'flex-start'};justify-content:${justify};">${escapeHtml(block.text)}</div>`
    );
  };

  const slideHtml = (index: number): string => {
    const slide = design.slides[index];
    if (!slide) return '';
    const bg = slide.backgroundEnd
      ? `linear-gradient(135deg, var(--${slide.background}), var(--${slide.backgroundEnd}))`
      : `var(--${slide.background})`;
    return `<section class="slide" data-slide="${index}" style="background:${bg};">${slide.blocks.map(blockHtml).join('')}</section>`;
  };

  const nav = interactive
    ? `<nav class="nav"><button id="prev" aria-label="previous">‹</button><span id="counter">1 / ${design.slides.length}</span><button id="next" aria-label="next">›</button></nav>`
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
<html lang="${rtl ? 'ar' : 'en'}" dir="${rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(brand.name)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="${escapeHtml(fontsUrl)}" />
<style>
  :root { ${colorVars()} --font-arabic: ${arabicStack}; --font-latin: ${latinStack}; --font: ${rtl ? arabicStack : latinStack}; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #0b1020; }
  body { font-family: var(--font); }
  .deck { position: relative; height: 100%; overflow: hidden; }
  .slide { position: absolute; inset: 0; display: none; }
  .slide.active { display: block; animation: fade .25s ease; }
  @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
  .text, .panel, .rule, .image { position: absolute; }
  .text { line-height: 1.2; white-space: pre-wrap; overflow: hidden; }
  .text.bullet::before { content: "•"; color: var(--accent); margin-inline-end: .5em; }
  .rule { border-radius: 2px; }
  .panel { overflow: hidden; }
  .panel .text { position: absolute; }
  .image { object-fit: cover; }
  .image.placeholder { border: 2px solid var(--primary); background: var(--surface); }
  .nav {
    position: absolute; inset-inline-end: 2vw; bottom: 2vh; display: flex; align-items: center; gap: .6rem;
    background: rgba(0,0,0,.45); color: #fff; border-radius: 999px; padding: .35rem .8rem;
    font-size: .9rem; backdrop-filter: blur(6px); z-index: 10;
  }
  .nav button { all: unset; cursor: pointer; width: 1.8rem; height: 1.8rem; text-align: center; line-height: 1.8rem; border-radius: 999px; background: rgba(255,255,255,.15); font-size: 1.2rem; }
  .nav button:hover { background: var(--accent); color: var(--primary); }
  @media print {
    .slide, .slide.active { display: block !important; position: relative; page-break-after: always; height: 100vh; }
    .nav { display: none; }
  }
</style>
</head>
<body>
<div class="deck">
  ${design.slides.map((_, i) => slideHtml(i)).join('\n  ')}
  ${nav}
</div>
${script}
</body>
</html>`;

  return new TextEncoder().encode(html);
}
