/**
 * Arabic text shaping for PDF output.
 *
 * PDF text operators lay glyphs out left to right with no shaping or bidi
 * awareness. Arabic needs two transforms before it can be drawn:
 *   1. contextual joining -> Unicode Arabic Presentation Forms-B
 *   2. logical -> visual reordering (RTL runs reversed, numbers kept LTR)
 */

type Forms = [isolated: number, final: number, initial: number, medial: number];

const NONE = -1;

// codepoint -> [isolated, final, initial, medial]
const FORMS: Record<number, Forms> = {
  0x0621: [0xfe80, NONE, NONE, NONE],
  0x0622: [0xfe81, 0xfe82, NONE, NONE],
  0x0623: [0xfe83, 0xfe84, NONE, NONE],
  0x0624: [0xfe85, 0xfe86, NONE, NONE],
  0x0625: [0xfe87, 0xfe88, NONE, NONE],
  0x0626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c],
  0x0627: [0xfe8d, 0xfe8e, NONE, NONE],
  0x0628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92],
  0x0629: [0xfe93, 0xfe94, NONE, NONE],
  0x062a: [0xfe95, 0xfe96, 0xfe97, 0xfe98],
  0x062b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c],
  0x062c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0],
  0x062d: [0xfea1, 0xfea2, 0xfea3, 0xfea4],
  0x062e: [0xfea5, 0xfea6, 0xfea7, 0xfea8],
  0x062f: [0xfea9, 0xfeaa, NONE, NONE],
  0x0630: [0xfeab, 0xfeac, NONE, NONE],
  0x0631: [0xfead, 0xfeae, NONE, NONE],
  0x0632: [0xfeaf, 0xfeb0, NONE, NONE],
  0x0633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4],
  0x0634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8],
  0x0635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc],
  0x0636: [0xfebd, 0xfebe, 0xfebf, 0xfec0],
  0x0637: [0xfec1, 0xfec2, 0xfec3, 0xfec4],
  0x0638: [0xfec5, 0xfec6, 0xfec7, 0xfec8],
  0x0639: [0xfec9, 0xfeca, 0xfecb, 0xfecc],
  0x063a: [0xfecd, 0xfece, 0xfecf, 0xfed0],
  0x0641: [0xfed1, 0xfed2, 0xfed3, 0xfed4],
  0x0642: [0xfed5, 0xfed6, 0xfed7, 0xfed8],
  0x0643: [0xfed9, 0xfeda, 0xfedb, 0xfedc],
  0x0644: [0xfedd, 0xfede, 0xfedf, 0xfee0],
  0x0645: [0xfee1, 0xfee2, 0xfee3, 0xfee4],
  0x0646: [0xfee5, 0xfee6, 0xfee7, 0xfee8],
  0x0647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec],
  0x0648: [0xfeed, 0xfeee, NONE, NONE],
  0x0649: [0xfeef, 0xfef0, NONE, NONE],
  0x064a: [0xfef1, 0xfef2, 0xfef3, 0xfef4],
};

// lam + alef -> ligature [isolated, final]
const LAM_ALEF: Record<number, [number, number]> = {
  0x0622: [0xfef5, 0xfef6],
  0x0623: [0xfef7, 0xfef8],
  0x0625: [0xfef9, 0xfefa],
  0x0627: [0xfefb, 0xfefc],
};

const LAM = 0x0644;

const isDiacritic = (cp: number): boolean =>
  (cp >= 0x064b && cp <= 0x065f) || cp === 0x0670 || cp === 0x06d6 || cp === 0x0640;

const isArabic = (cp: number): boolean =>
  (cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0xfe70 && cp <= 0xfeff);

const forms = (cp: number): Forms | undefined => FORMS[cp];

/** True when the letter can connect to the letter that follows it (logical). */
const joinsForward = (cp: number): boolean => {
  const f = forms(cp);
  return !!f && f[2] !== NONE;
};

/** True when the letter can connect to the letter that precedes it (logical). */
const joinsBackward = (cp: number): boolean => {
  const f = forms(cp);
  return !!f && f[1] !== NONE;
};

/** Contextual joining to Arabic Presentation Forms-B. */
export function shapeArabic(input: string): string {
  const chars = Array.from(input);
  const out: string[] = [];

  const prevLetter = (i: number): number | null => {
    for (let j = i - 1; j >= 0; j--) {
      const cp = chars[j]!.codePointAt(0)!;
      if (isDiacritic(cp)) continue;
      return cp;
    }
    return null;
  };
  const nextLetter = (i: number): number | null => {
    for (let j = i + 1; j < chars.length; j++) {
      const cp = chars[j]!.codePointAt(0)!;
      if (isDiacritic(cp)) continue;
      return cp;
    }
    return null;
  };

  for (let i = 0; i < chars.length; i++) {
    const cp = chars[i]!.codePointAt(0)!;

    if (cp === LAM) {
      const next = nextLetter(i);
      const lig = next !== null ? LAM_ALEF[next] : undefined;
      if (lig) {
        const prev = prevLetter(i);
        const connect = prev !== null && joinsForward(prev);
        out.push(String.fromCodePoint(connect ? lig[1] : lig[0]));
        // Skip the alef (and any diacritics attached to it).
        i++;
        while (i + 1 < chars.length && isDiacritic(chars[i + 1]!.codePointAt(0)!)) i++;
        continue;
      }
    }

    const f = forms(cp);
    if (!f) {
      out.push(chars[i]!);
      continue;
    }

    const prev = prevLetter(i);
    const next = nextLetter(i);
    const connectPrev = prev !== null && joinsForward(prev);
    const connectNext = next !== null && joinsBackward(next);

    if (connectPrev && connectNext && f[3] !== NONE) out.push(String.fromCodePoint(f[3]));
    else if (connectPrev && f[1] !== NONE) out.push(String.fromCodePoint(f[1]));
    else if (connectNext && f[2] !== NONE) out.push(String.fromCodePoint(f[2]));
    else out.push(String.fromCodePoint(f[0]));
  }

  return out.join('');
}

const isRtlChar = (cp: number): boolean =>
  isArabic(cp) ||
  (cp >= 0xfb1d && cp <= 0xfdff) ||
  cp === 0x200f ||
  cp === 0x061c;

const isNeutral = (ch: string): boolean => /[\s\u00a0]/.test(ch);
const isLtrChar = (cp: number): boolean =>
  !isRtlChar(cp) && !isNeutral(String.fromCodePoint(cp));

interface Run {
  text: string;
  rtl: boolean;
  neutral: boolean;
}

function tokenize(text: string): Run[] {
  const runs: Run[] = [];
  let current = '';
  let kind: 'rtl' | 'ltr' | 'neutral' | null = null;

  const flush = () => {
    if (current) runs.push({ text: current, rtl: kind === 'rtl', neutral: kind === 'neutral' });
    current = '';
  };

  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const next: 'rtl' | 'ltr' | 'neutral' = isRtlChar(cp) ? 'rtl' : isNeutral(ch) ? 'neutral' : 'ltr';
    if (kind === null) kind = next;
    else if (kind !== next) {
      flush();
      kind = next;
    }
    current += ch;
  }
  flush();
  return runs;
}

/**
 * Reorder shaped text into visual order for a left-to-right PDF renderer.
 * Neutral runs inherit the direction of their surroundings so spaces land
 * between the correct words.
 */
export function toVisualOrder(text: string): string {
  const runs = tokenize(text);

  // Give each neutral run a direction from the nearest non-neutral neighbour.
  for (let i = 0; i < runs.length; i++) {
    if (!runs[i]!.neutral) continue;
    let before: Run | undefined;
    for (let j = i - 1; j >= 0; j--) if (!runs[j]!.neutral) { before = runs[j]; break; }
    let after: Run | undefined;
    for (let j = i + 1; j < runs.length; j++) if (!runs[j]!.neutral) { after = runs[j]; break; }
    const rtl = (before ?? after)?.rtl ?? true;
    runs[i]!.rtl = rtl;
  }

  const reversed = [...runs].reverse();
  return reversed
    .map((run) => (run.rtl ? Array.from(run.text).reverse().join('') : run.text))
    .join('');
}

/** Shape then reorder: the string to hand to a left-to-right PDF text call. */
export function shapeForPdf(text: string, direction: 'rtl' | 'ltr' = 'rtl'): string {
  const shaped = shapeArabic(text);
  return direction === 'rtl' ? toVisualOrder(shaped) : shaped;
}

/**
 * Approximate advance width for layout. Arabic presentation forms are narrow
 * on average; this is used for truncation and wrapping decisions only.
 */
export function estimateWidth(text: string, size: number): number {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (isNeutral(ch)) units += 0.28;
    else if (cp >= 0x30 && cp <= 0x39) units += 0.56;
    else if (isArabic(cp) || (cp >= 0xfb1d && cp <= 0xfeff)) units += 0.52;
    else if (/[A-Z]/.test(ch)) units += 0.68;
    else units += 0.56;
  }
  return units * size;
}
