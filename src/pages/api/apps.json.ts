import type { APIRoute } from 'astro';
import { SITE_CONFIG } from '../../config/site';
import { SUPPORTED_LOCALES } from '../../i18n';
import { getAllApps } from '../../lib/apps';

export const GET: APIRoute = async () => {
  const apps = await getAllApps();

  const payload = {
    store: SITE_CONFIG.brandName,
    developer: SITE_CONFIG.developerName,
    generatedAt: new Date().toISOString(),
    supportedSiteLocales: SUPPORTED_LOCALES,
    apps: apps.map((app) => ({
      slug: app.slug,
      packageId: app.packageId,
      category: app.category,
      status: app.status,
      version: app.version,
      updatedAt: app.updatedAt,
      sizeLabel: app.sizeLabel,
      icon: app.icon,
      supportedAppLanguages: app.supportedAppLanguages,
      safety: app.safety,
      platforms: app.platforms,
      names: Object.fromEntries(
        Object.entries(app.locales).map(([code, content]) => [code, content.name]),
      ),
      subtitles: Object.fromEntries(
        Object.entries(app.locales).map(([code, content]) => [code, content.subtitle]),
      ),
    })),
  };

  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
};
