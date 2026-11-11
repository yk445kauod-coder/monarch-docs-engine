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
  /** Extra attempts after a *transient* browser failure. Default 2. */
  retries?: number;
  /** Base backoff between attempts; doubles each try. Default 500ms. */
  retryDelayMs?: number;
  /** Injectable sleep, so tests do not actually wait. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Status codes worth another attempt: Cloudflare Browser Rendering returns 429
 * when the account's concurrency is saturated and 5xx on transient faults. Any
 * other non-ok status (400, 401, 404…) is a permanent rejection, so retrying
 * only adds latency before the fallback.
 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

/** Cap a server-provided `Retry-After` so one header cannot stall the request. */
const MAX_RETRY_AFTER_MS = 5_000;

/** Seconds (or an HTTP-date) from a `Retry-After` header, as milliseconds. */
function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_AFTER_MS);
  return null;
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
  const {
    browser,
    timeoutMs = 30_000,
    retries = 2,
    retryDelayMs = 500,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    ...htmlOptions
  } = options;
  if (browser) {
    try {
      const html = new TextDecoder().decode(renderDocumentHtml(spec, computed, brand, htmlOptions));
      let lastError: unknown;
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          const response =
            typeof browser.quickAction === 'function'
              ? await browser.quickAction('pdf', { html, gotoOptions: { waitUntil: 'networkidle0' } })
              : await browser.fetch.bind(browser)('https://browser-rendering/pdf', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ html, gotoOptions: { waitUntil: 'networkidle0' } }),
                  signal: AbortSignal.timeout(timeoutMs),
                });
          if (response.ok) {
            const bytes = new Uint8Array(await response.arrayBuffer());
            // Guard against an empty body being stored as a "successful" render.
            if (bytes.length > 0) return { bytes, via: 'browser' };
            lastError = new Error('browser rendering returned an empty body');
          } else {
            lastError = new Error(`browser rendering failed: ${response.status}`);
            // A permanent rejection will not get better; stop retrying.
            if (!RETRYABLE_STATUS.has(response.status)) break;
          }
          if (attempt < retries) {
            // Prefer the server's own backoff hint over our fixed curve.
            const hinted = response.ok ? null : retryAfterMs(response.headers.get('retry-after'));
            await sleep(hinted ?? retryDelayMs * 2 ** attempt);
          }
        } catch (error) {
          lastError = error;
          // A timeout has already spent the wall-clock budget; retrying it
          // risks blowing the Worker's own limit. Only fast failures retry.
          const name = (error as { name?: string })?.name;
          if (name === 'TimeoutError' || name === 'AbortError') break;
          if (attempt < retries) await sleep(retryDelayMs * 2 ** attempt);
        }
      }
      throw lastError ?? new Error('browser rendering failed');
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
