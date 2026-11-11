/**
 * LLM extraction providers.
 *
 * The engine only knows the ExtractProvider interface. Each provider here
 * speaks one vendor's API and returns JSON; the shared schema validation in
 * extractDocument is what keeps the model inside its lane.
 */
import { DocumentSpecSchema, type DocumentSpec } from '@monarch/schema';
import { ExtractError, type ExtractInput, type ExtractProvider } from './extract.js';
import { normalizeSpec } from './normalize.js';

/** Default Groq model. Overridable per provider so a key can pick its own. */
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
/** Default Gemini model. The `-lite` tier has the friendliest free-tier limit. */
export const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
/** Default Workers AI model. The cheapest tool-capable text model on the free tier. */
export const DEFAULT_WORKERS_AI_MODEL = '@cf/qwen/qwen3-30b-a3b-fp8';

/**
 * The Cloudflare Workers AI binding, as the engine sees it.
 *
 * Declared structurally so the engine keeps no dependency on
 * `@cloudflare/workers-types`; a Worker's `env.AI` satisfies it.
 */
export interface WorkersAiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

/** Read the assistant text out of a Workers AI result, whichever shape it uses. */
export function workersAiText(out: unknown): string {
  const result = (out ?? {}) as { response?: unknown; choices?: { message?: { content?: unknown } }[] };
  if (typeof result.response === 'string') return result.response;
  const content = result.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content : '{}';
}

/** JSON Schema handed to the model so it cannot invent a different shape. */
export const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    currency: { type: 'string' },
    client: {
      type: 'object',
      properties: { name: { type: 'string' }, address: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } },
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          qty: { type: 'number' },
          uom: { type: 'string' },
          unitPrice: { type: 'number', nullable: true },
          itemNote: { type: 'string' },
        },
        required: ['description', 'qty', 'uom'],
      },
    },
    taxRate: { type: 'number', nullable: true },
    discount: { type: 'number', nullable: true },
    paymentTerms: { type: 'string' },
    validityDays: { type: 'number', nullable: true },
    notes: { type: 'string' },
    date: { type: 'string' },
    dueDate: { type: 'string' },
    poNumber: { type: 'string' },
    amountPaid: { type: 'number', nullable: true },
    declaredTotal: { type: 'number', nullable: true },
    requirements: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    slides: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          bullets: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
        },
        required: ['title'],
      },
    },
    assumptions: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'items'],
} as const;

export function buildPrompt(input: ExtractInput): string {
  return [
    'Extract a structured business document from the text below.',
    input.audio
      ? 'An audio recording is attached. Transcribe it, then extract the document from the transcript.'
      : null,
    'Return JSON only. Never compute or include totals, subtotals, tax amounts, or files.',
    'Use exactly these field names: title, currency, client {name, address, email, phone},',
    'items [{description, qty, uom, unitPrice}], taxRate, discount, paymentTerms, validityDays,',
    'notes, date, dueDate, poNumber, amountPaid, requirements [{text}], assumptions [string].',
    'qty is the quantity and uom is the unit of measure (e.g. "وحدة"); always set both.',
    'Leave unitPrice null when the text does not state a price.',
    'The client is the customer the document is addressed to. Capture its name from anywhere it appears, including inside a sentence such as "عرض سعر لشركة النيل للمقاولات". Always set client.name when a company or person is named; never leave it empty if a name is present.',
    'List anything you inferred in "assumptions".',
    'If the text states explicit requirements (e.g. a checklist or acceptance criteria), copy them verbatim into a "requirements" array.',
    input.kind === 'slides'
      ? 'Also produce a "slides" array: one object per slide with a short title and 3-5 bullets.'
      : 'Do not produce a "slides" array.',
    input.kind === 'invoice'
      ? 'This is an invoice: also extract "dueDate", "poNumber" and "amountPaid" when the text states them.'
      : null,
    `Document kind: ${input.kind}. Language: ${input.language}. Currency: ${input.currency}.`,
    '---',
    input.text,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

/** Strip markdown fences some models wrap around JSON. */
export function parseJsonLoose(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/.exec(trimmed);
  const body = fenced?.[1]?.trim() ?? trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  const candidate = start >= 0 && end > start ? body.slice(start, end + 1) : body;
  return JSON.parse(candidate) as Record<string, unknown>;
}

export interface ProviderOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const postJson = async (
  doFetch: typeof fetch,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

/**
 * An error from a model vendor, carrying the HTTP status and the server's
 * suggested wait. The provider chain uses these to tell a transient condition
 * (429 rate limit, 503 overload) from a permanent one: only the transient ones
 * are worth waiting out and retrying, and only they say how long to wait.
 */
export class ProviderError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  constructor(provider: string, status: number, body: string, retryAfterMs?: number) {
    super(`${provider} ${status}: ${body.slice(0, 300)}`);
    this.name = 'ProviderError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
  /** Transient conditions worth retrying: rate limit and temporary overload. */
  get retryable(): boolean {
    return this.status === 429 || this.status === 503;
  }
}

/** Read a retry delay from a `Retry-After` header or a vendor's prose. */
export function retryDelayFrom(res: Response, body: string): number | undefined {
  const header = res.headers?.get?.('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  }
  // Groq: "Please try again in 26.0925s". Gemini: "Please retry in 12.3s".
  const m = /try again in ([\d.]+)\s*s|retry in ([\d.]+)\s*s/i.exec(body);
  const seconds = m ? Number(m[1] ?? m[2]) : NaN;
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

/** Base64 for the Workers and Node runtimes without Buffer assumptions. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Google Gemini, using a response schema so the model returns JSON. */
export function geminiProvider(options: ProviderOptions): ExtractProvider {
  const model = options.model ?? DEFAULT_GEMINI_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: 'gemini',
    async extract(input) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${options.apiKey}`;
      const parts: Record<string, unknown>[] = [{ text: buildPrompt(input) }];
      // Gemini accepts audio inline, so the same call transcribes and extracts.
      if (input.audio) {
        parts.push({
          inline_data: { mime_type: input.audio.mimeType, data: toBase64(input.audio.data) },
        });
      }
      const res = await postJson(
        doFetch,
        url,
        {
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: EXTRACTION_JSON_SCHEMA },
        },
        {},
        options.timeoutMs ?? 30_000,
      );
      if (!res.ok) throw new Error(`gemini ${res.status}`);
      const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
      return normalizeSpec(parseJsonLoose(text), input);
    },
  };
}

/** Groq, using OpenAI-compatible JSON mode. */
export function groqProvider(options: ProviderOptions): ExtractProvider {
  const model = options.model ?? DEFAULT_GROQ_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: 'groq',
    async extract(input) {
      const res = await postJson(
        doFetch,
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'You extract structured business documents. Return JSON only.' },
            { role: 'user', content: buildPrompt(input) },
          ],
        },
        { Authorization: `Bearer ${options.apiKey}` },
        options.timeoutMs ?? 20_000,
      );
      if (!res.ok) throw new Error(`groq ${res.status}`);
      const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = json.choices?.[0]?.message?.content ?? '{}';
      return normalizeSpec(parseJsonLoose(text), input);
    },
  };
}

/**
 * Cloudflare Workers AI, using the `AI` binding and JSON mode.
 *
 * The binding needs no API key and bills against the account's free daily
 * neuron allowance, so this is the zero-cost primary when no key is configured.
 */
export function workersAiProvider(options: {
  ai: WorkersAiBinding;
  model?: string;
  timeoutMs?: number;
}): ExtractProvider {
  const model = options.model ?? DEFAULT_WORKERS_AI_MODEL;
  return {
    name: 'workers-ai',
    async extract(input) {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('workers-ai timed out')), options.timeoutMs ?? 30_000),
      );
      const out = await Promise.race([
        options.ai.run(model, {
          messages: [
            { role: 'system', content: 'You extract structured business documents. Return JSON only.' },
            { role: 'user', content: buildPrompt(input) },
          ],
          response_format: { type: 'json_object' },
          temperature: 0,
        }),
        timeout,
      ]);
      return normalizeSpec(parseJsonLoose(workersAiText(out)), input);
    },
  };
}

/**
 * Try each provider in order and return the first valid result. A provider
 * that throws *or* returns something the schema rejects is skipped, so a
 * vendor returning malformed JSON degrades to the next provider instead of
 * failing the whole extraction.
 */
export function chainProvider(providers: ExtractProvider[], onFallback?: (name: string, error: unknown) => void): ExtractProvider {
  if (providers.length === 0) throw new Error('chainProvider needs at least one provider');
  return {
    name: providers.map((p) => p.name).join('->'),
    async extract(input) {
      let lastError: unknown;
      for (const provider of providers) {
        try {
          const raw = await provider.extract(input);
          const parsed = DocumentSpecSchema.safeParse(raw);
          if (!parsed.success) {
            lastError = new ExtractError(`provider "${provider.name}" returned an invalid document`, parsed.error);
            console.warn(`extract: ${provider.name} invalid document`, parsed.error.issues.slice(0, 3));
            onFallback?.(provider.name, lastError);
            continue;
          }
          return parsed.data;
        } catch (error) {
          lastError = error;
          console.warn(`extract: ${provider.name} failed`, String(error));
          onFallback?.(provider.name, error);
        }
      }
      throw lastError ?? new Error('all providers failed');
    },
  };
}

/**
 * Build the standard provider chain from what the environment offers.
 *
 * Workers AI goes first when the binding is present: it needs no key and bills
 * the free neuron allowance, so it is the natural zero-cost primary. A
 * configured key then serves as the fallback rather than the first choice.
 */
export function defaultProviders(
  env: {
    GEMINI_API_KEY?: string;
    GROQ_API_KEY?: string;
    GEMINI_MODEL?: string;
    GROQ_MODEL?: string;
    WORKERS_AI_MODEL?: string;
    AI?: WorkersAiBinding;
  },
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): ExtractProvider[] {
  const providers: ExtractProvider[] = [];
  if (env.AI) {
    providers.push(workersAiProvider({ ai: env.AI, model: env.WORKERS_AI_MODEL, timeoutMs: options.timeoutMs }));
  }
  if (env.GEMINI_API_KEY) {
    providers.push(geminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, ...options }));
  }
  if (env.GROQ_API_KEY) {
    providers.push(groqProvider({ apiKey: env.GROQ_API_KEY, model: env.GROQ_MODEL, ...options }));
  }
  return providers;
}

export type { DocumentSpec };
