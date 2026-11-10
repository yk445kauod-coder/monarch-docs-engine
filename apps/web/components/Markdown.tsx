import React, { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

/**
 * Markdown for model output, rendered with `marked` and sanitised with
 * DOMPurify before it reaches the DOM. Sanitising is not optional: the text
 * comes from a model, so it is treated as untrusted HTML.
 */
marked.setOptions({ gfm: true, breaks: true });

const ALLOWED = {
  ALLOWED_TAGS: [
    'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote',
    'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'a', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  ],
  ALLOWED_ATTR: ['href', 'title', 'target', 'rel', 'dir'],
};

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => {
    const raw = marked.parse(text, { async: false }) as string;
    return DOMPurify.sanitize(raw, ALLOWED);
  }, [text]);

  return (
    <div
      dir="rtl"
      className="markdown-body text-[16px] leading-[1.95] text-ink"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export default Markdown;
