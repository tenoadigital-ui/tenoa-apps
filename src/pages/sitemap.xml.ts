import type { APIRoute } from 'astro';
import { DEFAULT_LOCALE, getLocaleInfo, localePath, SUPPORTED_LOCALES } from '../i18n';
import { getAllApps } from '../lib/apps';

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export const GET: APIRoute = async ({ site }) => {
  const origin = site ? site.toString().replace(/\/$/, '') : '';
  const apps = await getAllApps();

  const subPaths: { path: string; lastmod?: string }[] = [
    { path: '' },
    { path: 'guide/' },
    ...apps.flatMap((app) => [
      { path: `apps/${app.slug}/`, lastmod: app.updatedAt },
      { path: `apps/${app.slug}/privacy/`, lastmod: app.updatedAt },
    ]),
  ];

  const urlEntries = subPaths.flatMap(({ path, lastmod }) =>
    SUPPORTED_LOCALES.map((locale) => {
      const loc = `${origin}${localePath(locale, path)}`;
      const alternates = SUPPORTED_LOCALES.map((altLocale) => {
        const href = `${origin}${localePath(altLocale, path)}`;
        const hreflang = getLocaleInfo(altLocale).htmlLang;
        return `    <xhtml:link rel="alternate" hreflang="${escapeXml(hreflang)}" href="${escapeXml(href)}" />`;
      }).join('\n');
      const xDefault = `${origin}${localePath(DEFAULT_LOCALE, path)}`;

      return [
        '  <url>',
        `    <loc>${escapeXml(loc)}</loc>`,
        lastmod ? `    <lastmod>${escapeXml(lastmod)}</lastmod>` : '',
        alternates,
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(xDefault)}" />`,
        '  </url>',
      ]
        .filter(Boolean)
        .join('\n');
    }),
  );

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urlEntries,
    '</urlset>',
    '',
  ].join('\n');

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
