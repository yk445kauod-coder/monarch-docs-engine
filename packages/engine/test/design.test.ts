import { describe, expect, it } from 'vitest';
import { DeckPlanSchema, DocumentSpecSchema, BrandKitSchema, type BrandKit } from '@monarch/schema';
import { layoutDeck, composeDesign, SLIDE_SIZE } from '../src/layout.js';
import { ruleBasedDesigner, planDeck, planDeckDetailed, chainDesignProvider, buildDesignPrompt } from '../src/design.js';
import {
  skillsPrompt,
  DESIGN_SKILL_CATALOG,
  getSkill,
  contextFor,
  selectSkills,
  skillRationale,
} from '../src/design_skills.js';

const brand: BrandKit = BrandKitSchema.parse({
  name: 'Nour Trading',
  primaryColor: '#0B1B3A',
  accentColor: '#F59E0B',
  inkColor: '#111827',
  surfaceColor: '#F8FAFC',
  arabicFont: 'cairo',
  latinFont: 'inter',
});

const spec = (over: Record<string, unknown> = {}) =>
  DocumentSpecSchema.parse({
    kind: 'slides',
    title: 'عرض خدمات الصيانة',
    currency: 'EGP',
    language: 'ar',
    client: { name: 'شركة الأمل' },
    items: [
      { description: 'صيانة مكيفات', qty: 2, uom: 'وحدة', unitPrice: 1500 },
      { description: 'تركيب مروحة', qty: 1, uom: 'وحدة', unitPrice: 850 },
    ],
    paymentTerms: 'دفع 50% مقدماً',
    ...over,
  });

describe('design skill catalogue', () => {
  it('exposes every skill with guidance', () => {
    expect(DESIGN_SKILL_CATALOG.length).toBe(8);
    for (const skill of DESIGN_SKILL_CATALOG) {
      expect(skill.guidance.length).toBeGreaterThan(20);
      expect(skill.favors.length).toBeGreaterThan(0);
    }
  });

  it('builds a prompt block from the chosen skills', () => {
    const prompt = skillsPrompt(['layout', 'color']);
    expect(prompt).toContain('Layout and hierarchy');
    expect(prompt).toContain('Colour');
    expect(prompt).not.toContain('Accessibility');
  });

  it('looks a skill up by id', () => {
    expect(getSkill('data-viz')?.favors).toContain('stats');
  });
});

describe('skill selection', () => {
  it('reads the content shape into a context', () => {
    const ctx = contextFor(spec());
    expect(ctx.itemCount).toBe(2);
    expect(ctx.pricedCount).toBe(2);
    expect(ctx.language).toBe('ar');
    expect(ctx.hasPaymentTerms).toBe(true);
  });

  it('always keeps the core craft skills', () => {
    const chosen = selectSkills(contextFor(spec()));
    expect(chosen).toContain('layout');
    expect(chosen).toContain('typography');
    expect(chosen).toContain('color');
  });

  it('adds data-viz only when the document carries numbers', () => {
    const numeric = selectSkills(contextFor(spec()));
    expect(numeric).toContain('data-viz');
    const unpriced = selectSkills(
      contextFor(spec({ items: [{ description: 'consulting', qty: 1, uom: 'day', unitPrice: null }] })),
    );
    expect(unpriced).not.toContain('data-viz');
  });

  it('adds narrative when there are requirements or many slides', () => {
    const withReqs = selectSkills(
      contextFor(spec({ requirements: [{ text: 'deliver within 30 days' }, { text: 'warranty 1 year' }] })),
    );
    expect(withReqs).toContain('narrative');
  });

  it('adds imagery when the brand has a website or logo', () => {
    const withLogo = selectSkills(contextFor(spec(), { ...brand, logoUrl: 'https://x/y.png' }));
    expect(withLogo).toContain('imagery');
  });

  it('explains each selected skill from the context', () => {
    const ctx = contextFor(spec());
    expect(skillRationale(ctx, 'data-viz')).toMatch(/number|figure|price/i);
    expect(skillRationale(ctx, 'layout')).toBeTruthy();
  });

  it('is deterministic and de-duplicated', () => {
    const a = selectSkills(contextFor(spec()));
    const b = selectSkills(contextFor(spec()));
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
  });

  it('feeds the selected skills into the design prompt', () => {
    const prompt = buildDesignPrompt(spec(), brand);
    expect(prompt).toContain('Data and numbers');
  });
});

describe('ruleBasedDesigner', () => {
  it('returns a plan the schema accepts', () => {
    const plan = ruleBasedDesigner(spec());
    expect(DeckPlanSchema.safeParse(plan).success).toBe(true);
  });

  it('opens with a cover and closes with a closing slide', () => {
    const plan = ruleBasedDesigner(spec());
    expect(plan.slides[0].layout).toBe('cover-hero');
    expect(plan.slides.at(-1)?.layout).toBe('closing-cta');
  });

  it('uses stats when the document is numeric', () => {
    const plan = ruleBasedDesigner(spec());
    expect(plan.slides.some((s) => s.layout === 'stats')).toBe(true);
  });

  it('varies the layouts rather than repeating one', () => {
    const plan = ruleBasedDesigner(spec());
    expect(new Set(plan.slides.map((s) => s.layout)).size).toBeGreaterThan(2);
  });

  it('writes English copy for an English document', () => {
    const plan = ruleBasedDesigner(spec({ language: 'en' }));
    expect(plan.slides.some((s) => /Scope of work|Next step/.test(s.title))).toBe(true);
  });

  it('accepts a model that returns pairs as two-element arrays', () => {
    const parsed = DeckPlanSchema.parse({
      direction: 'bold',
      slides: [
        {
          title: 'Contact',
          layout: 'closing-contact',
          pairs: [['الهاتف', '+20 123456789']],
        },
      ],
    });
    expect(parsed.slides[0].pairs[0]).toEqual({ label: 'الهاتف', value: '+20 123456789' });
  });

  it('coerces an unknown direction and skills instead of rejecting the plan', () => {
    const parsed = DeckPlanSchema.parse({
      direction: 'whatever',
      skills: ['layout', 'not-a-skill'],
      slides: [{ title: 'T', layout: 'bullets', bullets: ['a'] }],
    });
    expect(parsed.direction).toBe('corporate');
    expect(parsed.skills).toEqual(['layout', 'typography', 'color']);
  });

  it('infers a layout when the model omits or invents one', () => {
    const parsed = DeckPlanSchema.parse({
      direction: 'bold',
      slides: [
        { title: 'Numbers', pairs: [{ label: 'a', value: '1' }, { label: 'b', value: '2' }] },
        { title: 'Weird', layout: 'centered', bullets: ['x'] },
      ],
    });
    expect(parsed.slides[0].layout).toBe('stats');
    expect(parsed.slides[1].layout).toBe('bullets');
  });

  it('normalises an out-of-range emphasis instead of failing', () => {
    const parsed = DeckPlanSchema.parse({
      direction: 'bold',
      slides: [{ title: 'T', layout: 'bullets', bullets: ['a'], emphasis: 'centered' }],
    });
    expect(parsed.slides[0].emphasis).toBe('primary');
  });
});

describe('planDeck', () => {
  it('falls back to the rule-based designer when the provider fails', async () => {
    const plan = await planDeck(spec(), brand, {
      provider: { name: 'boom', plan: async () => { throw new Error('down'); } },
    });
    expect(plan.slides.length).toBeGreaterThan(2);
  });

  it('falls back when the model returns an invalid plan', async () => {
    let called = false;
    const plan = await planDeck(spec(), brand, {
      provider: { name: 'bad', plan: async () => ({ direction: 'nonsense' }) },
      onFallback: () => { called = true; },
    });
    expect(called).toBe(true);
    expect(plan.direction).toBeDefined();
  });

  it('keeps a valid model plan as-is', async () => {
    const modelPlan = {
      direction: 'bold',
      rationale: 'High contrast for a punchy pitch.',
      skills: ['layout', 'color'],
      theme: { background: 'dark', titleWeight: 900, scale: 1.1, radius: 4, decoration: 'corner' },
      slides: [
        { title: 'Pitch', layout: 'cover-hero', subtitle: 'Acme' },
        { title: 'Why us', layout: 'stats', pairs: [{ label: 'Years', value: '10' }] },
        { title: 'Thanks', layout: 'closing-cta' },
      ],
    };
    const plan = await planDeck(spec(), brand, { provider: { name: 'ok', plan: async () => modelPlan } });
    expect(plan.direction).toBe('bold');
    expect(plan.slides[1].layout).toBe('stats');
  });

  it('round-trips a plan through JSON so a stored plan re-renders identically', async () => {
    // Plan persistence stores the plan as JSON and re-parses it later. If the
    // plan did not survive that round-trip unchanged, a re-render would differ
    // from what the human approved.
    const original = await planDeck(spec(), brand);
    const revived = DeckPlanSchema.parse(JSON.parse(JSON.stringify(original)));
    expect(revived).toEqual(original);
  });

  it('chains providers and uses the first that works', async () => {
    const chain = chainDesignProvider([
      { name: 'a', plan: async () => { throw new Error('x'); } },
      { name: 'b', plan: async () => ({ direction: 'minimal', slides: [{ title: 'T', layout: 'bullets' }] }) },
    ]);
    const plan = await planDeck(spec(), brand, { provider: chain });
    expect(plan.direction).toBe('minimal');
  });

  it('reports whether the plan came from the model or the rules', async () => {
    const ai = await planDeckDetailed(spec(), brand, {
      provider: { name: 'ok', plan: async () => ({ direction: 'playful', slides: [{ title: 'T', layout: 'bullets' }] }) },
    });
    expect(ai.source).toBe('ai');

    const rules = await planDeckDetailed(spec(), brand, {
      provider: { name: 'down', plan: async () => { throw new Error('offline'); } },
    });
    expect(rules.source).toBe('rules');
    expect(rules.plan.slides.length).toBeGreaterThan(2);
  });
});

describe('layoutDeck', () => {
  const plan = ruleBasedDesigner(spec());
  const slides = layoutDeck(plan, { rtl: true });

  const blocksOf = (i: number) => slides[i].blocks;
  const boxes = () => slides.flatMap((s) => s.blocks.map((b) => b.block));

  it('produces one laid-out slide per planned slide', () => {
    expect(slides.length).toBe(plan.slides.length);
  });

  it('keeps every block on the canvas', () => {
    for (const box of boxes()) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(SLIDE_SIZE.width + 0.5);
      expect(box.y + box.h).toBeLessThanOrEqual(SLIDE_SIZE.height + 0.5);
    }
  });

  it('gives every slide at least one block', () => {
    for (const slide of slides) expect(slide.blocks.length).toBeGreaterThan(0);
  });

  it('marks text right-to-left for an Arabic deck', () => {
    const texts = slides.flatMap((s) => s.blocks.filter((b) => b.kind === 'text'));
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect((t as { rtl: boolean }).rtl).toBe(true);
  });

  it('composes the clamped theme so renderers never see an out-of-range value', () => {
    const plan = DeckPlanSchema.parse({
      direction: 'bold',
      theme: { scale: 1.35, radius: 28, titleWeight: 900 },
      slides: [{ title: 'T', layout: 'bullets', bullets: ['a'] }],
    });
    const composed = composeDesign(plan, { rtl: false });
    expect(composed.theme.scale).toBeLessThanOrEqual(1.3);
    expect(composed.theme.radius).toBeLessThanOrEqual(28);
    const title = composed.slides[0].blocks.find((b) => b.kind === 'text') as { size: number };
    expect(title.size).toBeLessThanOrEqual(34 * 1.3 + 1);
  });

  it('lays out every archetype without throwing or leaving the canvas', () => {
    const archetypes = DeckPlanSchema.parse({
      direction: 'editorial',
      slides: [
        { title: 'cover', layout: 'cover-hero', subtitle: 's', body: 'b' },
        { title: 'cover2', layout: 'cover-split', subtitle: 's' },
        { title: 'agenda', layout: 'agenda', bullets: ['a', 'b', 'c'] },
        { title: 'bullets', layout: 'bullets', bullets: ['a', 'b'] },
        { title: 'icons', layout: 'bullets-icons', bullets: ['a', 'b'] },
        { title: 'two', layout: 'two-column', bullets: ['a', 'b', 'c', 'd'] },
        { title: 'stats', layout: 'stats', pairs: [{ label: 'l', value: 'v' }] },
        { title: 'timeline', layout: 'timeline', pairs: [{ label: '1', value: 'v' }] },
        { title: 'compare', layout: 'comparison', pairs: [{ label: 'A', value: '' }, { label: 'B', value: '' }], bullets: ['a', 'b'] },
        { title: 'quote', layout: 'quote', body: 'q' },
        { title: 'image', layout: 'image-full', bullets: ['a'] },
        { title: 'pricing', layout: 'pricing-table', pairs: [{ label: 'x', value: '10' }] },
        { title: 'process', layout: 'process', bullets: ['a', 'b'] },
        { title: 'team', layout: 'team', pairs: [{ label: 'n', value: 'r' }] },
        { title: 'cta', layout: 'closing-cta', body: 'b' },
        { title: 'contact', layout: 'closing-contact', pairs: [{ label: 'e', value: 'x' }] },
      ],
    });
    const laid = layoutDeck(archetypes, { rtl: false });
    expect(laid.length).toBe(16);
    for (const slide of laid) {
      expect(slide.blocks.length).toBeGreaterThan(0);
      for (const block of slide.blocks) {
        expect(block.block.x + block.block.w).toBeLessThanOrEqual(SLIDE_SIZE.width + 0.5);
        expect(block.block.y + block.block.h).toBeLessThanOrEqual(SLIDE_SIZE.height + 0.5);
      }
    }
  });

  it('truncates an overlong bullet instead of overflowing', () => {
    const long = 'ب'.repeat(400);
    const plan2 = DeckPlanSchema.parse({
      direction: 'minimal',
      slides: [{ title: 'T', layout: 'bullets', bullets: [long] }],
    });
    const laid = layoutDeck(plan2, { rtl: true });
    const text = laid[0].blocks.find((b) => b.kind === 'text' && b.text.includes('ب')) as { text: string };
    expect(text.text.length).toBeLessThan(200);
    expect(text.text.endsWith('…')).toBe(true);
  });
});
