/**
 * Reading a requirements file into text.
 *
 * The engine only accepts text; the caller decides what "a requirements file"
 * means. Text-like formats are decoded directly, and anything binary is
 * rejected with a clear message rather than silently producing mojibake.
 */
export class UnsupportedFileError extends Error {
  constructor(readonly mimeType: string, readonly filename: string) {
    super(`Unsupported file type: ${mimeType || filename}`);
    this.name = 'UnsupportedFileError';
  }
}

/** Extensions treated as plain text, mapped to a canonical mime type. */
const TEXT_EXTENSIONS: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  yaml: 'text/yaml',
  yml: 'text/yaml',
};

const TEXT_MIME_PREFIXES = ['text/'];

export function isTextFile(filename: string, mimeType: string): boolean {
  if (TEXT_MIME_PREFIXES.some((p) => mimeType.startsWith(p))) return true;
  if (mimeType === 'application/json') return true;
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return ext in TEXT_EXTENSIONS;
}

export function isAudioFile(filename: string, mimeType: string): boolean {
  if (mimeType.startsWith('audio/')) return true;
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return ['mp3', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'webm', 'aac', 'flac'].includes(ext);
}

export function isImageFile(filename: string, mimeType: string): boolean {
  if (mimeType.startsWith('image/')) return true;
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'].includes(ext);
}

/**
 * Decode bytes to text, honouring a byte-order mark.
 *
 * Arabic requirements files are often exported from Excel as UTF-16LE, and a
 * UTF-8 decode of those yields NUL-separated mojibake. The BOM tells us which
 * decoder to use; without one we assume UTF-8.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Decode a text-like requirements file. Throws for anything binary. */
export function readTextFile(filename: string, mimeType: string, bytes: Uint8Array): string {
  if (!isTextFile(filename, mimeType)) throw new UnsupportedFileError(mimeType, filename);
  return decodeText(bytes);
}
