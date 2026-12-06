/**
 * Known billers whose names appear in many spellings. Ported from consumer main @720f174
 * (src/ai/vendors/menaVendors.ts), cut to the Jordanian entries and the regional services a
 * business uses; the consumer's spending categories are not ported. A match only suggests a
 * canonical name to look for among the business's suppliers; the person picks the supplier.
 *
 * Matching is a case-insensitive substring test; the first alias that matches wins.
 */

interface KnownVendor {
  canonical: string;
  /** Utilities, telecom and subscriptions bill every period. */
  isRecurring: boolean;
  country?: string;
  aliases: string[];
}

const KNOWN_VENDORS: KnownVendor[] = [
  { canonical: 'JEPCO', isRecurring: true, country: 'JO', aliases: ['jepco', 'jordan electric', 'الكهرباء الأردنية', 'كهرباء الأردن'] },
  { canonical: 'Miyahuna', isRecurring: true, country: 'JO', aliases: ['miyahuna', 'مياهنا'] },
  { canonical: 'Zain JO', isRecurring: true, country: 'JO', aliases: ['zain jordan', 'zain jo', 'زين الأردن'] },
  { canonical: 'Orange JO', isRecurring: true, country: 'JO', aliases: ['orange jordan', 'orange jo', 'أورنج الأردن'] },
  { canonical: 'Umniah', isRecurring: true, country: 'JO', aliases: ['umniah', 'أمنية'] },
  { canonical: 'Aramex', isRecurring: false, aliases: ['aramex', 'أرامكس'] },
  { canonical: 'Careem', isRecurring: false, aliases: ['careem', 'كريم'] },
  { canonical: 'Talabat', isRecurring: false, aliases: ['talabat', 'طلبات'] },
  { canonical: 'Carrefour', isRecurring: false, aliases: ['carrefour', 'كارفور'] },
];

export interface VendorMatch {
  canonical: string;
  isRecurring: boolean;
}

export function lookupVendor(raw: string | null | undefined): VendorMatch | null {
  if (!raw) return null;
  const needle = raw.toLowerCase();
  for (const v of KNOWN_VENDORS) {
    if (v.aliases.some(a => needle.includes(a.toLowerCase()))) return { canonical: v.canonical, isRecurring: v.isRecurring };
  }
  return null;
}
