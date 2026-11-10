/**
 * Voice transcription.
 *
 * The agent pipeline already reads audio inline during extraction, but a voice
 * note sent to the console is a plain message, not a document spec. This turns
 * a clip into text so it can travel the ordinary text path — same audit, same
 * transcript, one code path.
 *
 * Gemini reads audio inline; Groq's Whisper endpoint takes multipart. Both are
 * tried in order and the first non-empty transcript wins.
 */
import { postJson, toBase64, DEFAULT_GEMINI_MODEL } from './providers.js';

export interface AudioClip {
  data: Uint8Array;
  mimeType: string;
}

export interface TranscribeOptions {
  geminiApiKey?: string;
  groqApiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class TranscribeError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'TranscribeError';
  }
}

const LANGUAGE_HINT = 'The speaker is likely speaking Arabic or English. Transcribe verbatim, in the original language, with no commentary or formatting.';

async function viaGemini(clip: AudioClip, apiKey: string, doFetch: typeof fetch, timeoutMs: number): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent?key=${apiKey}`;
  const res = await postJson(
    doFetch,
    url,
    {
      contents: [
        {
          parts: [
            { text: LANGUAGE_HINT },
            { inline_data: { mime_type: clip.mimeType, data: toBase64(clip.data) } },
          ],
        },
      ],
    },
    {},
    timeoutMs,
  );
  if (!res.ok) throw new Error(`gemini ${res.status}`);
  const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim();
}

async function viaGroq(clip: AudioClip, apiKey: string, doFetch: typeof fetch, timeoutMs: number): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([clip.data], { type: clip.mimeType }), 'clip.webm');
  form.append('model', 'whisper-large-v3');
  form.append('response_format', 'json');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`groq ${res.status}`);
    const json = (await res.json()) as { text?: string };
    return (json.text ?? '').trim();
  } finally {
    clearTimeout(timer);
  }
}

/** Transcribe a clip, trying each configured provider in order. */
export async function transcribeAudio(clip: AudioClip, options: TranscribeOptions): Promise<string> {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 45_000;
  const errors: unknown[] = [];

  if (options.geminiApiKey) {
    try {
      const text = await viaGemini(clip, options.geminiApiKey, doFetch, timeoutMs);
      if (text) return text;
    } catch (error) {
      errors.push(error);
    }
  }
  if (options.groqApiKey) {
    try {
      const text = await viaGroq(clip, options.groqApiKey, doFetch, timeoutMs);
      if (text) return text;
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length === 0) throw new TranscribeError('No transcription provider is configured');
  throw new TranscribeError('All transcription providers failed', errors[0]);
}
