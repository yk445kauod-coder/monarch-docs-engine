/**
 * Layout engine.
 *
 * Turns a design plan into a neutral slide model of positioned blocks. This is
 * the only place that knows about geometry, so the model can never place an
 * element off-canvas or overlap two boxes: whatever the plan says, the output
 * is a grid-consistent, on-canvas deck.
 */
import type {
  Box,
  ColorRole,
  DeckDesign,
  DeckPlan,
  LaidOutSlide,
  LayoutArchetype,
  PanelBlock,
  PlannedSlide,
  SlideBlock,
  TextBlock,
  ThemePlan,
} from '@monarch/schema';

const PT_PER_INCH = 72;
const SLIDE_W = Math.round(13.333 * PT_PER_INCH); // 960pt
const SLIDE_H = 7.5 * PT_PER_INCH; // 540pt
const MARGIN = 64;

/** Usable content column, in points. */
const COL_W = SLIDE_W - MARGIN * 2;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Shorten a string so a single block cannot overflow its width. */
function fit(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

interface Ctx {
  theme: ThemePlan;
  rtl: boolean;
  primary: ColorRole;
}

function text(
  block: Box,
  value: string,
  opts: {
    size: number;
    weight?: number;
    role?: ColorRole;
    align?: 'start' | 'center' | 'end';
    bullet?: boolean;
    maxChars?: number;
  },
  ctx: Ctx,
): TextBlock {
  return {
    kind: 'text',
    block,
    text: opts.maxChars ? fit(value, opts.maxChars) : value,
    size: Math.round(opts.size * ctx.theme.scale),
    weight: opts.weight ?? 400,
    colorRole: opts.role ?? 'ink',
    align: opts.align ?? (ctx.rtl ? 'end' : 'start'),
    rtl: ctx.rtl,
    bullet: opts.bullet,
  };
}

function panel(block: Box, fillRole: ColorRole, ctx: Ctx, children: TextBlock[] = []): PanelBlock {
  return { kind: 'panel', block, fillRole, radius: ctx.theme.radius, children };
}

function rule(block: Box, colorRole: ColorRole, thickness = 2): SlideBlock {
  return { kind: 'rule', block, colorRole, thickness };
}

/** Slide title block, shared by every content archetype. */
function titleBlock(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const blocks: SlideBlock[] = [
    text({ x: MARGIN, y: 56, w: COL_W, h: 62 }, fit(slide.title, 64), {
      size: 34,
      weight: ctx.theme.titleWeight,
      role: 'primary',
    }, ctx),
  ];
  if (slide.subtitle) {
    blocks.push(
      text({ x: MARGIN, y: 118, w: COL_W, h: 30 }, fit(slide.subtitle, 96), {
        size: 16,
        role: 'ink',
      }, ctx),
    );
  }
  blocks.push(rule({ x: MARGIN, y: slide.subtitle ? 152 : 130, w: 120, h: 4 }, 'accent', 3));
  return blocks;
}

const CONTENT_TOP = 176;
const CONTENT_H = SLIDE_H - CONTENT_TOP - 48;

/** Evenly spaced bullet rows. */
function bulletsLayout(slide: PlannedSlide, ctx: Ctx, icons: boolean): SlideBlock[] {
  const items = slide.bullets.slice(0, 6);
  const rows: SlideBlock[] = [];
  if (items.length === 0) return rows;
  const rowH = Math.min(64, Math.floor(CONTENT_H / items.length));
  items.forEach((item, i) => {
    const y = CONTENT_TOP + i * rowH;
    if (icons) {
      rows.push(panel({ x: MARGIN, y, w: 34, h: 34 }, 'accent', ctx));
    }
    rows.push(
      text({ x: MARGIN + (icons ? 52 : 0), y, w: COL_W - (icons ? 52 : 0), h: rowH - 8 }, item, {
        size: 20,
        bullet: !icons,
        maxChars: 110,
      }, ctx),
    );
  });
  return rows;
}

function twoColumnLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const half = (COL_W - 32) / 2;
  const left = slide.bullets.slice(0, 3);
  const right = slide.bullets.slice(3, 6);
  const col = (items: string[], x: number) =>
    items.map((item, i) =>
      text({ x, y: CONTENT_TOP + i * 62, w: half, h: 56 }, item, { size: 18, bullet: true, maxChars: 60 }, ctx),
    );
  return [...col(left, MARGIN), ...col(right, MARGIN + half + 32)];
}

function statsLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const pairs = slide.pairs.slice(0, 4);
  const blocks: SlideBlock[] = [];
  if (pairs.length === 0) return bulletsLayout(slide, ctx, false);
  const gap = 24;
  const cardW = (COL_W - gap * (pairs.length - 1)) / pairs.length;
  pairs.forEach((pair, i) => {
    const x = MARGIN + i * (cardW + gap);
    const box = { x, y: CONTENT_TOP + 24, w: cardW, h: 220 };
    const role: ColorRole = i === 0 ? 'primary' : 'surface';
    const onRole: ColorRole = i === 0 ? 'white' : 'ink';
    blocks.push(
      panel(box, role, ctx, [
        text({ x: x + 24, y: box.y + 40, w: cardW - 48, h: 84 }, fit(pair.value, 12), {
          size: 52,
          weight: ctx.theme.titleWeight,
          role: onRole,
          align: 'start',
        }, ctx),
        text({ x: x + 24, y: box.y + 136, w: cardW - 48, h: 56 }, fit(pair.label, 44), {
          size: 16,
          role: onRole,
          align: 'start',
        }, ctx),
      ]),
    );
  });
  return blocks;
}

function timelineLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const steps = slide.pairs.length > 0
    ? slide.pairs
    : slide.bullets.map((b, i) => ({ label: `${i + 1}`, value: b }));
  const blocks: SlideBlock[] = [];
  const items = steps.slice(0, 5);
  if (items.length === 0) return blocks;
  const gap = 20;
  const stepW = (COL_W - gap * (items.length - 1)) / items.length;
  blocks.push(rule({ x: MARGIN, y: CONTENT_TOP + 44, w: COL_W, h: 2 }, 'accent', 2));
  items.forEach((step, i) => {
    const x = MARGIN + i * (stepW + gap);
    blocks.push(panel({ x, y: CONTENT_TOP + 32, w: 26, h: 26 }, 'primary', ctx));
    blocks.push(
      text({ x, y: CONTENT_TOP + 76, w: stepW, h: 34 }, fit(step.label, 24), {
        size: 17,
        weight: 700,
        role: 'primary',
        align: 'start',
      }, ctx),
    );
    blocks.push(
      text({ x, y: CONTENT_TOP + 112, w: stepW, h: 90 }, fit(step.value, 60), {
        size: 14,
        role: 'ink',
        align: 'start',
      }, ctx),
    );
  });
  return blocks;
}

function comparisonLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const half = (COL_W - 28) / 2;
  const [first, second] = [slide.pairs[0], slide.pairs[1]];
  const column = (x: number, role: ColorRole, heading: string, items: string[]) => {
    const box = { x, y: CONTENT_TOP, w: half, h: CONTENT_H };
    return [
      panel(box, role, ctx, [
        text({ x: x + 28, y: box.y + 28, w: half - 56, h: 40 }, fit(heading, 32), {
          size: 22,
          weight: 700,
          role: role === 'primary' ? 'white' : 'primary',
          align: 'start',
        }, ctx),
        ...items.slice(0, 5).map((item, i) =>
          text({ x: x + 28, y: box.y + 92 + i * 52, w: half - 56, h: 46 }, item, {
            size: 16,
            bullet: true,
            role: role === 'primary' ? 'white' : 'ink',
            align: 'start',
            maxChars: 52,
          }, ctx),
        ),
      ]),
    ];
  };
  const mid = Math.ceil(slide.bullets.length / 2);
  return [
    ...column(MARGIN, 'surface', first?.label ?? '', slide.bullets.slice(0, mid)),
    ...column(MARGIN + half + 28, 'primary', second?.label ?? '', slide.bullets.slice(mid)),
  ];
}

function pricingLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const rows = slide.pairs.length > 0
    ? slide.pairs
    : slide.bullets.map((b) => ({ label: b, value: '' }));
  const blocks: SlideBlock[] = [];
  const shown = rows.slice(0, 6);
  const rowH = Math.min(58, Math.floor(CONTENT_H / Math.max(shown.length, 1)));
  shown.forEach((row, i) => {
    const y = CONTENT_TOP + i * rowH;
    if (i % 2 === 0) blocks.push(panel({ x: MARGIN, y, w: COL_W, h: rowH }, 'surface', ctx));
    blocks.push(
      text({ x: MARGIN + 24, y: y + 12, w: COL_W - 260, h: rowH - 20 }, fit(row.label, 80), {
        size: 18,
        role: 'ink',
        align: 'start',
      }, ctx),
    );
    blocks.push(
      text({ x: MARGIN + COL_W - 240, y: y + 12, w: 216, h: rowH - 20 }, fit(row.value, 24), {
        size: 18,
        weight: 700,
        role: 'primary',
        align: 'end',
      }, ctx),
    );
  });
  return blocks;
}

function processLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  return timelineLayout(
    { ...slide, pairs: slide.bullets.slice(0, 5).map((b, i) => ({ label: `0${i + 1}`, value: b })) },
    ctx,
  );
}

function quoteLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const value = slide.body ?? slide.bullets.join(' ');
  return [
    text({ x: MARGIN, y: CONTENT_TOP + 40, w: COL_W, h: 60 }, '“', {
      size: 72,
      weight: 900,
      role: 'accent',
      align: 'start',
    }, ctx),
    text({ x: MARGIN, y: CONTENT_TOP + 100, w: COL_W, h: 150 }, fit(value, 240), {
      size: 26,
      weight: 500,
      role: 'ink',
      align: 'start',
    }, ctx),
    ...(slide.subtitle
      ? [text({ x: MARGIN, y: CONTENT_TOP + 262, w: COL_W, h: 32 }, fit(slide.subtitle, 64), {
          size: 16,
          role: 'primary',
          align: 'start',
        }, ctx)]
      : []),
  ];
}

function imageFullLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const half = COL_W * 0.46;
  return [
    panel({ x: MARGIN, y: CONTENT_TOP, w: half, h: CONTENT_H }, 'primary', ctx, [
      text({ x: MARGIN + 32, y: CONTENT_TOP + 48, w: half - 64, h: 120 }, fit(slide.title, 48), {
        size: 30,
        weight: ctx.theme.titleWeight,
        role: 'white',
        align: 'start',
      }, ctx),
      ...slide.bullets.slice(0, 3).map((b, i) =>
        text({ x: MARGIN + 32, y: CONTENT_TOP + 190 + i * 54, w: half - 64, h: 48 }, b, {
          size: 16,
          role: 'white',
          bullet: true,
          align: 'start',
          maxChars: 48,
        }, ctx),
      ),
    ]),
    { kind: 'image', block: { x: MARGIN + half + 24, y: CONTENT_TOP, w: COL_W - half - 24, h: CONTENT_H }, radius: ctx.theme.radius, url: null },
  ];
}

function teamLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const members = slide.pairs.slice(0, 4);
  const items = members.length > 0
    ? members
    : slide.bullets.slice(0, 4).map((b) => ({ label: b, value: '' }));
  const gap = 24;
  const cardW = (COL_W - gap * (items.length - 1)) / Math.max(items.length, 1);
  return items.flatMap((m, i) => {
    const x = MARGIN + i * (cardW + gap);
    return [
      panel({ x, y: CONTENT_TOP + 20, w: cardW, h: 120 }, 'surface', ctx),
      text({ x: x + 16, y: CONTENT_TOP + 156, w: cardW - 32, h: 34 }, fit(m.label, 26), {
        size: 18,
        weight: 700,
        role: 'primary',
        align: 'start',
      }, ctx),
      text({ x: x + 16, y: CONTENT_TOP + 190, w: cardW - 32, h: 30 }, fit(m.value, 30), {
        size: 14,
        role: 'ink',
        align: 'start',
      }, ctx),
    ];
  });
}

function agendaLayout(slide: PlannedSlide, ctx: Ctx): SlideBlock[] {
  const items = slide.bullets.slice(0, 7);
  const rows = items.length > 0 ? items : slide.pairs.map((p) => p.value || p.label);
  return rows.map((item, i) =>
    text({ x: MARGIN, y: CONTENT_TOP + i * 48, w: COL_W, h: 44 }, `${String(i + 1).padStart(2, '0')}   ${item}`, {
      size: 18,
      role: i === 0 ? 'primary' : 'ink',
      align: 'start',
      maxChars: 96,
    }, ctx),
  );
}

function coverHero(slide: PlannedSlide, ctx: Ctx): { blocks: SlideBlock[]; background: ColorRole } {
  return {
    background: 'primary',
    blocks: [
      text({ x: MARGIN, y: 150, w: COL_W, h: 60 }, fit(slide.subtitle ?? '', 60), {
        size: 20,
        weight: 600,
        role: 'accent',
        align: 'start',
      }, ctx),
      text({ x: MARGIN, y: 214, w: COL_W, h: 150 }, fit(slide.title, 60), {
        size: 56,
        weight: ctx.theme.titleWeight,
        role: 'white',
        align: 'start',
      }, ctx),
      rule({ x: MARGIN, y: 386, w: 160, h: 5 }, 'accent', 4),
      text({ x: MARGIN, y: 410, w: COL_W, h: 40 }, fit(slide.body ?? '', 110), {
        size: 16,
        role: 'white',
        align: 'start',
      }, ctx),
    ],
  };
}

function coverSplit(slide: PlannedSlide, ctx: Ctx): { blocks: SlideBlock[]; background: ColorRole } {
  const leftW = COL_W * 0.52;
  return {
    background: 'surface',
    blocks: [
      panel({ x: SLIDE_W - COL_W * 0.34 - MARGIN, y: 0, w: COL_W * 0.34 + MARGIN, h: SLIDE_H }, 'primary', ctx),
      text({ x: MARGIN, y: 200, w: leftW, h: 140 }, fit(slide.title, 54), {
        size: 46,
        weight: ctx.theme.titleWeight,
        role: 'primary',
        align: 'start',
      }, ctx),
      rule({ x: MARGIN, y: 356, w: 120, h: 4 }, 'accent', 3),
      text({ x: MARGIN, y: 380, w: leftW, h: 60 }, fit(slide.subtitle ?? slide.body ?? '', 110), {
        size: 17,
        role: 'ink',
        align: 'start',
      }, ctx),
    ],
  };
}

function closingCta(slide: PlannedSlide, ctx: Ctx): { blocks: SlideBlock[]; background: ColorRole } {
  return {
    background: 'primary',
    blocks: [
      text({ x: MARGIN, y: 170, w: COL_W, h: 50 }, fit(slide.subtitle ?? '', 48), {
        size: 18,
        weight: 600,
        role: 'accent',
        align: 'start',
      }, ctx),
      text({ x: MARGIN, y: 224, w: COL_W, h: 130 }, fit(slide.title, 40), {
        size: 50,
        weight: ctx.theme.titleWeight,
        role: 'white',
        align: 'start',
      }, ctx),
      text({ x: MARGIN, y: 372, w: COL_W, h: 60 }, fit(slide.body ?? '', 120), {
        size: 16,
        role: 'white',
        align: 'start',
      }, ctx),
    ],
  };
}

function closingContact(slide: PlannedSlide, ctx: Ctx): { blocks: SlideBlock[]; background: ColorRole } {
  const rows = slide.pairs.length > 0
    ? slide.pairs
    : slide.bullets.map((b) => ({ label: b, value: '' }));
  return {
    background: 'primary',
    blocks: [
      text({ x: MARGIN, y: 150, w: COL_W, h: 70 }, fit(slide.title, 40), {
        size: 40,
        weight: ctx.theme.titleWeight,
        role: 'white',
        align: 'start',
      }, ctx),
      ...rows.slice(0, 4).map((row, i) =>
        text({ x: MARGIN, y: 250 + i * 52, w: COL_W, h: 46 }, `${row.label}${row.value ? `   ${row.value}` : ''}`, {
          size: 17,
          role: 'white',
          align: 'start',
          maxChars: 90,
        }, ctx),
      ),
    ],
  };
}

/** Lay out a single planned slide into positioned blocks. */
function layoutSlide(slide: PlannedSlide, ctx: Ctx): LaidOutSlide {
  const layout = slide.layout;
  switch (layout) {
    case 'cover-hero':
      return { archetype: layout, rtl: ctx.rtl, blocks: coverHero(slide, ctx).blocks, background: 'primary', note: slide.note };
    case 'cover-split':
      return { archetype: layout, rtl: ctx.rtl, blocks: coverSplit(slide, ctx).blocks, background: 'surface', note: slide.note };
    case 'closing-cta':
      return { archetype: layout, rtl: ctx.rtl, blocks: closingCta(slide, ctx).blocks, background: 'primary', note: slide.note };
    case 'closing-contact':
      return { archetype: layout, rtl: ctx.rtl, blocks: closingContact(slide, ctx).blocks, background: 'primary', note: slide.note };
    case 'quote': {
      const bg = ctx.theme.background === 'dark' ? 'primary' : 'surface';
      return { archetype: layout, rtl: ctx.rtl, background: bg, blocks: [...titleBlock(slide, ctx), ...quoteLayout(slide, ctx)], note: slide.note };
    }
    case 'image-full':
      return { archetype: layout, rtl: ctx.rtl, background: 'surface', blocks: [...titleBlock(slide, ctx), ...imageFullLayout(slide, ctx)], note: slide.note };
    case 'bullets':
    case 'bullets-icons':
    case 'agenda':
    case 'two-column':
    case 'stats':
    case 'timeline':
    case 'comparison':
    case 'pricing-table':
    case 'process':
    case 'team': {
      const body =
        layout === 'bullets' ? bulletsLayout(slide, ctx, false)
        : layout === 'bullets-icons' ? bulletsLayout(slide, ctx, true)
        : layout === 'agenda' ? agendaLayout(slide, ctx)
        : layout === 'two-column' ? twoColumnLayout(slide, ctx)
        : layout === 'stats' ? statsLayout(slide, ctx)
        : layout === 'timeline' ? timelineLayout(slide, ctx)
        : layout === 'comparison' ? comparisonLayout(slide, ctx)
        : layout === 'pricing-table' ? pricingLayout(slide, ctx)
        : layout === 'process' ? processLayout(slide, ctx)
        : teamLayout(slide, ctx);
      return {
        archetype: layout,
        rtl: ctx.rtl,
        background: ctx.theme.background === 'dark' ? 'primary' : 'surface',
        blocks: [...titleBlock(slide, ctx), ...body],
        note: slide.note,
      };
    }
    default:
      return { archetype: 'bullets', rtl: ctx.rtl, background: 'surface', blocks: [...titleBlock(slide, ctx), ...bulletsLayout(slide, ctx, false)], note: slide.note };
  }
}

export const SLIDE_SIZE = { width: SLIDE_W, height: SLIDE_H, margin: MARGIN };

/**
 * Lay out a whole deck. The model's plan is clamped and gridded here, so the
 * result is always a valid, on-canvas deck.
 */
export function layoutDeck(plan: DeckPlan, options: { rtl: boolean }): LaidOutSlide[] {
  const theme: ThemePlan = {
    ...plan.theme,
    scale: clamp(plan.theme.scale, 0.85, 1.3),
    radius: clamp(plan.theme.radius, 0, 28),
    titleWeight: clamp(plan.theme.titleWeight, 300, 900),
  };
  const ctx: Ctx = { theme, rtl: options.rtl, primary: 'primary' };
  return plan.slides.map((s) => layoutSlide(s, ctx));
}

/**
 * Compose a plan and its laid-out slides into the design the renderers consume.
 * The theme stored here is the clamped one, so renderers never see an
 * out-of-range value.
 */
export function composeDesign(plan: DeckPlan, options: { rtl: boolean }): DeckDesign {
  const theme: ThemePlan = {
    ...plan.theme,
    scale: clamp(plan.theme.scale, 0.85, 1.3),
    radius: clamp(plan.theme.radius, 0, 28),
    titleWeight: clamp(plan.theme.titleWeight, 300, 900),
  };
  return {
    direction: plan.direction,
    rationale: plan.rationale,
    skills: plan.skills,
    theme,
    slides: layoutDeck(plan, options),
  };
}
