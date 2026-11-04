import { z } from 'zod';

/**
 * Design plan.
 *
 * The AI acts as a design director: it picks a visual direction, chooses which
 * design skills to apply, tunes the theme tokens, and assigns a layout
 * archetype to every slide. It never emits geometry — the layout engine turns
 * the plan into boxes deterministically, so the output stays on-brand and on
 * canvas no matter what the model returns.
 */

export const DECK_DIRECTIONS = [
  'editorial',
  'minimal',
  'bold',
  'corporate',
  'gradient',
  'dark',
  'playful',
  'technical',
] as const;
export type DeckDirection = (typeof DECK_DIRECTIONS)[number];

export const LAYOUT_ARCHETYPES = [
  'cover-hero',
  'cover-split',
  'agenda',
  'bullets',
  'bullets-icons',
  'two-column',
  'stats',
  'timeline',
  'comparison',
  'quote',
  'image-full',
  'pricing-table',
  'process',
  'team',
  'closing-cta',
  'closing-contact',
] as const;
export type LayoutArchetype = (typeof LAYOUT_ARCHETYPES)[number];

export const DESIGN_SKILLS = [
  'layout',
  'typography',
  'color',
  'imagery',
  'data-viz',
  'narrative',
  'accessibility',
  'motion',
] as const;
export type DesignSkill = (typeof DESIGN_SKILLS)[number];

/** Colour roles the AI may fill; each falls back to the brand kit. */
export const ThemePlanSchema = z.object({
  /** Background treatment for content slides. */
  background: z.enum(['solid', 'gradient', 'split', 'dark']).default('solid'),
  /** Surface used behind cards and panels. */
  surface: z.string().optional(),
  /** Optional second accent, used for gradients and data highlights. */
  accent2: z.string().optional(),
  /** Title weight, as a CSS/OOXML numeric weight. */
  titleWeight: z.number().int().min(300).max(900).default(800),
  /** Type scale multiplier, clamped so text never overflows the slide. */
  scale: z.number().min(0.8).max(1.35).default(1),
  /** Corner radius in points, for cards and images. */
  radius: z.number().min(0).max(32).default(12),
  /** Decorative treatment applied to the deck chrome. */
  decoration: z.enum(['none', 'bar', 'tab', 'grid', 'corner']).default('bar'),
});
export type ThemePlan = z.infer<typeof ThemePlanSchema>;

/**
 * A label/value pair. Models sometimes return `["Label", "Value"]` instead of
 * `{ label, value }`, so both shapes are accepted and normalised.
 */
export const PairSchema = z.preprocess((value) => {
  if (Array.isArray(value) && value.length >= 1) {
    return { label: String(value[0] ?? ''), value: String(value[1] ?? '') };
  }
  return value;
}, z.object({ label: z.string(), value: z.string().default('') }));

/**
 * Layout archetype. Models occasionally omit it or invent one, so an unknown
 * value is inferred from the slide's own content instead of failing the plan.
 */
const LayoutSchema = z.preprocess((value) => {
  if (typeof value === 'string' && (LAYOUT_ARCHETYPES as readonly string[]).includes(value)) {
    return value;
  }
  return undefined;
}, z.enum(LAYOUT_ARCHETYPES).optional());

export const PlannedSlideSchema = z
  .object({
    /** Slide heading. */
    title: z.string().min(1),
    /** Sub-heading or eyebrow line. */
    subtitle: z.string().optional(),
    layout: LayoutSchema,
    bullets: z.array(z.string()).default([]),
    /** Short label/value pairs for stats, timeline steps and comparisons. */
    pairs: z.array(PairSchema).default([]),
    /** Supporting paragraph, used by quote and closing layouts. */
    body: z.string().optional(),
    /** Speaker note, not rendered on the slide face. */
    note: z.string().optional(),
    /** Data accent role, resolved by the layout engine. */
    emphasis: z.enum(['primary', 'accent', 'ink', 'none']).catch('primary'),
  })
  .transform((slide, ctx) => ({
    ...slide,
    layout: slide.layout ?? inferLayout(slide, ctx),
  }));
export type PlannedSlide = z.infer<typeof PlannedSlideSchema>;
/**
 * The shape accepted on input. `bullets`/`pairs` are defaulted and `layout` is
 * inferred, so callers may omit them — but `z.input` still marks the defaulted
 * keys as present, so callers would be forced to pass empty arrays. This is the
 * genuinely-optional view the designers and the model actually write against.
 */
export type PlannedSlideInput = Omit<
  z.input<typeof PlannedSlideSchema>,
  'bullets' | 'pairs' | 'layout'
> & { bullets?: string[]; pairs?: { label: string; value: string }[]; layout?: LayoutArchetype };

/** Pick a sensible archetype when the model did not name a valid one. */
function inferLayout(
  slide: { bullets: string[]; pairs: { label: string; value: string }[]; body?: string; subtitle?: string },
  _ctx: z.RefinementCtx,
): LayoutArchetype {
  if (slide.pairs.length >= 2) return 'stats';
  if (slide.pairs.length === 1) return 'bullets-icons';
  if (slide.body && slide.bullets.length === 0) return 'quote';
  if (slide.bullets.length > 4) return 'two-column';
  return 'bullets';
}

export const DeckPlanSchema = z.object({
  /**
   * Visual direction, chosen by the model, shown in the UI. An unrecognised
   * value is coerced rather than rejecting the whole plan.
   */
  direction: z.enum(DECK_DIRECTIONS).catch('corporate'),
  /** One-line rationale for the direction, surfaced for human review. */
  rationale: z.string().default(''),
  /** Design skills the model decided to apply. */
  skills: z.array(z.enum(DESIGN_SKILLS)).catch(['layout', 'typography', 'color']),
  theme: ThemePlanSchema.catch(() => ThemePlanSchema.parse({})),
  slides: z.array(PlannedSlideSchema).min(1),
});
export type DeckPlan = z.infer<typeof DeckPlanSchema>;

/** A resolved box, in points, on the 13.333in x 7.5in slide. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextBlock {
  kind: 'text';
  text: string;
  /** Point size before the theme scale is applied. */
  size: number;
  weight: number;
  colorRole: ColorRole;
  align: 'start' | 'center' | 'end';
  rtl: boolean;
  bullet?: boolean;
  /** Optional per-character emphasis for a leading number in stats. */
  block: Box;
}

export interface PanelBlock {
  kind: 'panel';
  block: Box;
  fillRole: ColorRole;
  radius: number;
  /** Text drawn on top of the panel. */
  children: TextBlock[];
}

export interface RuleBlock {
  kind: 'rule';
  block: Box;
  colorRole: ColorRole;
  /** Stroke thickness in points. */
  thickness: number;
}

export interface ImageBlock {
  kind: 'image';
  block: Box;
  radius: number;
  /** Resolved from the brand kit; may be null when the brand has no logo. */
  url: string | null;
}

export type ColorRole = 'primary' | 'accent' | 'accent2' | 'ink' | 'surface' | 'white';

export type SlideBlock = TextBlock | PanelBlock | RuleBlock | ImageBlock;

/** The neutral slide model both the PPTX and HTML renderers consume. */
export interface LaidOutSlide {
  archetype: LayoutArchetype;
  /** Page background role. */
  background: ColorRole;
  /** Optional gradient end role when the background is a gradient. */
  backgroundEnd?: ColorRole;
  rtl: boolean;
  blocks: SlideBlock[];
  note?: string;
}

export interface DeckDesign {
  direction: DeckDirection;
  rationale: string;
  skills: DesignSkill[];
  theme: ThemePlan;
  slides: LaidOutSlide[];
}
