'use strict';

/*
 * Contrôle local avant publication GitHub :
 * vérifie le .gitignore, l'absence de secrets/clés/données utilisateur dans
 * les fichiers suivis potentiels, la cohérence des versions et des permissions Tauri.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const errors = [];

function check(cond, label, detail) {
  if (cond) {
    console.log('PASS - ' + label + (detail ? ' :: ' + detail : ''));
  } else {
    errors.push(label + (detail ? ' :: ' + detail : ''));
    console.log('FAIL - ' + label + (detail ? ' :: ' + detail : ''));
  }
}

// 1. Vérifier la présence et le contenu du .gitignore
const gitignorePath = path.join(ROOT, '.gitignore');
check(fs.existsSync(gitignorePath), 'gitignore-exists');
const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
for (const pattern of [
  'src-tauri/target/',
  'src-tauri/gen/',
  'backup-audit-*/',
  '*.key',
  '*.pem',
  '*.pfx',
  '*.exe',
  '*.sig',
  'Bachecalc_Sauvegarde_*.json',
  'bachecalc.state.*.json',
  '.env'
]) {
  check(gitignore.includes(pattern), 'gitignore-covers-' + pattern);
}

// 2. Cohérence des versions et configuration Tauri v2
const cargoToml = fs.readFileSync(path.join(ROOT, 'src-tauri', 'Cargo.toml'), 'utf8');
const cargoVerMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);
const cargoVersion = cargoVerMatch ? cargoVerMatch[1] : '';

const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const caps = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'capabilities', 'default.json'), 'utf8'));
const indexHtml = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
const desktopVerMatch = indexHtml.match(/var DESKTOP_APP_VERSION = '([^']+)';/);
const desktopVersion = desktopVerMatch ? desktopVerMatch[1] : '';

check(
  cargoVersion === '2.2.4' && tauriConf.version === '2.2.4' && desktopVersion === '2.2.4',
  'versions-aligned-2.2.4',
  `cargo=${cargoVersion}, tauri=${tauriConf.version}, html=${desktopVersion}`
);

const csp = tauriConf.app && tauriConf.app.security && tauriConf.app.security.csp;
check(
  csp && csp['default-src'] === "'self'" && csp['script-src'] === "'self'" && csp['object-src'] === "'none'" && csp['frame-src'] === "'none'",
  'csp-strict'
);
check(
  Array.isArray(caps.permissions) && !caps.permissions.some((p) => p.startsWith('fs:') || p.startsWith('shell:') || p.startsWith('http:') || p.startsWith('updater:') || p.startsWith('process:')),
  'capabilities-minimal',
  JSON.stringify(caps.permissions)
);

const updaterCfg = tauriConf.plugins && tauriConf.plugins.updater;
check(
  Boolean(
    tauriConf.bundle && tauriConf.bundle.createUpdaterArtifacts === true
    && updaterCfg
    && typeof updaterCfg.pubkey === 'string'
    && updaterCfg.pubkey.length >= 40
    && !updaterCfg.pubkey.includes('<')
    && updaterCfg.requireSignedVersion === true
    && Array.isArray(updaterCfg.endpoints)
    && updaterCfg.endpoints.length === 1
    && updaterCfg.endpoints[0] === 'https://github.com/dev2025-dart/calculatrice-baches/releases/latest/download/latest.json'
  ),
  'updater-config-valid'
);

check(
  fs.existsSync(path.join(ROOT, 'src', 'bache-updater.js')),
  'src-updater-present'
);

const workflowText = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
const usesLines = workflowText.match(/^\s*uses:\s*.+$/gm) || [];
check(
  usesLines.length >= 5 && usesLines.every((line) => /@[a-f0-9]{40}(?:\s+#.*)?$/.test(line.trim())),
  'workflow-actions-pinned-sha',
  `${usesLines.length} action(s)`
);

// 3. Scanner les fichiers publiables (hors répertoires ignorés)
const IGNORED_DIRS = new Set(['target', 'gen', 'node_modules', '.git', 'backup-audit-2.1.0', 'data', 'EBWebView']);
const FORBIDDEN_EXTS = new Set(['.key', '.pem', '.pfx', '.p12', '.snk', '.exe', '.msi', '.sig', '.pdf']);
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /untrusted comment:\s*minisign encrypted secret key/i,
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/
];

let scannedCount = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('backup-audit-')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    scannedCount += 1;
    const ext = path.extname(entry.name).toLowerCase();
    if (FORBIDDEN_EXTS.has(ext)) {
      check(false, 'no-forbidden-artifact', path.relative(ROOT, full));
    }
    if (/^(Bachecalc_Sauvegarde_|Bachecalc_Etat_Corrompu_|pre-restore_|bachecalc\.state\.)/i.test(entry.name)) {
      check(false, 'no-user-backup-in-repo', path.relative(ROOT, full));
    }
    if (['.md', '.js', '.json', '.rs', '.toml', '.yml', '.yaml', '.html', '.txt'].includes(ext)) {
      const text = fs.readFileSync(full, 'utf8');
      for (const re of SECRET_PATTERNS) {
        if (re.test(text)) {
          check(false, 'no-secret-pattern', path.relative(ROOT, full));
        }
      }
    }
  }
}

walk(ROOT);
check(scannedCount > 0, 'publishable-tree-scanned', `${scannedCount} files checked`);

if (errors.length > 0) {
  console.error('\nPublish safety failed with ' + errors.length + ' error(s).');
  process.exit(1);
}
console.log('\nPublish safety check PASSED.');
