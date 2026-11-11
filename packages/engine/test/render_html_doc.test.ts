import { describe, expect, it } from 'vitest';
import { DocumentSpecSchema, BrandKitSchema } from '@monarch/schema';
import { calc } from '../src/calc.js';
import { renderDocumentHtml } from '../src/render_html_doc.js';
import { renderDocumentPdf } from '../src/render_pdf_browser.js';

const spec = DocumentSpecSchema.parse({
  kind: 'quote',
  title: 'عرض سعر صيانة',
  currency: 'EGP',
  language: 'ar',
  serial: 'QT-2026-0001',
  client: { name: 'شركة النور', address: 'القاهرة' },
  items: [
    { description: 'صيانة مكيف سبليت', qty: 3, uom: 'وحدة', unitPrice: 500 },
    { description: 'قطع غيار', qty: 2, uom: 'قطعة', unitPrice: 120 },
  ],
  taxRate: 14,
  paymentTerms: '٥٠٪ مقدم',
  requirements: [{ text: 'صيانة خلال ٤٨ ساعة' }],
});

const brand = BrandKitSchema.parse({
  name: 'مؤسسة النور',
  email: 'a@nour.eg',
  phone: '0100',
  primaryColor: '#0B1B3A',
  accentColor: '#F59E0B',
  taxId: '123-456',
});

const html = (overrides: Record<string, unknown> = {}) =>
  new TextDecoder().decode(renderDocumentHtml(spec, calc(spec), brand, overrides));

describe('renderDocumentHtml', () => {
  it('emits a self-contained RTL A4 document', () => {
    const out = html();
    expect(out).toContain('<!doctype html>');
    expect(out).toContain('dir="rtl"');
    expect(out).toContain('@page');
    expect(out).toContain('size: A4');
  });

  it('paginates: a repeating table header and break-avoiding rows', () => {
    const out = html();
    expect(out).toContain('display: table-header-group');
    expect(out).toContain('break-inside: avoid');
    expect(out).toContain('<thead>');
  });

  it('prints the brand, client, items and totals in code', () => {
    const out = html();
    expect(out).toContain('مؤسسة النور');
    expect(out).toContain('شركة النور');
    expect(out).toContain('صيانة مكيف سبليت');
    expect(out).toContain('QT-2026-0001');
    // 3 * 500 + 2 * 120 = 1740; +14% tax = 1983.60
    expect(out).toContain('1,983.60');
    expect(out).toContain('EGP');
  });

  it('escapes user text so an injected document cannot break the markup', () => {
    const nasty = DocumentSpecSchema.parse({
      ...spec,
      title: '<script>alert(1)</script>',
    });
    const out = new TextDecoder().decode(renderDocumentHtml(nasty, calc(nasty), brand));
    expect(out).not.toContain('<script>alert(1)</script>');
    expect(out).toContain('&lt;script&gt;');
  });
});

describe('renderDocumentPdf', () => {
  it('uses the browser binding when present', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.7 fake');
    let called = '';
    const browser = {
      async fetch(input: string | Request) {
        called = String(input);
        return new Response(pdfBytes, { status: 200 });
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, { browser });
    expect(out.via).toBe('browser');
    expect(out.bytes.length).toBe(pdfBytes.length);
    expect(called).toContain('browser-rendering/pdf');
  });

  it('prefers the typed quickAction when the binding exposes it', async () => {
    const calls: { action: string; params: Record<string, unknown> }[] = [];
    let fetched = false;
    const browser = {
      fetch: async () => {
        fetched = true;
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      },
      quickAction: async (action: string, params: Record<string, unknown>) => {
        calls.push({ action, params });
        return new Response(new Uint8Array([4, 5, 6]), { status: 200 });
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, { browser });
    expect(out.via).toBe('browser');
    expect(calls.map((c) => c.action)).toEqual(['pdf']);
    expect(typeof calls[0]!.params.html).toBe('string');
    // The typed path wins: the raw fetch must not be used when quickAction exists.
    expect(fetched).toBe(false);
  });

  it('falls back to the pdf-lib renderer when the browser fails', async () => {
    const browser = {
      async fetch() {
        return new Response('nope', { status: 500 });
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, {
      browser,
      retries: 0,
    });
    expect(out.via).toBe('fallback');
    // A real PDF starts with the %PDF magic bytes.
    expect(new TextDecoder().decode(out.bytes.slice(0, 4))).toBe('%PDF');
  });

  it('retries a transient rate-limit and succeeds on the browser path', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.7 from browser');
    let calls = 0;
    const browser = {
      async fetch() {
        calls += 1;
        // 429 is Cloudflare Browser Rendering rate limiting; a later attempt
        // must be allowed to win instead of silently degrading the PDF.
        if (calls < 3) return new Response('slow down', { status: 429 });
        return new Response(pdfBytes, { status: 200 });
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, {
      browser,
      retryDelayMs: 1,
    });
    expect(calls).toBe(3);
    expect(out.via).toBe('browser');
    expect(out.bytes.length).toBe(pdfBytes.length);
  });

  it('does not retry a permanent browser failure', async () => {
    let calls = 0;
    const browser = {
      async fetch() {
        calls += 1;
        return new Response('bad request', { status: 400 });
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, {
      browser,
      retryDelayMs: 1,
    });
    expect(calls).toBe(1);
    expect(out.via).toBe('fallback');
  });

  it('honours a Retry-After header before the next attempt', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.7 after wait');
    const waits: number[] = [];
    let calls = 0;
    const browser = {
      async fetch() {
        calls += 1;
        if (calls === 1) {
          return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } });
        }
        return new Response(pdfBytes, { status: 200 });
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, {
      browser,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(out.via).toBe('browser');
    expect(waits).toEqual([1000]);
  });

  it('falls back only after exhausting the retries', async () => {
    let calls = 0;
    const browser = {
      async fetch() {
        calls += 1;
        return new Response('still down', { status: 503 });
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, {
      browser,
      retries: 2,
      retryDelayMs: 1,
    });
    expect(calls).toBe(3);
    expect(out.via).toBe('fallback');
  });

  it('does not retry a timeout that already spent the wall-clock budget', async () => {
    let calls = 0;
    const browser = {
      async fetch() {
        calls += 1;
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      },
    };
    const out = await renderDocumentPdf(spec, calc(spec), brand, {
      browser,
      retries: 2,
      retryDelayMs: 1,
    });
    expect(calls).toBe(1);
    expect(out.via).toBe('fallback');
  });

  it('falls back when no browser binding is present', async () => {
    const out = await renderDocumentPdf(spec, calc(spec), brand, { browser: null });
    expect(out.via).toBe('fallback');
    expect(out.bytes.length).toBeGreaterThan(0);
  });
});
