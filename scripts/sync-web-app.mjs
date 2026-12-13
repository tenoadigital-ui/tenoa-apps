/**
 * Reusable helper to import or update a static Web App (PWA) into `public/web/<slug>/`.
 *
 * Usage:
 *   node scripts/sync-web-app.mjs <slug> <source-directory>
 * Example:
 *   node scripts/sync-web-app.mjs timecard-ocr C:\dev\TimecardOcr_web
 *
 * Multi-PWA safeguards applied automatically to the copied files inside WEB_SITE:
 *   1. Excludes repository/dev files (.git, node_modules, README.md, etc.).
 *   2. Ensures `manifest.webmanifest` defines `"id": "./"` so multiple PWAs hosted under
 *      `https://<user>.github.io/<repo>/web/<slug>/` install independently.
 *   3. Scopes `sw.js` cache deletion to `<slug>-` prefixes so one PWA's Service Worker
 *      never deletes another Tenoa PWA's offline caches on the same origin.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const [, , rawSlug, rawSourceDir] = process.argv;

if (!rawSlug || !rawSourceDir) {
  console.error('Usage: node scripts/sync-web-app.mjs <slug> <source-directory>');
  process.exit(1);
}

const slug = rawSlug.trim().toLowerCase();
if (!/^[a-z0-9-]+$/.test(slug)) {
  console.error(`Invalid slug "${rawSlug}". Use lowercase letters, numbers, and hyphens only.`);
  process.exit(1);
}

const sourceDir = path.resolve(rawSourceDir);
const targetDir = path.join(projectRoot, 'public', 'web', slug);

if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
  console.error(`Source directory not found: ${sourceDir}`);
  process.exit(1);
}

const IGNORED_NAMES = new Set([
  '.git',
  '.github',
  '.idea',
  '.vscode',
  '.DS_Store',
  'Thumbs.db',
  'node_modules',
  'README.md',
  'readme.md',
]);

function copyFiltered(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (IGNORED_NAMES.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyFiltered(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

// Replace target directory cleanly so removed files do not linger
if (fs.existsSync(targetDir)) {
  fs.rmSync(targetDir, { recursive: true, force: true });
}
copyFiltered(sourceDir, targetDir);

// Safeguard 1: Ensure manifest.webmanifest has an isolated relative id ("./")
const manifestPath = path.join(targetDir, 'manifest.webmanifest');
if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest.id) {
    const updated = { id: './', ...manifest };
    fs.writeFileSync(manifestPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
    console.log(`[sync-web-app] Added "id": "./" to public/web/${slug}/manifest.webmanifest`);
  }
}

// Safeguard 2: Scope sw.js cache cleanup so other PWAs on the same origin keep their caches
const swPath = path.join(targetDir, 'sw.js');
if (fs.existsSync(swPath)) {
  let sw = fs.readFileSync(swPath, 'utf8');
  const cacheMatch = sw.match(/const\s+CACHE_NAME\s*=\s*["']([^"']+)["']\s*;/);
  if (cacheMatch && !sw.includes('CACHE_PREFIX')) {
    const cacheName = cacheMatch[1];
    const derivedPrefix = cacheName.replace(/v?\d[\w.-]*$/, '') || `${slug}-`;
    const unsafeCleanup = /keys\.filter\(\(\s*k\s*\)\s*=>\s*k\s*!==\s*CACHE_NAME\s*\)/;
    if (unsafeCleanup.test(sw)) {
      sw = sw.replace(
        cacheMatch[0],
        `const CACHE_PREFIX = "${derivedPrefix}";\n${cacheMatch[0]}`,
      );
      sw = sw.replace(
        unsafeCleanup,
        'keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)',
      );
      fs.writeFileSync(swPath, sw, 'utf8');
      console.log(
        `[sync-web-app] Scoped Service Worker cache cleanup to prefix "${derivedPrefix}" in public/web/${slug}/sw.js`,
      );
    }
  }
}

console.log(`[sync-web-app] Synced "${slug}" -> public/web/${slug}/`);
