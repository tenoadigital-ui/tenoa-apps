export const SITE_CONFIG = {
  brandName: 'Tenoa Apps',
  developerName: 'Tenoa',
  /** Official GitHub repository URL */
  githubUrl: 'https://github.com/tenoadigital-ui/tenoa-apps',
  /**
   * Google Form URL for inquiries & feedback
   */
  contactUrl:
    'https://docs.google.com/forms/d/e/1FAIpQLSeRRN5xhQATcDxAP4DGL-YvnCtS8K3NHx-MF7vdsa4WZW7Okg/viewform',
  /**
   * Google Form pre-fill parameter for Question 1 ("対象アプリ / App Name").
   * Each app page automatically pre-fills its own app name into the form.
   */
  contactAppEntryId: 'entry.1415352535',
  /** Open Google Group URL for Google Play Beta / Closed Testing opt-in */
  playBetaCommunityUrl: 'https://groups.google.com/g/naibutester2001',
  themeColor: '#1f3b5c',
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
