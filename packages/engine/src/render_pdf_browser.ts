/**
 * HTML → PDF via a headless browser, with the hand-rolled renderer as fallback.
 *
 * The document is emitted as print-locked HTML (`renderDocumentHtml`) and handed
 * to Cloudflare Browser Run's `/pdf` quick action, which lays it out with the
 * browser's own print engine. That is what gives real pagination — repeated
 * table headers, page-break control, running headers/footers, and correct Arabic
 * shaping — none of which a hand-drawn PDF does well.
 *
 * When no browser binding is present (local dev, tests, a plan without Browser
 * Run), this falls back to `renderQuotePdf` so a document always renders.
 */
import type { BrandKit, ComputedDoc, DocumentSpec } from '@monarch/schema';
import { renderDocumentHtml, type DocumentHtmlOptions } from './render_html_doc.js';
import { renderQuotePdf } from './render_pdf.js';

/** The slice of the Browser Run binding this module needs. */
export interface BrowserFetcher {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
  /** Typed quick action (compat date ≥ 2026-03-24). Preferred when present. */
  quickAction?(action: string, params: Record<string, unknown>): Promise<Response>;
}

export interface RenderDocumentPdfOptions extends DocumentHtmlOptions {
  /** The `BROWSER` binding. Absent → the pdf-lib fallback is used. */
  browser?: BrowserFetcher | null;
  /** Wall-clock cap on the browser render. */
  timeoutMs?: number;
}

export interface RenderedPdf {
  bytes: Uint8Array;
  /** Which path produced it, so the caller can record or debug it. */
  via: 'browser' | 'fallback';
}

/**
 * Render a quote/invoice to PDF. Prefers the browser print engine; never fails
 * for want of a browser.
 */
export async function renderDocumentPdf(
  spec: DocumentSpec & { serial?: string },
  computed: ComputedDoc,
  brand: BrandKit,
  options: RenderDocumentPdfOptions = {},
): Promise<RenderedPdf> {
  const { browser, timeoutMs = 30_000, ...htmlOptions } = options;
  if (browser) {
    try {
      const html = new TextDecoder().decode(renderDocumentHtml(spec, computed, brand, htmlOptions));
      const response =
        typeof browser.quickAction === 'function'
          ? await browser.quickAction('pdf', { html, gotoOptions: { waitUntil: 'networkidle0' } })
          : await browser.fetch.bind(browser)('https://browser-rendering/pdf', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ html, gotoOptions: { waitUntil: 'networkidle0' } }),
              signal: AbortSignal.timeout(timeoutMs),
            });
      if (!response.ok) throw new Error(`browser rendering failed: ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      // Guard against an empty body being stored as a "successful" render.
      if (bytes.length > 0) return { bytes, via: 'browser' };
    } catch (error) {
      console.warn('render:pdf_browser_failed', error instanceof Error ? error.message : error);
    }
  }
  const bytes = await renderQuotePdf(spec, computed, brand, {
    direction: htmlOptions.direction,
    labels: htmlOptions.labels,
  });
  return { bytes, via: 'fallback' };
}
