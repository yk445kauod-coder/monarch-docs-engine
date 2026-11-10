import { describe, expect, it, vi } from 'vitest';
import { transcribeAudio, TranscribeError } from '../src/transcribe.js';

const clip = { data: new Uint8Array([1, 2, 3]), mimeType: 'audio/webm' };

const jsonResponse = (body: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;

describe('transcribeAudio', () => {
  it('uses Gemini inline audio when a Gemini key is present', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ candidates: [{ content: { parts: [{ text: '  عرض سعر لشركة النور  ' }] } }] }),
    );
    const text = await transcribeAudio(clip, { geminiApiKey: 'g', fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(text).toBe('عرض سعر لشركة النور');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).toContain('generativelanguage.googleapis.com');
  });

  it('falls back to Groq Whisper when Gemini fails', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, false, 500))
      .mockResolvedValueOnce(jsonResponse({ text: 'فاتورة صيانة' }));
    const text = await transcribeAudio(clip, {
      geminiApiKey: 'g',
      groqApiKey: 'q',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(text).toBe('فاتورة صيانة');
    expect(String(fetchImpl.mock.calls[1][0])).toContain('audio/transcriptions');
  });

  it('throws when no provider is configured', async () => {
    await expect(transcribeAudio(clip, {})).rejects.toBeInstanceOf(TranscribeError);
  });

  it('throws when every provider fails', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'x' }, false, 502));
    await expect(
      transcribeAudio(clip, { geminiApiKey: 'g', groqApiKey: 'q', fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toBeInstanceOf(TranscribeError);
  });
});
