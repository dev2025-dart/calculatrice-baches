/*
 * Maquette d'adaptateur de stockage pour la migration Tauri v2.
 * NON BRANCHÉE dans src/index.html : elle sert à valider la logique de file
 * d'écriture, les garde-fous et le contrat avec les commandes Rust.
 *
 * Contrat du pont (bridge) :
 *   load(slot) -> { exists, content, path, bytes }
 *   save(slot, content) -> { slot, path, bytes, savedAtUnixMs }
 *   backupBeforeRestore(content) -> { fileName, path, bytes, createdAtUnixMs }
 *   exportFile(request) / pickBackupFile() : utilisés directement par l'UI.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BacheStorageAdapter = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var KEYS = { state: 'bachecalc.state.v2', mode: 'bachecalc.mode' };
  var LIMITS = { state: 25 * 1024 * 1024, mode: 1024 };
  var ALLOWED_MODES = ['calc', 'baches', 'history'];
  var encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function utf8ByteLength(text) {
    if (encoder) return encoder.encode(text).length;
    return Buffer.byteLength(text, 'utf8');
  }

  function makeError(code, message, cause) {
    var err = new Error(message);
    err.code = code;
    if (cause !== undefined) err.cause = cause;
    return err;
  }

  function errorMessage(err) {
    if (!err) return 'erreur inconnue';
    if (typeof err === 'string') return err;
    if (err.message) return String(err.message);
    try { return JSON.stringify(err); } catch (e) { return String(err); }
  }

  function slotKey(slot) {
    if (slot === 'state') return KEYS.state;
    if (slot === 'mode') return KEYS.mode;
    throw makeError('INVALID_SLOT', 'Emplacement de stockage inconnu.');
  }

  function normalizeInvokeError(err) {
    return makeError('SAVE_FAILED', 'Enregistrement impossible : ' + errorMessage(err), err);
  }

  /* Pont navigateur : repli localStorage, clés et formats identiques à l'existant. */
  function createBrowserBridge(storage) {
    storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!storage) throw new TypeError('Objet localStorage requis.');
    return {
      kind: 'browser',
      load: async function (slot) {
        var key = slotKey(slot);
        var raw = storage.getItem(key);
        if (raw === null || raw === undefined) {
          return { slot: slot, exists: false, content: null, path: key, bytes: 0 };
        }
        if (slot === 'mode') raw = JSON.stringify(String(raw));
        return { slot: slot, exists: true, content: raw, path: key, bytes: utf8ByteLength(raw) };
      },
      save: async function (slot, content) {
        var key = slotKey(slot);
        var raw = content;
        if (slot === 'mode') {
          var parsed;
          try { parsed = JSON.parse(content); } catch (e) { throw new Error('mode JSON invalide.'); }
          if (typeof parsed !== 'string') throw new Error('mode JSON invalide.');
          raw = parsed;
        }
        storage.setItem(key, raw);
        return {
          slot: slot,
          saved: true,
          path: key,
          bytes: utf8ByteLength(content),
          savedAtUnixMs: Date.now(),
          storage: 'localStorage'
        };
      },
      backupBeforeRestore: async function () {
        // En navigateur, la copie préalable est le téléchargement JSON exigé par l'interface.
        return { supported: false, skipped: true };
      }
    };
  }

  /* Pont Tauri v2 : enveloppe fine autour de window.__TAURI__.core.invoke. */
  function createTauriBridge(invoke) {
    if (typeof invoke !== 'function') throw new TypeError('Fonction invoke Tauri requise.');
    return {
      kind: 'tauri',
      load: function (slot) { return invoke('storage_load', { slot: slot }); },
      save: function (slot, content) { return invoke('storage_save', { slot: slot, content: content }); },
      backupBeforeRestore: function (content) {
        return invoke('storage_backup_before_restore', { content: content });
      },
      exportFile: function (request) { return invoke('export_file', { request: request }); },
      openExistingPdf: function (path) { return invoke('open_existing_pdf', { path: path }); },
      readExistingPdf: function (path) { return invoke('read_existing_pdf', { path: path }); },
      pickBackupFile: function () { return invoke('pick_backup_file'); }
    };
  }

  function detectTauriInvoke(win) {
    var w = win || (typeof window !== 'undefined' ? window : null);
    var t = w && w.__TAURI__;
    if (t && t.core && typeof t.core.invoke === 'function') return t.core.invoke.bind(t.core);
    return null;
  }

  function parseStateContent(content) {
    if (typeof content !== 'string' || !content.length) {
      throw makeError('INVALID_CONTENT', 'État refusé : contenu vide.');
    }
    if (utf8ByteLength(content) > LIMITS.state) {
      throw makeError('TOO_LARGE', 'État refusé : taille maximale dépassée.');
    }
    var parsed;
    try { parsed = JSON.parse(content); } catch (e) {
      throw makeError('INVALID_CONTENT', 'État refusé : JSON invalide.', e);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw makeError('INVALID_CONTENT', 'État refusé : objet JSON attendu.');
    }
    return parsed;
  }

  function createStorageAdapter(options) {
    options = options || {};
    var bridge = options.bridge;
    if (!bridge || typeof bridge.load !== 'function' || typeof bridge.save !== 'function') {
      throw new TypeError('Pont de stockage invalide.');
    }
    var allowedModes = Array.isArray(options.allowedModes) ? options.allowedModes.slice() : ALLOWED_MODES.slice();
    var onError = typeof options.onError === 'function' ? options.onError : null;

    var pending = { state: null, mode: null };
    var running = { state: false, mode: false };
    var idleWaiters = { state: [], mode: [] };
    var blocked = { state: null, mode: null };
    var lastError = { state: null, mode: null };
    var lastSaved = { state: null, mode: null };
    var rawLoaded = { state: null, mode: null };

    function notifyError(slot, code, message, cause) {
      if (!onError) return;
      try { onError({ slot: slot, code: code, message: message, error: cause }); } catch (e) { /* jamais bloquant */ }
    }

    function resolveIdle(slot) {
      var waiters = idleWaiters[slot];
      idleWaiters[slot] = [];
      for (var i = 0; i < waiters.length; i++) waiters[i]();
    }

    function waitIdle(slot) {
      if (!running[slot] && !pending[slot]) return Promise.resolve();
      return new Promise(function (resolve) { idleWaiters[slot].push(resolve); });
    }

    async function flush() {
      await Promise.all([waitIdle('state'), waitIdle('mode')]);
    }

    function pump(slot) {
      if (running[slot]) return;
      var job = pending[slot];
      if (!job) { resolveIdle(slot); return; }
      pending[slot] = null;
      running[slot] = true;
      Promise.resolve()
        .then(function () { return bridge.save(slot, job.content); })
        .then(function (res) {
          lastSaved[slot] = res || null;
          lastError[slot] = null;
          for (var i = 0; i < job.waiters.length; i++) job.waiters[i].resolve(res);
        }, function (err) {
          var message = errorMessage(err);
          lastError[slot] = message;
          var wrapped = makeError('SAVE_FAILED', 'Enregistrement impossible : ' + message, err);
          notifyError(slot, 'SAVE_FAILED', wrapped.message, err);
          for (var i = 0; i < job.waiters.length; i++) job.waiters[i].reject(wrapped);
        })
        .then(function () {
          running[slot] = false;
          if (pending[slot]) pump(slot);
          else resolveIdle(slot);
        });
    }

    function enqueue(slot, content) {
      return new Promise(function (resolve, reject) {
        var job = pending[slot];
        if (job) {
          // Écriture pas encore commencée : seule la version la plus récente part,
          // les appelants des versions intermédiaires sont résolus avec elle.
          job.content = content;
          job.waiters.push({ resolve: resolve, reject: reject });
        } else {
          pending[slot] = { content: content, waiters: [{ resolve: resolve, reject: reject }] };
        }
        pump(slot);
      });
    }

    async function save(slot, content) {
      slotKey(slot);
      if (slot === 'state') {
        parseStateContent(content);
        if (blocked.state) {
          var err = makeError('STATE_WRITE_BLOCKED', blocked.state);
          lastError.state = blocked.state;
          notifyError('state', 'STATE_WRITE_BLOCKED', blocked.state);
          throw err;
        }
      } else {
        var mode;
        try { mode = JSON.parse(content); } catch (e) {
          throw makeError('INVALID_CONTENT', 'Mode refusé : JSON invalide.');
        }
        if (typeof mode !== 'string' || allowedModes.indexOf(mode) === -1) {
          throw makeError('INVALID_CONTENT', 'Mode refusé : valeur inconnue.');
        }
        if (utf8ByteLength(content) > LIMITS.mode) {
          throw makeError('TOO_LARGE', 'Mode refusé : taille maximale dépassée.');
        }
      }
      return enqueue(slot, content);
    }

    function blockedLoadResult(slot, reason, extra) {
      blocked[slot] = reason;
      lastError[slot] = reason;
      var out = { ok: false, exists: null, error: reason, blocked: true };
      if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) out[k] = extra[k];
      return out;
    }

    async function loadState() {
      await waitIdle('state');
      var res;
      try {
        res = await bridge.load('state');
      } catch (err) {
        var reason = 'Lecture du stockage local impossible : ' + errorMessage(err);
        notifyError('state', 'LOAD_FAILED', reason, err);
        return blockedLoadResult('state', reason + ' Aucune écriture ne sera faite avant une décision explicite.');
      }
      if (!res || typeof res !== 'object') {
        return blockedLoadResult('state', 'Réponse de stockage invalide. Aucune écriture ne sera faite.', { path: '' });
      }
      if (!res.exists) {
        rawLoaded.state = null;
        return { ok: true, exists: false, state: null, content: null, path: res.path || '', bytes: 0 };
      }
      var content = res.content;
      if (typeof content !== 'string') {
        return blockedLoadResult('state', 'Fichier d\'état local illisible. Il n\'a pas été modifié.', { path: res.path || '' });
      }
      rawLoaded.state = content;
      try {
        var state = parseStateContent(content);
        return { ok: true, exists: true, state: state, content: content, path: res.path || '', bytes: res.bytes || utf8ByteLength(content) };
      } catch (err) {
        var msg = 'Fichier d\'état local illisible (' + errorMessage(err) + '). Il n\'a pas été modifié.';
        notifyError('state', 'LOAD_FAILED', msg, err);
        return blockedLoadResult('state', msg, { path: res.path || '', corrupt: true, raw: content });
      }
    }

    async function loadMode() {
      await waitIdle('mode');
      var res;
      try {
        res = await bridge.load('mode');
      } catch (err) {
        return { ok: false, exists: null, mode: null, error: 'Lecture du mode impossible : ' + errorMessage(err), invalid: true };
      }
      if (!res || !res.exists) {
        rawLoaded.mode = null;
        return { ok: true, exists: false, mode: null, invalid: false, path: (res && res.path) || '' };
      }
      var content = res.content;
      rawLoaded.mode = typeof content === 'string' ? content : null;
      var mode = null;
      var invalid = true;
      if (typeof content === 'string') {
        try {
          var parsed = JSON.parse(content);
          if (typeof parsed === 'string' && allowedModes.indexOf(parsed) !== -1) {
            mode = parsed;
            invalid = false;
          }
        } catch (e) { /* mode illisible : repli calc, aucun blocage des données */ }
      }
      if (invalid) lastError.mode = 'Mode enregistré illisible ou inconnu : repli sur calc.';
      return { ok: true, exists: true, mode: mode, invalid: invalid, path: res.path || '' };
    }

    function saveState(content) {
      return save('state', content);
    }

    function saveMode(mode) {
      if (typeof mode !== 'string' || allowedModes.indexOf(mode) === -1) {
        return Promise.reject(makeError('INVALID_CONTENT', 'Mode refusé : valeur inconnue.'));
      }
      return save('mode', JSON.stringify(mode));
    }

    async function backupBeforeRestore(content) {
      if (typeof content !== 'string' || !content.length) {
        throw makeError('INVALID_CONTENT', 'Sauvegarde préalable impossible : état actuel vide.');
      }
      if (utf8ByteLength(content) > LIMITS.state) {
        throw makeError('TOO_LARGE', 'Sauvegarde préalable impossible : état trop volumineux.');
      }
      if (typeof bridge.backupBeforeRestore !== 'function') {
        throw makeError('UNSUPPORTED', 'Sauvegarde préalable native indisponible.');
      }
      try {
        var res = await bridge.backupBeforeRestore(content);
        return res || { skipped: true };
      } catch (err) {
        var msg = errorMessage(err);
        lastError.state = msg;
        notifyError('state', 'BACKUP_FAILED', msg, err);
        throw makeError('BACKUP_FAILED', 'Sauvegarde préalable impossible : ' + msg, err);
      }
    }

    function allowStateWrites() {
      blocked.state = null;
      lastError.state = null;
    }

    function blockStateWrites(reason) {
      var msg = reason || 'Écriture de l\'état bloquée.';
      blocked.state = msg;
      lastError.state = msg;
    }

    function getStatus() {
      return {
        blocked: { state: blocked.state, mode: blocked.mode },
        lastError: { state: lastError.state, mode: lastError.mode },
        lastSaved: { state: lastSaved.state, mode: lastSaved.mode },
        rawLoaded: { state: rawLoaded.state, mode: rawLoaded.mode },
        pending: {
          state: !!(running.state || pending.state),
          mode: !!(running.mode || pending.mode)
        }
      };
    }

    return {
      kind: bridge.kind || 'custom',
      loadState: loadState,
      loadMode: loadMode,
      saveState: saveState,
      saveMode: saveMode,
      save: save,
      flush: flush,
      backupBeforeRestore: backupBeforeRestore,
      allowStateWrites: allowStateWrites,
      blockStateWrites: blockStateWrites,
      getRawLoaded: function (slot) { slotKey(slot); return rawLoaded[slot]; },
      getStatus: getStatus
    };
  }

  return {
    KEYS: KEYS,
    LIMITS: LIMITS,
    ALLOWED_MODES: ALLOWED_MODES,
    utf8ByteLength: utf8ByteLength,
    createBrowserBridge: createBrowserBridge,
    createTauriBridge: createTauriBridge,
    detectTauriInvoke: detectTauriInvoke,
    createStorageAdapter: createStorageAdapter
  };
});
