import { DEFAULT_LOCALE, type Locale } from './config';
import { en, type Messages } from './messages/en';
import { ja } from './messages/ja';

const MESSAGE_MAP: Record<Locale, Messages> = {
  en,
  ja,
};

export function getMessages(locale: Locale): Messages {
  return MESSAGE_MAP[locale] ?? MESSAGE_MAP[DEFAULT_LOCALE];
}

export function interpolate(template: string, vars: Record<string, string | number>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)),
    template,
  );
}

export * from './config';
export type { Messages };
