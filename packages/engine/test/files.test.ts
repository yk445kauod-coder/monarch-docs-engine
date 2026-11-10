import { describe, expect, it } from 'vitest';
import { readTextFile, isTextFile, isAudioFile, isImageFile, UnsupportedFileError } from '../src/files.js';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('isTextFile', () => {
  it('accepts text mime types', () => {
    expect(isTextFile('notes', 'text/plain')).toBe(true);
    expect(isTextFile('reqs', 'text/markdown')).toBe(true);
  });

  it('accepts known text extensions even when the mime type is missing', () => {
    expect(isTextFile('requirements.csv', '')).toBe(true);
    expect(isTextFile('spec.md', 'application/octet-stream')).toBe(true);
  });

  it('rejects binary files', () => {
    expect(isTextFile('scan.pdf', 'application/pdf')).toBe(false);
    expect(isTextFile('photo.png', 'image/png')).toBe(false);
  });
});

describe('isAudioFile', () => {
  it('accepts audio mime types and extensions', () => {
    expect(isAudioFile('note', 'audio/mpeg')).toBe(true);
    expect(isAudioFile('voice.ogg', '')).toBe(true);
    expect(isAudioFile('clip.m4a', 'application/octet-stream')).toBe(true);
  });

  it('rejects non-audio', () => {
    expect(isAudioFile('doc.pdf', 'application/pdf')).toBe(false);
  });
});

describe('isImageFile', () => {
  it('accepts image mime types and extensions', () => {
    expect(isImageFile('logo', 'image/png')).toBe(true);
    expect(isImageFile('mark.svg', '')).toBe(true);
    expect(isImageFile('shot.webp', 'application/octet-stream')).toBe(true);
  });

  it('rejects non-images', () => {
    expect(isImageFile('notes.txt', 'text/plain')).toBe(false);
    expect(isImageFile('voice.mp3', 'audio/mpeg')).toBe(false);
  });
});

describe('readTextFile', () => {
  it('decodes utf-8 and strips a BOM', () => {
    const text = readTextFile('reqs.txt', 'text/plain', bytes('\uFEFFبند 1'));
    expect(text).toBe('بند 1');
  });

  it('preserves arabic content exactly', () => {
    const source = 'المطلوب: تركيب مكيف\nالكمية: 2';
    expect(readTextFile('r.csv', 'text/csv', bytes(source))).toBe(source);
  });

  it('throws for a binary file rather than producing mojibake', () => {
    expect(() => readTextFile('scan.pdf', 'application/pdf', new Uint8Array([0x25, 0x50]))).toThrow(
      UnsupportedFileError,
    );
  });

  it('decodes a UTF-16LE file exported from Excel', () => {
    const source = 'بند 1\t2';
    const body = new Uint8Array(2 + source.length * 2);
    body[0] = 0xff;
    body[1] = 0xfe;
    for (let i = 0; i < source.length; i++) {
      const code = source.charCodeAt(i);
      body[2 + i * 2] = code & 0xff;
      body[2 + i * 2 + 1] = code >> 8;
    }
    expect(readTextFile('reqs.csv', 'text/csv', body)).toBe(source);
  });
});
