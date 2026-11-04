/**
 * Embedded fonts for PDF output.
 *
 * Fonts are vendored as base64 so the same bytes work in Cloudflare Workers
 * (no filesystem) and in Node tests (no bundler asset pipeline).
 */
import { NOTO_ARABIC_REGULAR_B64 } from './fonts/noto-arabic-regular.js';
import { NOTO_ARABIC_BOLD_B64 } from './fonts/noto-arabic-bold.js';
import { NOTO_LATIN_REGULAR_B64 } from './fonts/noto-latin-regular.js';
import { NOTO_LATIN_BOLD_B64 } from './fonts/noto-latin-bold.js';

function decode(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const cache = new Map<string, Uint8Array>();

function load(key: string, b64: string): Uint8Array {
  let value = cache.get(key);
  if (!value) {
    value = decode(b64);
    cache.set(key, value);
  }
  return value;
}

export type Script = 'arabic' | 'latin';

export interface FontPair {
  regular: Uint8Array;
  bold: Uint8Array;
}

/**
 * Arabic documents get the Arabic face (which also carries Latin glyphs);
 * Latin documents get the smaller Latin-only face.
 */
export function fontPair(script: Script): FontPair {
  return script === 'arabic'
    ? {
        regular: load('arabic-regular', NOTO_ARABIC_REGULAR_B64),
        bold: load('arabic-bold', NOTO_ARABIC_BOLD_B64),
      }
    : {
        regular: load('latin-regular', NOTO_LATIN_REGULAR_B64),
        bold: load('latin-bold', NOTO_LATIN_BOLD_B64),
      };
}

export const regularFont = (): Uint8Array => fontPair('arabic').regular;
export const boldFont = (): Uint8Array => fontPair('arabic').bold;
