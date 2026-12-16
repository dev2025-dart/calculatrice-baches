/*
 * Prototype du coordinateur de mise à jour pour Calculatrice Bâches (Tauri v2).
 *
 * Ce module définit le contrat frontend <-> backend Rust pour `tauri-plugin-updater` :
 *   - En mode hors ligne (tant que le dépôt GitHub et la clé publique Minisign
 *     ne sont pas configurés), aucune requête réseau n'est lancée.
 *   - Quand l'updater Rust est actif (`updater_check` / `updater_install`),
 *     la vérification cryptographique Minisign est effectuée exclusivement côté Rust.
 *   - Aucune installation n'est lancée sans consentement explicite de l'utilisateur
 *     et sans flush préalable du stockage local.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BacheUpdater = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function parseSemver(value) {
    var m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value == null ? '' : value).trim());
    if (!m) return null;
    return {
      major: parseInt(m[1], 10),
      minor: parseInt(m[2], 10),
      patch: parseInt(m[3], 10),
      pre: m[4] || ''
    };
  }

  function compareSemver(a, b) {
    var pa = parseSemver(a);
    var pb = parseSemver(b);
    if (!pa || !pb) return null;
    if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
    if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
    if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
    if (pa.pre === pb.pre) return 0;
    if (!pa.pre) return 1;
    if (!pb.pre) return -1;
    return pa.pre < pb.pre ? -1 : 1;
  }

  function isHttpsUrl(rawUrl) {
    try {
      var u = new URL(String(rawUrl || ''));
      return u.protocol === 'https:';
    } catch (e) {
      return false;
    }
  }

  function looksLikeMinisignText(sig) {
    if (typeof sig !== 'string') return false;
    var trimmed = sig.trim();
    if (trimmed.length < 40) return false;
    return /^[A-Za-z0-9+/=\r\n]+$/.test(trimmed);
  }

  /* Validation structurelle d'un manifeste `latest.json` Tauri v2 (utilisée pour
     les tests locaux isolés ; en production, `tauri-plugin-updater` côté Rust
     analyse `latest.json` et vérifie la signature cryptographique Ed25519). */
  function validateLatestManifest(manifest, currentVersion, platformKey) {
    platformKey = platformKey || 'windows-x86_64';
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return { ok: false, code: 'INVALID_MANIFEST', error: 'Manifeste de mise à jour invalide.' };
    }
    var cmp = compareSemver(manifest.version, currentVersion);
    if (cmp === null) {
      return { ok: false, code: 'INVALID_VERSION', error: 'Numéro de version distant invalide.' };
    }
    if (cmp <= 0) {
      return { ok: true, available: false, currentVersion: currentVersion, version: manifest.version };
    }
    var platforms = manifest.platforms;
    if (!platforms || typeof platforms !== 'object' || !platforms[platformKey]) {
      return { ok: false, code: 'PLATFORM_UNAVAILABLE', error: 'Aucun installateur compatible pour cette plateforme.' };
    }
    var asset = platforms[platformKey];
    if (!isHttpsUrl(asset.url)) {
      return { ok: false, code: 'INSECURE_URL', error: 'URL de téléchargement non sécurisée (HTTPS requis).' };
    }
    if (!looksLikeMinisignText(asset.signature)) {
      return { ok: false, code: 'INVALID_SIGNATURE', error: 'Signature cryptographique absente ou invalide.' };
    }
    return {
      ok: true,
      available: true,
      currentVersion: currentVersion,
      version: String(manifest.version).trim(),
      date: typeof manifest.pub_date === 'string' ? manifest.pub_date : '',
      notes: typeof manifest.notes === 'string' ? manifest.notes : '',
      url: asset.url,
      signature: asset.signature.trim()
    };
  }

  function classifyUpdaterError(err) {
    var raw = !err ? 'erreur inconnue' : (typeof err === 'string' ? err : (err.message || String(err)));
    var lower = raw.toLowerCase();
    if (/signature|minisign|pubkey|verify|verification/.test(lower)) {
      return {
        code: 'INVALID_SIGNATURE',
        message: 'Signature de mise à jour invalide ou non fiable : installation refusée par sécurité.'
      };
    }
    if (/timeout|timed out|délai|dns|network|réseau|indisponible|inaccessible|interrompu|connection|connect|fetch|offline|enotfound|econnrefused|http\s*(404|5\d\d)/.test(lower)) {
      return {
        code: 'NETWORK_ERROR',
        message: 'Vérification ou téléchargement impossible : réseau indisponible ou serveur GitHub inaccessible.'
      };
    }
    if (/manifest|json|semver|version/.test(lower)) {
      return {
        code: 'INVALID_MANIFEST',
        message: 'Informations de mise à jour invalides (' + raw + ').'
      };
    }
    return {
      code: (err && err.code) || 'UPDATER_ERROR',
      message: raw
    };
  }

  function createTauriUpdaterBridge(invoke) {
    if (typeof invoke !== 'function') throw new TypeError('Fonction invoke Tauri requise.');
    return {
      check: function () { return invoke('updater_check'); },
      install: function (expectedVersion) {
        return invoke('updater_install', { expectedVersion: expectedVersion });
      }
    };
  }

  function createUpdaterController(options) {
    options = options || {};
    var currentVersion = String(options.currentVersion || '2.2.0');
    var configured = !!options.configured;
    var bridge = options.bridge || null;
    var flushStorage = typeof options.flushStorage === 'function' ? options.flushStorage : function () { return Promise.resolve(); };
    var confirmInstall = typeof options.confirmInstall === 'function' ? options.confirmInstall : function () { return Promise.resolve(false); };
    var onStatus = typeof options.onStatus === 'function' ? options.onStatus : function () {};

    var state = {
      phase: 'idle',
      configured: configured,
      currentVersion: currentVersion,
      available: null,
      lastError: null,
      statusMessage: configured
        ? 'Application prête (version ' + currentVersion + ').'
        : 'Mises à jour gérées par l\'installateur Windows. Aucune vérification réseau automatique.'
    };

    function setPhase(phase, msg, kind) {
      state.phase = phase;
      state.statusMessage = msg || '';
      onStatus({ phase: phase, message: state.statusMessage, kind: kind || '', available: state.available });
    }

    async function checkForUpdate() {
      if (state.phase !== 'idle') return { ok: false, code: 'BUSY', message: 'Opération de mise à jour déjà en cours.' };
      if (!configured || !bridge || typeof bridge.check !== 'function') {
        var offlineMsg = 'Mises à jour gérées par l\'installateur Windows. Aucune vérification réseau automatique.';
        state.available = null;
        state.lastError = null;
        setPhase('idle', offlineMsg, '');
        return { ok: true, configured: false, available: false, message: offlineMsg };
      }
      setPhase('checking', 'Vérification des mises à jour sur GitHub Releases...', '');
      try {
        var res = await bridge.check();
        if (!res || !res.available) {
          state.available = null;
          state.lastError = null;
          var upToDate = 'Application à jour (version ' + currentVersion + ').';
          setPhase('idle', upToDate, 'ok');
          return { ok: true, configured: true, available: false, currentVersion: currentVersion, message: upToDate };
        }
        var cmp = compareSemver(res.version, currentVersion);
        if (cmp === null || cmp <= 0) {
          state.available = null;
          state.lastError = null;
          var noNewer = 'Aucune mise à jour plus récente disponible (version ' + currentVersion + ').';
          setPhase('idle', noNewer, 'ok');
          return { ok: true, configured: true, available: false, currentVersion: currentVersion, message: noNewer };
        }
        state.available = {
          currentVersion: currentVersion,
          version: String(res.version),
          date: res.date || '',
          notes: res.notes || res.body || ''
        };
        state.lastError = null;
        var availMsg = 'Version ' + state.available.version + ' disponible (installée : ' + currentVersion + ').';
        setPhase('idle', availMsg, 'ok');
        return { ok: true, configured: true, available: true, update: state.available, message: availMsg };
      } catch (err) {
        var classified = classifyUpdaterError(err);
        state.available = null;
        state.lastError = classified;
        setPhase('idle', classified.message, 'err');
        return { ok: false, configured: true, code: classified.code, message: classified.message };
      }
    }

    async function promptAndInstall() {
      if (state.phase !== 'idle') return { ok: false, code: 'BUSY', message: 'Opération déjà en cours.' };
      if (!configured || !bridge || typeof bridge.install !== 'function') {
        return { ok: false, code: 'NOT_CONFIGURED', message: 'Mise à jour automatique non configurée.' };
      }
      if (!state.available) {
        var chk = await checkForUpdate();
        if (!chk.ok || !chk.available) return chk;
      }

      var accepted = false;
      try {
        accepted = !!(await confirmInstall(state.available));
      } catch (e) {
        accepted = false;
      }
      if (!accepted) {
        var cancelMsg = 'Installation de la mise à jour ' + state.available.version + ' annulée par l\'utilisateur.';
        setPhase('idle', cancelMsg, '');
        return { ok: true, installed: false, canceled: true, message: cancelMsg };
      }

      setPhase('installing', 'Enregistrement des données locales avant mise à jour...', '');
      try {
        await flushStorage();
      } catch (err) {
        var flushMsg = 'Mise à jour annulée : impossible d\'enregistrer les données locales avant installation.';
        state.lastError = { code: 'STORAGE_FLUSH_FAILED', message: flushMsg };
        setPhase('idle', flushMsg, 'err');
        return { ok: false, installed: false, code: 'STORAGE_FLUSH_FAILED', message: flushMsg };
      }

      setPhase('installing', 'Téléchargement et vérification cryptographique de la version ' + state.available.version + '...', '');
      try {
        var installRes = await bridge.install(state.available.version);
        var doneMsg = 'Mise à jour ' + state.available.version + ' vérifiée et installée.';
        state.lastError = null;
        setPhase('idle', doneMsg, 'ok');
        return { ok: true, installed: true, result: installRes || { restarted: true }, message: doneMsg };
      } catch (err) {
        var classified = classifyUpdaterError(err);
        state.lastError = classified;
        setPhase('idle', classified.message, 'err');
        return { ok: false, installed: false, code: classified.code, message: classified.message };
      }
    }

    return {
      getState: function () { return Object.assign({}, state); },
      checkForUpdate: checkForUpdate,
      promptAndInstall: promptAndInstall
    };
  }

  return {
    parseSemver: parseSemver,
    compareSemver: compareSemver,
    validateLatestManifest: validateLatestManifest,
    classifyUpdaterError: classifyUpdaterError,
    createTauriUpdaterBridge: createTauriUpdaterBridge,
    createUpdaterController: createUpdaterController
  };
});
