// Builds the session-only variant used for the hosted preview.
// The preview host blocks browser storage APIs in embedded iframes, so this
// build keeps state in window.name for the open tab. `site/` remains the full
// local-first app that saves lists and posts in the browser.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, 'site');
const target = join(root, 'preview-site');

rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });

const storePath = join(target, 'store.js');
const fullStore = readFileSync(storePath, 'utf8');
const stateCode = fullStore.split('\nfunction openDatabase()')[0]
  .split('\n')
  .filter((line) => !/^const (DB_NAME|DB_STORE|DB_KEY|LS_KEY) = /.test(line))
  .join('\n')
  .trimEnd();
const sessionCode = readFileSync(join(root, 'preview', 'store.session.js'), 'utf8').trim();
writeFileSync(storePath, `${stateCode}\n\n${sessionCode}\n`);

const appPath = join(target, 'app.js');
let app = readFileSync(appPath, 'utf8');
const copyChanges = [
  [
    "Fetched posts stay in this browser, so you only need to come back when you want more.",
    "Fetched posts stay for this open tab, so you can return to them until you close it.",
  ],
  [
    "the posts you already have stay in this browser.",
    "the posts you already have stay loaded here.",
  ],
  [
    "Search runs entirely on the posts saved in this browser.",
    "Search runs entirely on the posts loaded here.",
  ],
  [
    "<strong>Local by design</strong>",
    "<strong>Private by design</strong>",
  ],
  [
    "Runs on the posts already saved in this browser.",
    "Runs on the posts already loaded here.",
  ],
  [
    "Backups include every list, saved post, channel detail and archive mark. Restoring replaces what is currently in Trawl. Nothing is uploaded; the file is read in your browser.",
    "Backups include every list, saved post, channel detail and archive mark. Restoring replaces what is currently in Trawl. Nothing is uploaded; the file is read here.",
  ],
  [
    "<p>Channels, posts, archive marks and lists are kept in your browser’s local storage (IndexedDB, with a local-storage fallback). They are not tied to an account and are not sent to Trawl’s fetch helper for safekeeping. The helper is stateless: it retrieves a public page, parses it, returns it, and keeps no posts or channel history.</p>",
    "<p>This embedded preview keeps channels, posts, archive marks and lists only while the tab stays open. The full version runs on your computer and saves them in your browser. Either way they are not tied to an account and are not sent to Trawl’s fetch helper for safekeeping. The helper is stateless: it retrieves a public page, parses it, returns it, and keeps no posts or channel history.</p>",
  ],
];
for (const [from, to] of copyChanges) {
  if (!app.includes(from)) throw new Error(`Preview copy source not found: ${from.slice(0, 60)}`);
  app = app.replace(from, to);
}
writeFileSync(appPath, app);

const htmlPath = join(target, 'index.html');
let html = readFileSync(htmlPath, 'utf8');
const metaFrom = 'Fetch on demand, spot trends, search your archive, and keep your lists in your browser.';
const metaTo = 'Fetch on demand, spot trends, search what you have loaded, and keep your lists in one place.';
if (!html.includes(metaFrom)) throw new Error('Preview meta description source not found');
html = html.replace(metaFrom, metaTo);
writeFileSync(htmlPath, html);

console.log('Built preview-site (session-only build for the hosted preview).');
