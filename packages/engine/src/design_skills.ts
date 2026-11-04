/**
 * Design skills.
 *
 * Each skill is a short, concrete instruction the model applies when planning a
 * deck. They are written as craft guidance, not as templates: the model chooses
 * which skills matter for this content, then expresses the choice through the
 * layout archetypes and theme tokens it returns.
 */
import type { DesignSkill, LayoutArchetype } from '@monarch/schema';

export interface SkillSpec {
  id: DesignSkill;
  title: string;
  /** Guidance injected into the planning prompt. */
  guidance: string;
  /** Archetypes this skill most often leads to. */
  favors: LayoutArchetype[];
}

export const DESIGN_SKILL_CATALOG: SkillSpec[] = [
  {
    id: 'layout',
    title: 'Layout and hierarchy',
    guidance:
      'Give every slide one clear focal point. Vary density between slides: a hero, then a quiet slide, ' +
      'then a dense one. Never put more than six bullets on a slide; split instead.',
    favors: ['cover-hero', 'bullets', 'two-column', 'image-full'],
  },
  {
    id: 'typography',
    title: 'Typography',
    guidance:
      'Pick a title weight that matches the direction. Keep body text at a comfortable size and let ' +
      'the title carry the emphasis. Shorten any bullet that would run past two lines.',
    favors: ['cover-split', 'quote', 'agenda'],
  },
  {
    id: 'color',
    title: 'Colour',
    guidance:
      'Use the brand primary for structure and the accent for a single highlight per slide. Do not ' +
      'introduce colours outside the brand palette; use a second accent only when the brand has one.',
    favors: ['stats', 'pricing-table', 'comparison'],
  },
  {
    id: 'imagery',
    title: 'Imagery',
    guidance:
      'Prefer one full-bleed visual over several small ones. When there is no usable image, use the ' +
      'logo on a brand field instead of leaving an empty frame.',
    favors: ['image-full', 'cover-hero', 'team'],
  },
  {
    id: 'data-viz',
    title: 'Data and numbers',
    guidance:
      'Turn quantities into a small number of big figures with a label each. Use the stats or ' +
      'pricing-table archetype rather than a paragraph of numbers.',
    favors: ['stats', 'pricing-table'],
  },
  {
    id: 'narrative',
    title: 'Narrative',
    guidance:
      'Order the deck as a story: context, then what we propose, then proof, then the ask. Use the ' +
      'closing slide for the single number that matters and a clear next step.',
    favors: ['process', 'timeline', 'closing-cta'],
  },
  {
    id: 'accessibility',
    title: 'Accessibility',
    guidance:
      'Keep contrast high: dark ink on light surfaces, or white on the brand field. Never place the ' +
      'accent colour on the primary colour as text.',
    favors: ['bullets', 'two-column'],
  },
  {
    id: 'motion',
    title: 'Motion and emphasis',
    guidance:
      'Reserve emphasis for one element per slide. The interactive web deck reveals slides one at a ' +
      'time; do not rely on animation to carry meaning.',
    favors: ['cover-hero', 'closing-cta'],
  },
];

const byId = new Map(DESIGN_SKILL_CATALOG.map((s) => [s.id, s]));

export const getSkill = (id: DesignSkill): SkillSpec | undefined => byId.get(id);

/** The skill guidance block appended to the planning prompt. */
export function skillsPrompt(skills: DesignSkill[]): string {
  const chosen = skills.length > 0 ? skills : (['layout', 'typography', 'color'] as DesignSkill[]);
  return chosen
    .map((id) => {
      const spec = byId.get(id);
      return spec ? `- ${spec.title}: ${spec.guidance}` : '';
    })
    .filter(Boolean)
    .join('\n');
}
