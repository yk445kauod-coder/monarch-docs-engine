/**
 * Font catalogue for documents.
 *
 * Every entry is a Google Font, so the web app can load it with a single CSS
 * request and the PDF path can embed it later. `pdfSafe` marks the faces the
 * PDF renderer can embed today; others fall back to the closest safe face
 * rather than silently rendering boxes.
 */

export type FontScript = 'arabic' | 'latin';
export type FontCategory = 'sans' | 'serif' | 'display' | 'handwriting' | 'mono';

export interface FontDef {
  id: string;
  /** Google Fonts family name. */
  family: string;
  script: FontScript;
  category: FontCategory;
  /** Arabic-capable faces used for RTL documents. */
  rtl: boolean;
  /** True when the PDF renderer can embed this face. */
  pdfSafe: boolean;
  weights: number[];
  /** Short note shown in the picker. */
  note?: string;
}

export const ARABIC_FONTS: FontDef[] = [
  { id: 'ibm-plex-arabic', family: 'IBM Plex Sans Arabic', script: 'arabic', category: 'sans', rtl: true, pdfSafe: true, weights: [100, 200, 300, 400, 500, 600, 700], note: 'متوازن وعصري' },
  { id: 'cairo', family: 'Cairo', script: 'arabic', category: 'sans', rtl: true, pdfSafe: true, weights: [200, 300, 400, 500, 600, 700, 800, 900], note: 'الأكثر شيوعاً' },
  { id: 'tajawal', family: 'Tajawal', script: 'arabic', category: 'sans', rtl: true, pdfSafe: true, weights: [200, 300, 400, 500, 700, 800, 900], note: 'هندسي نظيف' },
  { id: 'almarai', family: 'Almarai', script: 'arabic', category: 'sans', rtl: true, pdfSafe: true, weights: [300, 400, 700, 800], note: 'واضح للفواتير' },
  { id: 'noto-kufi-arabic', family: 'Noto Kufi Arabic', script: 'arabic', category: 'sans', rtl: true, pdfSafe: true, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'كوفي حديث' },
  { id: 'noto-naskh-arabic', family: 'Noto Naskh Arabic', script: 'arabic', category: 'serif', rtl: true, pdfSafe: true, weights: [400, 500, 600, 700], note: 'نسخ كلاسيكي' },
  { id: 'noto-sans-arabic', family: 'Noto Sans Arabic', script: 'arabic', category: 'sans', rtl: true, pdfSafe: true, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'الافتراضي للـ PDF' },
  { id: 'reem-kufi', family: 'Reem Kufi', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700], note: 'عناوين قوية' },
  { id: 'changa', family: 'Changa', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800], note: 'عصري وديناميكي' },
  { id: 'el-messiri', family: 'El Messiri', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700], note: 'أنيق' },
  { id: 'kufam', family: 'Kufam', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700, 800, 900], note: 'عناوين تسويقية' },
  { id: 'harmattan', family: 'Harmattan', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700], note: 'بسيط وواضح' },
  { id: 'miriam-libre', family: 'Miriam Libre', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [400, 700], note: 'مقروء جداً' },
  { id: 'amiri', family: 'Amiri', script: 'arabic', category: 'serif', rtl: true, pdfSafe: false, weights: [400, 700], note: 'تراثي فخم' },
  { id: 'aref-ruqaa', family: 'Aref Ruqaa', script: 'arabic', category: 'serif', rtl: true, pdfSafe: false, weights: [400, 700], note: 'رقعة خطية' },
  { id: 'scheherazade-new', family: 'Scheherazade New', script: 'arabic', category: 'serif', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700], note: 'للنصوص الطويلة' },
  { id: 'lateef', family: 'Lateef', script: 'arabic', category: 'serif', rtl: true, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800], note: 'خفيف ورسمي' },
  { id: 'lemonada', family: 'Lemonada', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [300, 400, 500, 600, 700], note: 'ودود وعرضي' },
  { id: 'lalezar', family: 'Lalezar', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [400], note: 'عريض جداً' },
  { id: 'katibeh', family: 'Katibeh', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [400], note: 'خط يدوي' },
  { id: 'jomhuria', family: 'Jomhuria', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [400], note: 'عناوين ضخمة' },
  { id: 'marhey', family: 'Marhey', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [300, 400, 500, 600, 700], note: 'مرح' },
  { id: 'vazirmatn', family: 'Vazirmatn', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'شبيه بخط الأنظمة' },
  { id: 'alexandria', family: 'Alexandria', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'هندسي محايد' },
  { id: 'rubik-arabic', family: 'Rubik', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [300, 400, 500, 600, 700, 800, 900], note: 'دائري ناعم' },
  { id: 'noto-sans-arabic-display', family: 'Noto Sans Arabic', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [700, 800, 900], note: 'أوزان عرضية' },
  { id: 'alkalami', family: 'Alkalami', script: 'arabic', category: 'handwriting', rtl: true, pdfSafe: false, weights: [400], note: 'قلم يدوي' },
  { id: 'noto-nastaliq', family: 'Noto Nastaliq Urdu', script: 'arabic', category: 'handwriting', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700], note: 'نستعليق' },
  { id: 'gulzar', family: 'Gulzar', script: 'arabic', category: 'serif', rtl: true, pdfSafe: false, weights: [400], note: 'نستعليق مقروء' },
  { id: 'mada', family: 'Mada', script: 'arabic', category: 'sans', rtl: true, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800, 900], note: 'مينيمال' },
  { id: 'markazi-text', family: 'Markazi Text', script: 'arabic', category: 'serif', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700], note: 'صحفي' },
  { id: 'baloo-bhaijaan-2', family: 'Baloo Bhaijaan 2', script: 'arabic', category: 'display', rtl: true, pdfSafe: false, weights: [400, 500, 600, 700, 800], note: 'ودود' },
];

export const LATIN_FONTS: FontDef[] = [
  { id: 'inter', family: 'Inter', script: 'latin', category: 'sans', rtl: false, pdfSafe: true, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'معيار الواجهات' },
  { id: 'noto-sans', family: 'Noto Sans', script: 'latin', category: 'sans', rtl: false, pdfSafe: true, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'الافتراضي للـ PDF' },
  { id: 'ibm-plex-sans', family: 'IBM Plex Sans', script: 'latin', category: 'sans', rtl: false, pdfSafe: true, weights: [100, 200, 300, 400, 500, 600, 700], note: 'تقني' },
  { id: 'source-sans-3', family: 'Source Sans 3', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800, 900], note: 'مؤسسي' },
  { id: 'work-sans', family: 'Work Sans', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'حيوي' },
  { id: 'dm-sans', family: 'DM Sans', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'ناعم' },
  { id: 'manrope', family: 'Manrope', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800], note: 'عصري' },
  { id: 'plus-jakarta-sans', family: 'Plus Jakarta Sans', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800], note: 'ودود' },
  { id: 'outfit', family: 'Outfit', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'هندسي' },
  { id: 'space-grotesk', family: 'Space Grotesk', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [300, 400, 500, 600, 700], note: 'تقني مميز' },
  { id: 'sora', family: 'Sora', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800], note: 'مستقبلي' },
  { id: 'epilogue', family: 'Epilogue', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'تحريري' },
  { id: 'figtree', family: 'Figtree', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [300, 400, 500, 600, 700, 800, 900], note: 'محايد' },
  { id: 'archivo', family: 'Archivo', script: 'latin', category: 'sans', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'قوي' },
  { id: 'playfair-display', family: 'Playfair Display', script: 'latin', category: 'serif', rtl: false, pdfSafe: false, weights: [400, 500, 600, 700, 800, 900], note: 'فخم' },
  { id: 'libre-baskerville', family: 'Libre Baskerville', script: 'latin', category: 'serif', rtl: false, pdfSafe: false, weights: [400, 700], note: 'كتابي' },
  { id: 'lora', family: 'Lora', script: 'latin', category: 'serif', rtl: false, pdfSafe: false, weights: [400, 500, 600, 700], note: 'دافئ' },
  { id: 'source-serif-4', family: 'Source Serif 4', script: 'latin', category: 'serif', rtl: false, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800, 900], note: 'تحريري' },
  { id: 'merriweather', family: 'Merriweather', script: 'latin', category: 'serif', rtl: false, pdfSafe: false, weights: [300, 400, 700, 900], note: 'كلاسيكي' },
  { id: 'fraunces', family: 'Fraunces', script: 'latin', category: 'display', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], note: 'عرضي غني' },
  { id: 'bricolage-grotesque', family: 'Bricolage Grotesque', script: 'latin', category: 'display', rtl: false, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700, 800], note: 'مميز' },
  { id: 'clash-display', family: 'Clash Display', script: 'latin', category: 'display', rtl: false, pdfSafe: false, weights: [200, 300, 400, 500, 600, 700], note: 'عناوين جسورة' },
  { id: 'jetbrains-mono', family: 'JetBrains Mono', script: 'latin', category: 'mono', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700, 800], note: 'أرقام دقيقة' },
  { id: 'ibm-plex-mono', family: 'IBM Plex Mono', script: 'latin', category: 'mono', rtl: false, pdfSafe: false, weights: [100, 200, 300, 400, 500, 600, 700], note: 'جداول' },
];

export const ALL_FONTS: FontDef[] = [...ARABIC_FONTS, ...LATIN_FONTS];

export const findFont = (id: string): FontDef | undefined =>
  ALL_FONTS.find((f) => f.id === id);

/** CSS family list for a font id, falling back to the script default. */
export function fontStack(id: string | undefined, script: FontScript): string {
  const fallback = script === 'arabic' ? 'Noto Sans Arabic' : 'Noto Sans';
  const font = id ? findFont(id) : undefined;
  return `${font?.family ?? fallback}, ${fallback}, system-ui, sans-serif`;
}

/** Google Fonts URL for a set of font ids, used by the web app and DOCX previews. */
export function googleFontsUrl(ids: string[]): string {
  const families = ids
    .map((id) => findFont(id))
    .filter((f): f is FontDef => !!f)
    .map((f) => `family=${f.family.replace(/ /g, '+')}:wght@${f.weights.join(';')}`);
  return `https://fonts.googleapis.com/css2?${[...new Set(families)].join('&')}&display=swap`;
}
