import React, { useEffect, useMemo, useState } from 'react';

/**
 * Markdown for model output.
 *
 * `marked` and `DOMPurify` are loaded from a CDN rather than bundled: they are
 * two of the heaviest dependencies in the app and the only place they are used
 * is this one component. Both tags are pinned to an exact version and carry an
 * SRI hash, so a tampered CDN response is rejected by the browser.
 *
 * Sanitising is not optional — the text comes from a model, so it is treated as
 * untrusted HTML. If DOMPurify has not loaded yet (or the CDN is unreachable)
 * the raw markdown is shown as plain text; unsanitised HTML is never rendered.
 */

declare global {
  interface Window {
    marked?: {
      parse: (src: string, options?: { async?: boolean }) => string;
      setOptions?: (options: Record<string, unknown>) => void;
    };
    DOMPurify?: { sanitize: (html: string, config?: Record<string, unknown>) => string };
  }
}

const MARKED_URL = 'https://cdn.jsdelivr.net/npm/marked@18.2.0/lib/marked.umd.js';
const MARKED_SRI = 'sha384-DDYDxilZ1LlqPSbaRHlrwh12h+3fUewuQj7HjscrZIWt5bGyQ+n0DHtIoZE3i3zU';
const PURIFY_URL = 'https://cdn.jsdelivr.net/npm/dompurify@3.4.17/dist/purify.min.js';
const PURIFY_SRI = 'sha384-P0JNneQf81HOl9VwNXK76cQ9VMD6Nfsnepxb0cCOg8+UzEdzgPHAPV4wVQrvYQSx';

const ALLOWED = {
  ALLOWED_TAGS: [
    'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote',
    'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'a', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  ],
  ALLOWED_ATTR: ['href', 'title', 'target', 'rel', 'dir'],
};

/** Load a script once, with SRI. Resolves false instead of throwing. */
function loadScript(src: string, integrity: string): Promise<boolean> {
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-monarch-src="${src}"]`);
    if (existing) {
      resolve(true);
      return;
    }
    const el = document.createElement('script');
    el.src = src;
    el.integrity = integrity;
    el.crossOrigin = 'anonymous';
    el.async = true;
    el.dataset.monarchSrc = src;
    el.onload = () => resolve(true);
    el.onerror = () => resolve(false);
    document.head.appendChild(el);
  });
}

let libsPromise: Promise<boolean> | null = null;

function ensureLibs(): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (!libsPromise) {
    libsPromise = (async () => {
      const [markedOk, purifyOk] = await Promise.all([
        window.marked ? true : loadScript(MARKED_URL, MARKED_SRI),
        window.DOMPurify ? true : loadScript(PURIFY_URL, PURIFY_SRI),
      ]);
      return Boolean(markedOk && purifyOk && window.marked && window.DOMPurify);
    })();
  }
  return libsPromise;
}

export function Markdown({ text }: { text: string }) {
  const [ready, setReady] = useState(
    () => typeof window !== 'undefined' && Boolean(window.marked && window.DOMPurify),
  );

  useEffect(() => {
    if (ready) return;
    let cancelled = false;
    void ensureLibs().then((ok) => {
      if (!cancelled && ok) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  const html = useMemo(() => {
    if (!ready || typeof window === 'undefined' || !window.marked || !window.DOMPurify) return null;
    window.marked.setOptions?.({ gfm: true, breaks: true });
    return window.DOMPurify.sanitize(window.marked.parse(text, { async: false }), ALLOWED);
  }, [ready, text]);

  const cls = 'markdown-body text-[16px] leading-[1.95] text-ink';

  // Until the sanitizer is available the source is shown verbatim — never as HTML.
  if (html === null) {
    return <div dir="rtl" className={`${cls} whitespace-pre-wrap`}>{text}</div>;
  }

  return <div dir="rtl" className={cls} dangerouslySetInnerHTML={{ __html: html }} />;
}

export default Markdown;
