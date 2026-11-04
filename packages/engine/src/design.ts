/**
 * AI design director.
 *
 * The model does not receive a template. It receives the document content, the
 * brand kit and a catalogue of design skills, and returns a *plan*: a visual
 * direction, the skills it applied, theme tokens and a layout archetype for
 * every slide. The plan is validated against DeckPlanSchema and then handed to
 * the layout engine, which owns all geometry. A rule-based designer produces a
 * sensible plan when no model is configured, so decks always render.
 */
import {
  DeckPlanSchema,
  DESIGN_SKILLS,
  LAYOUT_ARCHETYPES,
  DECK_DIRECTIONS,
  type DeckPlan,
  type DocumentSpec,
  type BrandKit,
  type PlannedSlideInput as PlannedSlide,
  type ThemePlan,
  type LayoutArchetype,
} from '@monarch/schema';
import { skillsPrompt, selectSkills, contextFor, describeSkills, type SelectedSkill } from './design_skills.js';
import { DEFAULT_GEMINI_MODEL, DEFAULT_GROQ_MODEL } from './providers.js';

/** JSON Schema handed to the model so it can only return a valid plan shape. */
export const DESIGN_JSON_SCHEMA = {
  type: 'object',
  properties: {
    direction: { type: 'string', enum: [...DECK_DIRECTIONS] },
    rationale: { type: 'string' },
    skills: { type: 'array', items: { type: 'string', enum: [...DESIGN_SKILLS] } },
    theme: {
      type: 'object',
      properties: {
        background: { type: 'string', enum: ['solid', 'gradient', 'split', 'dark'] },
        accent2: { type: 'string' },
        titleWeight: { type: 'number' },
        scale: { type: 'number' },
        radius: { type: 'number' },
        decoration: { type: 'string', enum: ['none', 'bar', 'tab', 'grid', 'corner'] },
      },
    },
    slides: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          subtitle: { type: 'string' },
          layout: { type: 'string', enum: [...LAYOUT_ARCHETYPES] },
          bullets: { type: 'array', items: { type: 'string' } },
          pairs: {
            type: 'array',
            items: {
              type: 'object',
              properties: { label: { type: 'string' }, value: { type: 'string' } },
              required: ['label', 'value'],
            },
          },
          body: { type: 'string' },
          note: { type: 'string' },
          emphasis: { type: 'string', enum: ['primary', 'accent', 'ink', 'none'] },
        },
        required: ['title', 'layout'],
      },
    },
  },
  required: ['direction', 'slides'],
} as const;

/** Build the design-director prompt from the content, brand and skill catalogue. */
export function buildDesignPrompt(spec: DocumentSpec, brand: BrandKit): string {
  const rtl = spec.language === 'ar';
  const itemLines = spec.items
    .slice(0, 20)
    .map((i) => `- ${i.description} (${i.qty} ${i.uom}${i.unitPrice != null ? `, ${i.unitPrice} ${spec.currency}` : ''})`)
    .join('\n');

  return [
    'You are a presentation design director. Plan a slide deck for the document below.',
    'You decide the visual direction and the layout of every slide — there is no fixed template.',
    'Return JSON only, matching the given schema.',
    '',
    'Rules:',
    `- Choose a direction from: ${DECK_DIRECTIONS.join(', ')}.`,
    `- Choose which design skills to apply from the skill catalogue below. These were pre-selected for this content; apply each one unless it clearly does not fit, and list the ones you applied in "skills".`,
    `- Give every slide a "layout" field, one of: ${LAYOUT_ARCHETYPES.join(', ')}.`,
    '- Use a variety; do not repeat the same layout for every slide.',
    '- Open with a cover archetype (cover-hero or cover-split) and end with a closing archetype (closing-cta or closing-contact).',
    '- Use the stats, timeline, comparison or pricing-table archetype when the content is numeric or comparative.',
    '- Put label/value pairs in "pairs" for stats, timeline, comparison, pricing-table, team and closing-contact.',
    '- Put short lines in "bullets" for bullets, agenda, two-column and process.',
    '- Never invent prices, totals or facts that are not in the content.',
    '- Write slide copy in the document language. Keep bullets short enough to fit one line.',
    '',
    `Design skills to consider:\n${skillsPrompt(selectSkills(contextFor(spec, brand)))}`,
    '',
    `Brand: ${brand.name}. Primary ${brand.primaryColor}, accent ${brand.accentColor}, ink ${brand.inkColor}, surface ${brand.surfaceColor}.`,
    `Arabic font: ${brand.arabicFont}. Latin font: ${brand.latinFont}.`,
    `Language: ${spec.language}${rtl ? ' (right-to-left)' : ''}. Currency: ${spec.currency}.`,
    `Document title: ${spec.title}. Client: ${spec.client.name || 'unknown'}.`,
    spec.paymentTerms ? `Payment terms: ${spec.paymentTerms}.` : '',
    spec.notes ? `Notes: ${spec.notes}.` : '',
    '',
    'Line items:',
    itemLines || '- (none)',
    '',
    spec.slides.length > 0
      ? `The extractor already outlined these slides; you may keep, reorder or rewrite them:\n${spec.slides
          .map((s) => `- ${s.title}: ${s.bullets.join('; ')}`)
          .join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** A model-backed design director. Mirrors ExtractProvider but for plans. */
export interface DesignProvider {
  readonly name: string;
  plan(spec: DocumentSpec, brand: BrandKit): Promise<unknown>;
}

export interface DesignProviderOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const postJson = async (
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

function parseJsonLoose(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/.exec(trimmed);
  const body = fenced?.[1]?.trim() ?? trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  const candidate = start >= 0 && end > start ? body.slice(start, end + 1) : body;
  return JSON.parse(candidate) as Record<string, unknown>;
}

export function geminiDesignProvider(options: DesignProviderOptions): DesignProvider {
  const model = options.model ?? DEFAULT_GEMINI_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: 'gemini-design',
    async plan(spec, brand) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${options.apiKey}`;
      const res = await postJson(
        doFetch,
        url,
        {
          contents: [{ parts: [{ text: buildDesignPrompt(spec, brand) }] }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: DESIGN_JSON_SCHEMA, temperature: 0.6 },
        },
        {},
        options.timeoutMs ?? 25_000,
      );
      if (!res.ok) throw new Error(`gemini-design ${res.status}`);
      const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      return parseJsonLoose(json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}');
    },
  };
}

export function groqDesignProvider(options: DesignProviderOptions): DesignProvider {
  const model = options.model ?? DEFAULT_GROQ_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: 'groq-design',
    async plan(spec, brand) {
      const res = await postJson(
        doFetch,
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model,
          temperature: 0.6,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'You are a presentation design director. Return JSON only.' },
            { role: 'user', content: buildDesignPrompt(spec, brand) },
          ],
        },
        { Authorization: `Bearer ${options.apiKey}` },
        options.timeoutMs ?? 25_000,
      );
      if (!res.ok) throw new Error(`groq-design ${res.status}`);
      const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      return parseJsonLoose(json.choices?.[0]?.message?.content ?? '{}');
    },
  };
}

export function defaultDesignProviders(
  env: { GEMINI_API_KEY?: string; GROQ_API_KEY?: string },
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): DesignProvider[] {
  const providers: DesignProvider[] = [];
  if (env.GEMINI_API_KEY) providers.push(geminiDesignProvider({ apiKey: env.GEMINI_API_KEY, ...options }));
  if (env.GROQ_API_KEY) providers.push(groqDesignProvider({ apiKey: env.GROQ_API_KEY, ...options }));
  return providers;
}

/** Try each design provider in order and return the first valid plan. */
export function chainDesignProvider(providers: DesignProvider[]): DesignProvider {
  if (providers.length === 0) throw new Error('chainDesignProvider needs at least one provider');
  return {
    name: providers.map((p) => p.name).join('->'),
    async plan(spec, brand) {
      let lastError: unknown;
      for (const provider of providers) {
        try {
          return await provider.plan(spec, brand);
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError ?? new Error('all design providers failed');
    },
  };
}

/**
 * Rule-based design director.
 *
 * Reads the content shape and picks a direction and archetypes accordingly: a
 * numeric document leans on stats, a requirements-heavy one on process, and so
 * on. Deterministic, so the fallback deck is reproducible.
 */
export function ruleBasedDesigner(spec: DocumentSpec): DeckPlan {
  const ar = spec.language === 'ar';
  const t = (a: string, b: string) => (ar ? a : b);
  const numeric = spec.items.filter((i) => i.unitPrice != null).length >= 2;
  const manyItems = spec.items.length > 5;

  const direction = numeric ? 'corporate' : manyItems ? 'editorial' : 'minimal';
  const theme: ThemePlan = DeckPlanSchema.shape.theme.parse({
    background: 'solid',
    titleWeight: direction === 'editorial' ? 800 : 700,
    scale: 1,
    radius: 12,
    decoration: 'bar',
  });

  const slides: PlannedSlide[] = [
    {
      title: spec.title,
      subtitle: spec.client.name || spec.serial || '',
      layout: 'cover-hero',
      body: spec.notes ? spec.notes.slice(0, 140) : '',
      emphasis: 'primary',
    },
  ];

  if (spec.items.length > 0) {
    slides.push({
      title: t('نطاق العمل', 'Scope of work'),
      subtitle: t('ما يشمله العرض', 'What this quote covers'),
      layout: 'bullets',
      bullets: spec.items.slice(0, 5).map((i) => `${i.description} — ${i.qty} ${i.uom}`),
      emphasis: 'primary',
    });
  }

  if (spec.items.length > 5) {
    slides.push({
      title: t('بنود إضافية', 'Further items'),
      layout: 'two-column',
      bullets: spec.items.slice(5, 11).map((i) => `${i.description} — ${i.qty} ${i.uom}`),
      emphasis: 'primary',
    });
  }

  if (numeric) {
    const priced = spec.items.filter((i) => i.unitPrice != null);
    slides.push({
      title: t('الأرقام الرئيسية', 'Key numbers'),
      subtitle: t('مأخوذة من بنود العرض', 'Drawn from the line items'),
      layout: 'stats',
      pairs: priced.slice(0, 4).map((i) => ({ label: i.description, value: `${i.unitPrice} ${spec.currency}` })),
      emphasis: 'accent',
    });
  }

  if (spec.requirements.length > 0) {
    slides.push({
      title: t('كيف نغطي المتطلبات', 'How we cover the requirements'),
      layout: 'process',
      bullets: spec.requirements.slice(0, 5).map((r) => r.text),
      emphasis: 'accent',
    });
  }

  if (spec.paymentTerms) {
    slides.push({
      title: t('شروط الدفع', 'Payment terms'),
      layout: 'quote',
      body: spec.paymentTerms,
      emphasis: 'accent',
    });
  }

  slides.push({
    title: t('الخطوة التالية', 'Next step'),
    subtitle: spec.serial || '',
    layout: 'closing-cta',
    body: t('يسعدنا مناقشة العرض وإتمام التعاقد.', 'We would be glad to discuss this quote and proceed.'),
    emphasis: 'accent',
  });

  return DeckPlanSchema.parse({
    direction,
    rationale: t(
      'اختيار قائم على شكل المحتوى: بنود وأرقام وشروط.',
      'Chosen from the content shape: line items, numbers and terms.',
    ),
    skills: selectSkills(contextFor(spec)),
    theme,
    slides,
  });
}

export interface PlanOptions {
  provider?: DesignProvider;
  /** Called when a model plan is rejected and the fallback is used. */
  onFallback?: (error: unknown) => void;
}

/** Where a plan came from: the model, the deterministic fallback, or storage. */
export type PlanSource = 'ai' | 'rules' | 'stored';

export interface PlanResult {
  plan: DeckPlan;
  source: PlanSource;
  /** Why each applied skill was chosen for this document. */
  skills: SelectedSkill[];
}

/**
 * Produce a validated design plan, reporting whether it came from the model or
 * the rule-based designer. A model plan that fails validation, or a model that
 * is unreachable, falls back to the rule-based designer.
 */
export async function planDeckDetailed(
  spec: DocumentSpec,
  brand: BrandKit,
  options: PlanOptions = {},
): Promise<PlanResult> {
  const ctx = contextFor(spec, brand);
  if (options.provider) {
    try {
      const raw = await options.provider.plan(spec, brand);
      const parsed = DeckPlanSchema.safeParse(raw);
      if (parsed.success) {
        return { plan: parsed.data, source: 'ai', skills: describeSkills(parsed.data.skills, ctx) };
      }
      options.onFallback?.(parsed.error);
    } catch (error) {
      options.onFallback?.(error);
    }
  }
  const plan = ruleBasedDesigner(spec);
  return { plan, source: 'rules', skills: describeSkills(plan.skills, ctx) };
}

/** Convenience wrapper that returns only the plan. */
export async function planDeck(
  spec: DocumentSpec,
  brand: BrandKit,
  options: PlanOptions = {},
): Promise<DeckPlan> {
  return (await planDeckDetailed(spec, brand, options)).plan;
}

/** The set of archetypes, exposed for tests and the UI. */
export const ARCHETYPES: readonly LayoutArchetype[] = LAYOUT_ARCHETYPES;
