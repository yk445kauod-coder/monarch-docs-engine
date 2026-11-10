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

/** Decode a text-like requirements file. Throws for anything binary. */
export function readTextFile(filename: string, mimeType: string, bytes: Uint8Array): string {
  if (!isTextFile(filename, mimeType)) throw new UnsupportedFileError(mimeType, filename);
  // Strip a UTF-8 BOM so it does not become part of the first line.
  const text = new TextDecoder('utf-8').decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
