import { getCollection, type CollectionEntry } from 'astro:content';
import { pickLocalized, type Locale } from '../i18n/config';

export type AppEntry = CollectionEntry<'apps'>;
export type AppData = AppEntry['data'];
export type AppCategory = AppData['category'];

export async function getAllApps(): Promise<AppData[]> {
  const entries = await getCollection('apps');
  return entries.map((e) => e.data).sort((a, b) => a.order - b.order);
}

export function getLatestApp(apps: AppData[]): AppData | undefined {
  if (apps.length === 0) return undefined;
  return [...apps].sort((a, b) => {
    const byDate = b.updatedAt.localeCompare(a.updatedAt);
    if (byDate !== 0) return byDate;
    return b.order - a.order;
  })[0];
}

export function getAppLocaleContent(app: AppData, locale: Locale) {
  const picked = pickLocalized(app.locales, locale);
  if (!picked) {
    throw new Error(`App "${app.slug}" has no locale content defined.`);
  }
  return picked;
}

export function hasIosOrWebSupport(app: AppData): boolean {
  return (
    app.platforms.ios.available ||
    app.platforms.ios.status === 'pwa' ||
    app.platforms.ios.status === 'browser-companion' ||
    app.platforms.ios.status === 'testflight' ||
    app.platforms.ios.status === 'release' ||
    Boolean(app.platforms.web?.available)
  );
}

export function hasPlayBetaOrStore(app: AppData): boolean {
  return (
    app.platforms.android.status === 'beta' ||
    app.platforms.android.status === 'release' ||
    Boolean(app.platforms.android.playBetaUrl) ||
    Boolean(app.platforms.android.playStoreUrl)
  );
}
