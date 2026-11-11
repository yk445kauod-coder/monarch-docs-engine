import { describe, expect, it, vi } from 'vitest';
import {
  buildPrompt,
  parseJsonLoose,
  geminiProvider,
  groqProvider,
  chainProvider,
  defaultProviders,
} from '../src/providers.js';
import type { ExtractInput } from '../src/extract.js';

const input: ExtractInput = { kind: 'quote', language: 'ar', currency: 'EGP', text: 'صيانة مكيف ٢ وحدة' };

/** A minimal spec the schema accepts, used to stand in for a provider result. */
const validSpec = (title: string) => ({
  kind: 'quote' as const,
  title,
  currency: 'EGP',
  language: 'ar' as const,
  client: { name: 'عميل' },
  items: [{ description: 'صيانة', qty: 2, uom: 'وحدة', unitPrice: 500 }],
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('buildPrompt', () => {
  it('forbids totals and asks for assumptions', () => {
    const prompt = buildPrompt(input);
    expect(prompt).toContain('Never compute or include totals');
    expect(prompt).toContain('assumptions');
  });

  it('asks for slides only when the kind is slides', () => {
    expect(buildPrompt({ ...input, kind: 'slides' })).toContain('"slides" array');
    expect(buildPrompt(input)).toContain('Do not produce a "slides" array');
  });
});

describe('parseJsonLoose', () => {
  it('parses bare json', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
  });

  it('unwraps a fenced json block', () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('ignores prose around the object', () => {
    expect(parseJsonLoose('Here you go:\n{"a":1}\nDone.')).toEqual({ a: 1 });
  });

  it('throws on content with no json', () => {
    expect(() => parseJsonLoose('no json here')).toThrow();
  });
});

describe('geminiProvider', () => {
  it('returns the parsed candidate with input defaults applied', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ candidates: [{ content: { parts: [{ text: '{"title":"عرض","items":[]}' }] } }] }),
    ) as unknown as typeof fetch;
    const provider = geminiProvider({ apiKey: 'k', fetchImpl });
    const out = (await provider.extract(input)) as Record<string, unknown>;
    expect(out.title).toBe('عرض');
    expect(out.kind).toBe('quote');
    expect(out.language).toBe('ar');
    expect(out.currency).toBe('EGP');
  });

  it('throws on a non-ok response', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 429)) as unknown as typeof fetch;
    await expect(geminiProvider({ apiKey: 'k', fetchImpl }).extract(input)).rejects.toThrow('gemini 429');
  });

  it('sends the api key in the url and a response schema', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ candidates: [] })) as unknown as typeof fetch;
    await geminiProvider({ apiKey: 'secret', fetchImpl }).extract(input);
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(String(url)).toContain('key=secret');
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });

  it('sends audio inline when the input carries a clip', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ candidates: [{ content: { parts: [{ text: '{"title":"x","items":[]}' }] } }] }),
    ) as unknown as typeof fetch;
    await geminiProvider({ apiKey: 'k', fetchImpl }).extract({
      ...input,
      audio: { data: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg' },
    });
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    const audioPart = body.contents[0].parts.find((p: Record<string, unknown>) => 'inline_data' in p);
    expect(audioPart.inline_data.mime_type).toBe('audio/mpeg');
    expect(audioPart.inline_data.data).toBe('AQID');
  });

  it('omits the audio part when there is no clip', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ candidates: [] })) as unknown as typeof fetch;
    await geminiProvider({ apiKey: 'k', fetchImpl }).extract(input);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.contents[0].parts).toHaveLength(1);
  });
});

describe('groqProvider', () => {
  it('returns the parsed message content', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: '{"title":"Quote","items":[]}' } }] }),
    ) as unknown as typeof fetch;
    const out = (await groqProvider({ apiKey: 'k', fetchImpl }).extract(input)) as Record<string, unknown>;
    expect(out.title).toBe('Quote');
  });

  it('sends a bearer token and json mode', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ choices: [] })) as unknown as typeof fetch;
    await groqProvider({ apiKey: 'secret', fetchImpl }).extract(input);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer secret');
    expect(JSON.parse((init as RequestInit).body as string).response_format.type).toBe('json_object');
  });

  it('throws on a non-ok response', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 500)) as unknown as typeof fetch;
    await expect(groqProvider({ apiKey: 'k', fetchImpl }).extract(input)).rejects.toThrow('groq 500');
  });
});

describe('chainProvider', () => {
  it('returns the first successful result without calling later providers', async () => {
    const first = { name: 'first', extract: vi.fn(async () => validSpec('first')) };
    const second = { name: 'second', extract: vi.fn(async () => validSpec('second')) };
    const out = await chainProvider([first, second]).extract(input);
    expect(out.title).toBe('first');
    expect(second.extract).not.toHaveBeenCalled();
  });

  it('falls through to the next provider when one throws', async () => {
    const errors: string[] = [];
    const first = { name: 'first', extract: async () => { throw new Error('down'); } };
    const second = { name: 'second', extract: async () => validSpec('second') };
    const out = await chainProvider([first, second], (name) => errors.push(name)).extract(input);
    expect(out.title).toBe('second');
    expect(errors).toEqual(['first']);
  });

  it('falls through when a provider returns a spec the schema rejects', async () => {
    const errors: string[] = [];
    const first = { name: 'first', extract: async () => ({ title: 'no items' }) };
    const second = { name: 'second', extract: async () => validSpec('second') };
    const out = await chainProvider([first, second], (name) => errors.push(name)).extract(input);
    expect(out.title).toBe('second');
    expect(errors).toEqual(['first']);
  });

  it('throws the last error when every provider fails', async () => {
    const first = { name: 'first', extract: async () => { throw new Error('one'); } };
    const second = { name: 'second', extract: async () => { throw new Error('two'); } };
    await expect(chainProvider([first, second]).extract(input)).rejects.toThrow('two');
  });

  it('throws when every provider returns an invalid document', async () => {
    const first = { name: 'first', extract: async () => ({}) };
    const second = { name: 'second', extract: async () => ({}) };
    await expect(chainProvider([first, second]).extract(input)).rejects.toThrow('invalid document');
  });

  it('refuses an empty provider list', () => {
    expect(() => chainProvider([])).toThrow();
  });
});

describe('workersAiProvider', () => {
  it('extracts via the AI binding with JSON mode and no key', async () => {
    const run = vi.fn(async () => ({ response: JSON.stringify(validSpec('عرض')) }));
    const { workersAiProvider } = await import('../src/providers.js');
    const spec = await workersAiProvider({ ai: { run } }).extract(input);
    expect(spec.title).toBe('عرض');
    expect(run).toHaveBeenCalledWith(
      expect.stringContaining('@cf/'),
      expect.objectContaining({ response_format: { type: 'json_object' } }),
    );
  });

  it('reads the OpenAI-style choices response too', async () => {
    const run = vi.fn(async () => ({ choices: [{ message: { content: JSON.stringify(validSpec('عرض')) } }] }));
    const { workersAiProvider } = await import('../src/providers.js');
    const spec = await workersAiProvider({ ai: { run } }).extract(input);
    expect(spec.title).toBe('عرض');
  });
});

describe('defaultProviders', () => {
  it('orders workers-ai first when the binding is present, then gemini, then groq', () => {
    const providers = defaultProviders({ AI: { run: vi.fn() }, GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' });
    expect(providers.map((p) => p.name)).toEqual(['workers-ai', 'gemini', 'groq']);
  });

  it('orders gemini before groq without a binding', () => {
    const providers = defaultProviders({ GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' });
    expect(providers.map((p) => p.name)).toEqual(['gemini', 'groq']);
  });

  it('returns only the providers that have keys', () => {
    expect(defaultProviders({ GROQ_API_KEY: 'q' }).map((p) => p.name)).toEqual(['groq']);
    expect(defaultProviders({}).length).toBe(0);
  });
});
