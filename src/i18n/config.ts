export interface LocaleDefinition {
  code: string;
  htmlLang: string;
  bcp47: string;
  ogLocale: string;
  nativeName: string;
  englishName: string;
  dir: 'ltr' | 'rtl';
}

/**
 * Worldwide i18n registry.
 * To add a new site language (e.g. 'es', 'fr', 'de', 'ko', 'zh-hans', 'ar'):
 * 1. Add its definition here and in astro.config.mjs (`i18n.locales`).
 * 2. Create `src/i18n/messages/<code>.ts` and register it in `src/i18n/index.ts`.
 * 3. Add optional `<code>` blocks in `src/data/apps/*.json` (untranslated entries fall back to `en` -> `ja`).
 */
export const LOCALES = {
  en: {
    code: 'en',
    htmlLang: 'en',
    bcp47: 'en-US',
    ogLocale: 'en_US',
    nativeName: 'English',
    englishName: 'English',
    dir: 'ltr',
  },
  ja: {
    code: 'ja',
    htmlLang: 'ja',
    bcp47: 'ja-JP',
    ogLocale: 'ja_JP',
    nativeName: '日本語',
    englishName: 'Japanese',
    dir: 'ltr',
  },
} as const satisfies Record<string, LocaleDefinition>;

export type Locale = keyof typeof LOCALES;

export const DEFAULT_LOCALE: Locale = 'en';
export const SUPPORTED_LOCALES: Locale[] = Object.keys(LOCALES) as Locale[];

export function isValidLocale(value: string | undefined): value is Locale {
  return Boolean(value && value in LOCALES);
}

export function getLocaleInfo(locale: Locale): LocaleDefinition {
  return LOCALES[locale] ?? LOCALES[DEFAULT_LOCALE];
}

/**
 * Prefix any relative asset or page path with Astro's BASE_URL so the site
 * works identically on custom domains and GitHub Pages subpaths (/repo-name/).
 */
export function withBase(path: string): string {
  const rawBase = import.meta.env.BASE_URL || '/';
  const normalizedBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const cleanPath = path.replace(/^\/+/, '');
  return `${normalizedBase}${cleanPath}`;
}

/**
 * Resolve either an external URL (https://...) or an internal site-relative path
 * (e.g. "web/timecard-ocr/") so embedded PWAs work identically in local dev and on GitHub Pages subpaths.
 */
export function resolveAppUrl(url: string | undefined): string {
  const trimmed = url?.trim();
  if (!trimmed) return '';
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) return trimmed;
  return withBase(trimmed);
}

/** Build a localized page path (e.g. localePath('ja', 'apps/yadoboard/')). */
export function localePath(locale: Locale, subPath = ''): string {
  const cleanSub = subPath.replace(/^\/+/, '');
  if (!cleanSub) {
    return withBase(`${locale}/`);
  }
  const trailing = cleanSub.endsWith('/') || cleanSub.includes('.') ? cleanSub : `${cleanSub}/`;
  return withBase(`${locale}/${trailing}`);
}

/** Pick localized text with graceful fallback: requested locale -> en -> ja -> first available. */
export function pickLocalized<T>(
  record: Record<string, T> | undefined,
  locale: Locale,
  fallback?: T,
): T | undefined {
  if (!record) return fallback;
  if (record[locale] !== undefined) return record[locale];
  if (record[DEFAULT_LOCALE] !== undefined) return record[DEFAULT_LOCALE];
  if (record.ja !== undefined) return record.ja;
  const first = Object.values(record)[0];
  return first !== undefined ? first : fallback;
}

/** Format ISO date (YYYY-MM-DD) using Intl.DateTimeFormat for worldwide localization. */
export function formatDate(isoDate: string, locale: Locale): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  const info = getLocaleInfo(locale);
  return new Intl.DateTimeFormat(info.bcp47, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

/** Readable language names for the "Languages supported inside the app" metadata section. */
export const APP_LANGUAGE_LABELS: Record<string, Record<Locale, string>> = {
  ja: { en: 'Japanese', ja: '日本語' },
  en: { en: 'English', ja: '英語' },
  'zh-Hans': { en: 'Simplified Chinese', ja: '簡体字中国語' },
  'zh-Hant': { en: 'Traditional Chinese', ja: '繁体字中国語' },
  ko: { en: 'Korean', ja: '韓国語' },
  es: { en: 'Spanish', ja: 'スペイン語' },
  fr: { en: 'French', ja: 'フランス語' },
  de: { en: 'German', ja: 'ドイツ語' },
  pt: { en: 'Portuguese', ja: 'ポルトガル語' },
  it: { en: 'Italian', ja: 'イタリア語' },
};

export function formatAppLanguage(code: string, locale: Locale): string {
  return APP_LANGUAGE_LABELS[code]?.[locale] ?? code;
}
