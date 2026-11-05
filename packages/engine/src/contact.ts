/**
 * Contact links — pure string building for the "talk to the team" surfaces.
 *
 * Every contact method the product advertises goes through here, so the phone
 * number is normalised in one place and a wa.me link can never be built from a
 * number with spaces or a leading `+` that WhatsApp rejects.
 */

/** Digits only, with the country code — the form wa.me expects. */
export function waNumber(phone: string): string {
  return phone.replace(/[^\d]/g, '');
}

/** A wa.me deep link that opens WhatsApp with the message pre-filled. */
export function whatsappHref(phone: string, text = ''): string {
  const digits = waNumber(phone);
  return text ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : `https://wa.me/${digits}`;
}

/** `tel:` href for a number the customer can tap to call. */
export function telHref(phone: string): string {
  const digits = waNumber(phone);
  return `tel:+${digits}`;
}

export interface ContactLink {
  kind: 'whatsapp' | 'email' | 'phone' | 'inapp';
  label: string;
  href: string;
  /** Arabic one-liner shown under the label. */
  hint: string;
}

/**
 * The full set of contact methods, in the order the product should show them:
 * the in-app inbox first (it is two-way and tracked), then WhatsApp, then email.
 */
export function buildContactLinks(input: {
  whatsapp: string;
  email: string;
  phone?: string;
  message?: string;
}): ContactLink[] {
  const links: ContactLink[] = [
    {
      kind: 'inapp',
      label: 'راسلنا من داخل المنصة',
      href: '#contact',
      hint: 'أسرع طريقة — الرسالة بتوصل للفريق وليها سجل ومتابعة.',
    },
  ];
  if (input.whatsapp) {
    links.push({
      kind: 'whatsapp',
      label: 'واتساب',
      href: whatsappHref(input.whatsapp, input.message ?? ''),
      hint: 'للاستفسار السريع وتفعيل الباقة.',
    });
  }
  if (input.email) {
    links.push({
      kind: 'email',
      label: 'البريد الإلكتروني',
      href: `mailto:${input.email}${input.message ? `?subject=${encodeURIComponent(input.message)}` : ''}`,
      hint: 'للتفاصيل والملفات والمرفقات.',
    });
  }
  if (input.phone) {
    links.push({ kind: 'phone', label: 'اتصال هاتفي', href: telHref(input.phone), hint: 'لو محتاج تكلم حد فوراً.' });
  }
  return links;
}
