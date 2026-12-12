export const SITE_CONFIG = {
  brandName: 'Tenoa Apps',
  developerName: 'Tenoa',
  /** Official GitHub repository URL */
  githubUrl: 'https://github.com/tenoadigital-ui/tenoa-apps',
  /**
   * Google Form URL for inquiries & feedback
   * Example: 'https://docs.google.com/forms/d/e/.../viewform' (or 'https://forms.gle/...')
   */
  contactUrl: '',
  /**
   * Optional Google Form pre-fill parameter for Question 1 ("App Name" short-answer field).
   * Example: 'entry.123456789' — when set, each app page automatically pre-fills its name!
   */
  contactAppEntryId: '',
  /** Open Google Group URL for Google Play Beta / Closed Testing opt-in */
  playBetaCommunityUrl: 'https://groups.google.com/g/naibutester2001',
  themeColor: '#0b7a5c',
} as const;

export function buildContactUrl(appName?: string): string {
  const baseUrl = SITE_CONFIG.contactUrl.trim();
  if (!baseUrl) return '';
  const entryId = SITE_CONFIG.contactAppEntryId.trim();
  if (!appName || !entryId) return baseUrl;

  try {
    const url = new URL(baseUrl);
    url.searchParams.set('usp', 'pp_url');
    url.searchParams.set(entryId, appName);
    return url.toString();
  } catch {
    return baseUrl;
  }
}
