import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const localizedTextSchema = z.record(z.string(), z.string());

const changelogEntrySchema = z.object({
  version: z.string(),
  date: z.string(),
  changes: z.array(z.string()),
});

const faqItemSchema = z.object({
  q: z.string(),
  a: z.string(),
});

const appLocaleContentSchema = z.object({
  name: z.string(),
  subtitle: z.string(),
  shortDescription: z.string(),
  description: z.array(z.string()),
  features: z.array(z.string()),
  changelog: z.array(changelogEntrySchema).default([]),
  privacySummary: z.string(),
  privacyDetails: z.array(z.string()),
  permissions: z.array(z.string()).default([]),
  faq: z.array(faqItemSchema).default([]),
});

const apps = defineCollection({
  loader: glob({ pattern: '**/*.json', base: './src/data/apps' }),
  schema: z.object({
    slug: z.string(),
    order: z.number().int().default(100),
    featured: z.boolean().default(false),
    category: z.enum(['senior-life', 'business', 'tools']),
    status: z.enum(['release', 'beta', 'preview']).default('beta'),
    icon: z.string(),
    accentColor: z.string().default('#0b7a5c'),
    packageId: z.string(),
    version: z.string(),
    updatedAt: z.string(),
    sizeLabel: z.string().default('—'),
    supportedAppLanguages: z.array(z.string()).default(['ja']),
    safety: z.object({
      offlineOnly: z.boolean().default(true),
      noAds: z.boolean().default(true),
      noDataCollection: z.boolean().default(true),
      minPermissions: z.boolean().default(true),
    }),
    platforms: z.object({
      android: z.object({
        available: z.boolean().default(true),
        minOs: z.string().optional(),
        playStoreUrl: z.string().optional(),
        playBetaUrl: z.string().optional(),
        playBetaGroupUrl: z.string().optional(),
        apkUrl: z.string().optional(),
        apkSha256: z.string().optional(),
        status: z.enum(['release', 'beta', 'apk-only', 'coming-soon']).default('beta'),
      }),
      ios: z.object({
        available: z.boolean().default(false),
        minOs: z.string().optional(),
        appStoreUrl: z.string().optional(),
        testFlightUrl: z.string().optional(),
        pwaUrl: z.string().optional(),
        pwaNote: localizedTextSchema.optional(),
        cautionNote: localizedTextSchema.optional(),
        status: z.enum(['release', 'testflight', 'pwa', 'browser-companion', 'coming-soon']).default('coming-soon'),
      }),
      web: z
        .object({
          available: z.boolean().default(false),
          url: z.string().optional(),
          note: localizedTextSchema.optional(),
        })
        .optional(),
      windows: z
        .object({
          available: z.boolean().default(false),
          minOs: z.string().optional(),
          exeUrl: z.string().optional(),
          exeSha256: z.string().optional(),
          sizeLabel: z.string().optional(),
          note: localizedTextSchema.optional(),
        })
        .optional(),
    }),
    screenshots: z
      .array(
        z.object({
          src: z.union([z.string(), localizedTextSchema]),
          alt: localizedTextSchema,
          device: z.enum(['phone', 'tablet']).default('phone'),
        }),
      )
      .default([]),
    locales: z.record(z.string(), appLocaleContentSchema),
  }),
});

export const collections = { apps };
