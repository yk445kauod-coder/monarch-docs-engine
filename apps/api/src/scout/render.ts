/**
 * The last rung of the ladder: a real browser.
 *
 * Cloudflare's Browser Run is on the free plan but is the scarcest resource we
 * have (minutes per day, a few concurrent browsers), so it runs only when static
 * reading produced no text. The adapter is a tiny interface rather than a direct
 * binding call, so the job runner can be tested with a stub and the browser
 * stays a replaceable detail.
 */

export interface BrowserAdapter {
  /** Return the fully rendered HTML for a URL, or throw. */
  render(url: string): Promise<string>;
}

/** The slice of the Browser Run binding this adapter needs. */
export interface BrowserBinding {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
  /** Typed quick action (compat date ≥ 2026-03-24). Preferred when present. */
  quickAction?(action: string, params: Record<string, unknown>): Promise<Response>;
}

/** Read the rendered HTML from either the modern JSON shape or the raw body. */
async function readHtml(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const body = JSON.parse(text) as { html?: string; result?: string };
    return body.html ?? body.result ?? '';
  } catch {
    // quickAction may hand back the HTML document itself rather than a JSON envelope.
    return text;
  }
}

/**
 * Build a browser adapter over the `BROWSER` binding.
 *
 * Prefers the typed `.quickAction('content', …)` — the classic
 * `browser-rendering/content` fetch path returns 404 on this account (see
 * `render_pdf_browser.ts`) — and keeps that fetch as a fallback for other
 * runtimes. Returns null when the binding is absent, which is the normal case
 * in local development and tests: the crawl simply stays on the static rungs.
 */
export function renderWithBrowser(
  browser: BrowserBinding | undefined,
  timeoutMs: number,
): BrowserAdapter | null {
  if (!browser) return null;
  // Bind, so the call is not a method invocation: Workers' `fetch` rejects an
  // unexpected `this` ("Illegal invocation").
  const doFetch = browser.fetch.bind(browser);

  return {
    async render(url: string): Promise<string> {
      const response =
        typeof browser.quickAction === 'function'
          ? await browser.quickAction('content', { url, gotoOptions: { waitUntil: 'networkidle0' } })
          : await doFetch(`https://browser-rendering/content?url=${encodeURIComponent(url)}`, {
              signal: AbortSignal.timeout(timeoutMs),
            });
      if (!response.ok) throw new Error(`browser rendering failed: ${response.status}`);
      return readHtml(response);
    },
  };
}
