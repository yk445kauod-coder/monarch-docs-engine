/**
 * Design skills.
 *
 * Each skill is a short, concrete instruction the model applies when planning a
 * deck. They are written as craft guidance, not as templates: the model chooses
 * which skills matter for this content, then expresses the choice through the
 * layout archetypes and theme tokens it returns.
 */
import type { DesignSkill, DocumentSpec, BrandKit, LayoutArchetype } from '@monarch/schema';

export interface SkillSpec {
  id: DesignSkill;
  title: string;
  /** Guidance injected into the planning prompt. */
  guidance: string;
  /** Archetypes this skill most often leads to. */
  favors: LayoutArchetype[];
  /**
   * Why this skill applies to a document, given its shape. Returns null when the
   * skill is not warranted, so selection and explanation share one source.
   */
  reason: (ctx: SkillContext) => string | null;
}

/** The content and brand shape a skill is selected against. */
export interface SkillContext {
  kind: DocumentSpec['kind'];
  language: DocumentSpec['language'];
  itemCount: number;
  pricedCount: number;
  requirementCount: number;
  outlineCount: number;
  hasPaymentTerms: boolean;
  hasDiscount: boolean;
  hasTaxRate: boolean;
  hasLogo: boolean;
  hasWebsite: boolean;
}

export const DESIGN_SKILL_CATALOG: SkillSpec[] = [
  {
    id: 'layout',
    title: 'Layout and hierarchy',
    guidance:
      'Give every slide one clear focal point. Vary density between slides: a hero, then a quiet slide, ' +
      'then a dense one. Never put more than six bullets on a slide; split instead.',
    favors: ['cover-hero', 'bullets', 'two-column', 'image-full'],
    reason: () => 'Every deck needs a focal point and a deliberate rhythm.',
  },
  {
    id: 'typography',
    title: 'Typography',
    guidance:
      'Pick a title weight that matches the direction. Keep body text at a comfortable size and let ' +
      'the title carry the emphasis. Shorten any bullet that would run past two lines.',
    favors: ['cover-split', 'quote', 'agenda'],
    reason: (ctx) =>
      ctx.language === 'ar'
        ? 'Arabic copy needs a face and weight that stay legible at every size.'
        : 'Type carries the hierarchy when there is little colour to work with.',
  },
  {
    id: 'color',
    title: 'Colour',
    guidance:
      'Use the brand primary for structure and the accent for a single highlight per slide. Do not ' +
      'introduce colours outside the brand palette; use a second accent only when the brand has one.',
    favors: ['stats', 'pricing-table', 'comparison'],
    reason: () => 'The deck must stay inside the brand palette.',
  },
  {
    id: 'imagery',
    title: 'Imagery',
    guidance:
      'Prefer one full-bleed visual over several small ones. When there is no usable image, use the ' +
      'logo on a brand field instead of leaving an empty frame.',
    favors: ['image-full', 'cover-hero', 'team'],
    reason: (ctx) =>
      ctx.hasLogo || ctx.hasWebsite
        ? 'The brand has a logo or site, so real imagery is available.'
        : null,
  },
  {
    id: 'data-viz',
    title: 'Data and numbers',
    guidance:
      'Turn quantities into a small number of big figures with a label each. Use the stats or ' +
      'pricing-table archetype rather than a paragraph of numbers.',
    favors: ['stats', 'pricing-table'],
    reason: (ctx) =>
      ctx.pricedCount >= 2
        ? `The document prices ${ctx.pricedCount} lines, so the numbers deserve big figures.`
        : null,
  },
  {
    id: 'narrative',
    title: 'Narrative',
    guidance:
      'Order the deck as a story: context, then what we propose, then proof, then the ask. Use the ' +
      'closing slide for the single number that matters and a clear next step.',
    favors: ['process', 'timeline', 'closing-cta'],
    reason: (ctx) =>
      ctx.requirementCount > 0 || ctx.outlineCount > 0
        ? 'There are requirements or an outline to carry through as a story.'
        : ctx.itemCount > 4
          ? 'A long scope reads better as a sequence than a list.'
          : null,
  },
  {
    id: 'accessibility',
    title: 'Accessibility',
    guidance:
      'Keep contrast high: dark ink on light surfaces, or white on the brand field. Never place the ' +
      'accent colour on the primary colour as text.',
    favors: ['bullets', 'two-column'],
    reason: () => 'Contrast and reading order have to hold on every surface.',
  },
  {
    id: 'motion',
    title: 'Motion and emphasis',
    guidance:
      'Reserve emphasis for one element per slide. The interactive web deck reveals slides one at a ' +
      'time; do not rely on animation to carry meaning.',
    favors: ['cover-hero', 'closing-cta'],
    reason: (ctx) =>
      ctx.kind === 'slides' ? 'An interactive deck reveals one slide at a time.' : null,
  },
];

const byId = new Map(DESIGN_SKILL_CATALOG.map((s) => [s.id, s]));

export const getSkill = (id: DesignSkill): SkillSpec | undefined => byId.get(id);

/** Skills that always apply: the craft floor every deck is held to. */
const CORE_SKILLS: DesignSkill[] = ['layout', 'typography', 'color'];

/** Read the content and brand shape a skill is chosen against. */
export function contextFor(spec: DocumentSpec, brand?: BrandKit): SkillContext {
  return {
    kind: spec.kind,
    language: spec.language,
    itemCount: spec.items.length,
    pricedCount: spec.items.filter((i) => i.unitPrice != null).length,
    requirementCount: spec.requirements.length,
    outlineCount: spec.slides.length,
    hasPaymentTerms: Boolean(spec.paymentTerms),
    hasDiscount: spec.discount != null,
    hasTaxRate: spec.taxRate != null,
    hasLogo: Boolean(brand?.logoUrl),
    hasWebsite: Boolean(brand?.website),
  };
}

/**
 * Choose the skills that apply to this document. The core craft skills are
 * always kept; the rest are added only when the content or brand warrants them,
 * so the planner prompt stays focused instead of listing every skill every time.
 */
export function selectSkills(ctx: SkillContext): DesignSkill[] {
  const chosen: DesignSkill[] = [...CORE_SKILLS];
  for (const skill of DESIGN_SKILL_CATALOG) {
    if (chosen.includes(skill.id)) continue;
    if (skill.reason(ctx)) chosen.push(skill.id);
  }
  return chosen;
}

/** The reason a skill was selected, or a generic note when it always applies. */
export function skillRationale(ctx: SkillContext, id: DesignSkill): string {
  const skill = byId.get(id);
  return skill?.reason(ctx) ?? 'Always applies.';
}

/** A skill plus the reason it was chosen, for the API and the UI. */
export interface SelectedSkill {
  id: DesignSkill;
  title: string;
  reason: string;
}

/** Explain a chosen skill set against a document, so a human can see the why. */
export function describeSkills(skills: DesignSkill[], ctx: SkillContext): SelectedSkill[] {
  return skills.map((id) => ({
    id,
    title: byId.get(id)?.title ?? id,
    reason: skillRationale(ctx, id),
  }));
}

/** The full catalogue with guidance, for discovery in the UI or via MCP. */
export function skillCatalog(): { id: DesignSkill; title: string; guidance: string; favors: LayoutArchetype[] }[] {
  return DESIGN_SKILL_CATALOG.map((s) => ({
    id: s.id,
    title: s.title,
    guidance: s.guidance,
    favors: s.favors,
  }));
}

/** The skill guidance block appended to the planning prompt. */
export function skillsPrompt(skills: DesignSkill[]): string {
  const chosen = skills.length > 0 ? skills : CORE_SKILLS;
  return chosen
    .map((id) => {
      const spec = byId.get(id);
      return spec ? `- ${spec.title}: ${spec.guidance}` : '';
    })
    .filter(Boolean)
    .join('\n');
}
