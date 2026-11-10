/**
 * The last rung of the ladder: a real browser.
 *
 * Cloudflare's Browser Rendering is on the free plan but is the scarcest
 * resource we have (minutes per day, a few concurrent browsers), so it runs
 * only when static reading produced no text. The adapter is a tiny interface
 * rather than a direct binding call, so the job runner can be tested with a
 * stub and the browser stays a replaceable detail.
 */

export interface BrowserAdapter {
  /** Return the fully rendered HTML for a URL, or throw. */
  render(url: string): Promise<string>;
}

/**
 * Build a browser adapter over the `BROWSER` binding's `/content` endpoint.
 *
 * Returns null when the binding is absent, which is the normal case in local
 * development and tests — the crawl simply stays on the static rungs.
 */
export function renderWithBrowser(browser: Fetcher | undefined, timeoutMs: number): BrowserAdapter | null {
  if (!browser) return null;
  // Bind, so the call is not a method invocation: Workers' `fetch` rejects an
  // unexpected `this` ("Illegal invocation").
  const doFetch = browser.fetch.bind(browser);

  return {
    async render(url: string): Promise<string> {
      const response = await doFetch(
        `https://browser-rendering/content?url=${encodeURIComponent(url)}`,
        { signal: AbortSignal.timeout(timeoutMs) },
      );
      if (!response.ok) throw new Error(`browser rendering failed: ${response.status}`);
      const body = (await response.json()) as { html?: string; result?: string };
      return body.html ?? body.result ?? '';
    },
  };
}
