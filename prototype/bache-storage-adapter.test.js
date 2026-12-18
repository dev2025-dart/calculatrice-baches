'use strict';

/*
 * Tests Node de la maquette d'adaptateur (aucun runtime Tauri requis).
 * Exécution : node prototype/bache-storage-adapter.test.js
 */

const assert = require('assert');
const A = require('./bache-storage-adapter.js');

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('ok - ' + name);
  } catch (err) {
    failed += 1;
    failures.push({ name: name, error: err });
    console.log('not ok - ' + name + ' :: ' + (err && err.message ? err.message : String(err)));
  }
}

function tick() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

function createMockBridge(initialFiles, options) {
  options = options || {};
  var files = {};
  var key;
  for (key in (initialFiles || {})) files[key] = initialFiles[key];
  var calls = [];
  var gates = [];
  var failSaves = [];

  function holdNextSave() {
    var release;
    var fail;
    var gate = {};
    gate.promise = new Promise(function (res, rej) { release = res; fail = rej; });
    gate.release = function (value) { release(value); };
    gate.fail = function (err) { fail(err); };
    gates.push(gate);
    return gate;
  }

  return {
    kind: 'mock',
    files: files,
    calls: calls,
    holdNextSave: holdNextSave,
    failNextSave: function (reason) { failSaves.push(reason); },
    load: async function (slot) {
      calls.push({ op: 'load', slot: slot });
      if (options.failLoad && options.failLoad[slot]) throw options.failLoad[slot];
      if (!Object.prototype.hasOwnProperty.call(files, slot)) {
        return { slot: slot, exists: false, content: null, path: 'mock://' + slot, bytes: 0 };
      }
      var content = files[slot];
      return { slot: slot, exists: true, content: content, path: 'mock://' + slot, bytes: A.utf8ByteLength(content) };
    },
    save: async function (slot, content) {
      calls.push({ op: 'save', slot: slot, content: content });
      if (failSaves.length) {
        var reason = failSaves.shift();
        if (reason) throw reason;
      }
      if (gates.length) {
        var gate = gates.shift();
        await gate.promise;
      }
      files[slot] = content;
      return { slot: slot, saved: true, path: 'mock://' + slot, bytes: A.utf8ByteLength(content), savedAtUnixMs: 42 };
    },
    backupBeforeRestore: async function (content) {
      calls.push({ op: 'backup', content: content });
      if (options.failBackup) throw options.failBackup;
      return { fileName: 'pre-restore_1-0.json', path: 'mock://backups/pre-restore_1-0.json', bytes: A.utf8ByteLength(content), createdAtUnixMs: 1 };
    }
  };
}

function saveCalls(bridge) {
  return bridge.calls.filter(function (c) { return c.op === 'save'; });
}

function createFakeLocalStorage(initial) {
  var map = Object.assign({}, initial || {});
  return {
    map: map,
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null; },
    setItem: function (key, value) {
      if (this.failNextSet === 'quota') { this.failNextSet = null; throw new Error('QuotaExceededError'); }
      map[key] = String(value);
    }
  };
}

(async function run() {
  await test('premier lancement : aucun fichier, aucune écriture, aucun blocage', async function () {
    var bridge = createMockBridge({});
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadState();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.exists, false);
    assert.strictEqual(res.state, null);
    var mode = await adapter.loadMode();
    assert.strictEqual(mode.ok, true);
    assert.strictEqual(mode.exists, false);
    assert.strictEqual(mode.mode, null);
    assert.deepStrictEqual(bridge.files, {});
    assert.strictEqual(saveCalls(bridge).length, 0);
    assert.strictEqual(bridge.calls.filter(function (c) { return c.op === 'backup'; }).length, 0);
    assert.strictEqual(adapter.getStatus().blocked.state, null);
  });

  await test('état existant valide : chargé tel quel, aucune écriture', async function () {
    var state = { quotes: [{ id: 'q1' }], settings: { theme: 'dark' } };
    var raw = JSON.stringify(state);
    var bridge = createMockBridge({ state: raw });
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadState();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.exists, true);
    assert.deepStrictEqual(res.state, state);
    assert.strictEqual(adapter.getRawLoaded('state'), raw);
    assert.strictEqual(saveCalls(bridge).length, 0);
  });

  await test('état corrompu : lecture signalée, écritures bloquées, déblocage explicite seulement', async function () {
    var raw = '{"quotes": [';
    var bridge = createMockBridge({ state: raw });
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadState();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.corrupt, true);
    assert.strictEqual(res.raw, raw);
    assert.ok(adapter.getStatus().blocked.state);
    assert.strictEqual(adapter.getRawLoaded('state'), raw);
    await assert.rejects(adapter.saveState('{"n":1}'), function (err) { return err.code === 'STATE_WRITE_BLOCKED'; });
    assert.strictEqual(saveCalls(bridge).length, 0);
    assert.strictEqual(bridge.files.state, raw);
    var backup = await adapter.backupBeforeRestore(raw);
    assert.strictEqual(backup.fileName, 'pre-restore_1-0.json');
    adapter.allowStateWrites();
    assert.strictEqual(adapter.getStatus().blocked.state, null);
    await adapter.saveState('{"n":1}');
    assert.strictEqual(bridge.files.state, '{"n":1}');
  });

  await test('état sous forme de tableau JSON : refusé et bloqué', async function () {
    var bridge = createMockBridge({ state: '[]' });
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadState();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.corrupt, true);
    await assert.rejects(adapter.saveState('{"n":1}'), function (err) { return err.code === 'STATE_WRITE_BLOCKED'; });
  });

  await test('échec de lecture du pont : écritures bloquées sans écrasement', async function () {
    var bridge = createMockBridge({}, { failLoad: { state: new Error('accès refusé') } });
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadState();
    assert.strictEqual(res.ok, false);
    assert.ok(/accès refusé/.test(res.error));
    await assert.rejects(adapter.saveState('{"n":1}'), function (err) { return err.code === 'STATE_WRITE_BLOCKED'; });
    assert.strictEqual(saveCalls(bridge).length, 0);
    adapter.allowStateWrites();
    await adapter.saveState('{"n":1}');
    assert.strictEqual(bridge.files.state, '{"n":1}');
  });

  await test('mode : chargement, valeur inconnue, sauvegarde JSON', async function () {
    var bridge = createMockBridge({ mode: '"baches"' });
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadMode();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.exists, true);
    assert.strictEqual(res.mode, 'baches');
    assert.strictEqual(res.invalid, false);
    await adapter.saveMode('history');
    assert.strictEqual(bridge.files.mode, '"history"');
    var again = await adapter.loadMode();
    assert.strictEqual(again.mode, 'history');
    await assert.rejects(adapter.saveMode('inconnu'), function (err) { return err.code === 'INVALID_CONTENT'; });
    assert.strictEqual(saveCalls(bridge).length, 1);
  });

  await test('mode illisible : repli signalé sans bloquer les données', async function () {
    var bridge = createMockBridge({ mode: '"inconnu"' });
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadMode();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.mode, null);
    assert.strictEqual(res.invalid, true);
    assert.strictEqual(adapter.getStatus().blocked.state, null);
    await adapter.saveState('{"n":1}');
    assert.strictEqual(bridge.files.state, '{"n":1}');
  });

  await test('file d\'écriture : sérialisation et fusion des versions intermédiaires', async function () {
    var bridge = createMockBridge({});
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var gate = bridge.holdNextSave();
    var p1 = adapter.saveState('{"n":1}');
    var p2 = adapter.saveState('{"n":2}');
    var p3 = adapter.saveState('{"n":3}');
    await tick();
    assert.strictEqual(saveCalls(bridge).length, 1);
    assert.strictEqual(saveCalls(bridge)[0].content, '{"n":1}');
    assert.strictEqual(bridge.files.state, undefined);
    assert.strictEqual(adapter.getStatus().pending.state, true);
    gate.release();
    var results = await Promise.all([p1, p2, p3]);
    assert.strictEqual(results.length, 3);
    var calls = saveCalls(bridge);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].content, '{"n":1}');
    assert.strictEqual(calls[1].content, '{"n":3}');
    assert.strictEqual(bridge.files.state, '{"n":3}');
    assert.strictEqual(adapter.getStatus().pending.state, false);
  });

  await test('flush attend la fin de toutes les écritures en attente', async function () {
    var bridge = createMockBridge({});
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var gate = bridge.holdNextSave();
    var p1 = adapter.saveState('{"n":1}');
    var p2 = adapter.saveState('{"n":2}');
    await tick();
    var flushed = false;
    var flushPromise = adapter.flush().then(function () { flushed = true; });
    await tick();
    assert.strictEqual(flushed, false);
    gate.release();
    await flushPromise;
    assert.strictEqual(flushed, true);
    await Promise.all([p1, p2]);
    assert.strictEqual(bridge.files.state, '{"n":2}');
  });

  await test('échec d\'écriture : erreur visible, prochaine écriture tentée', async function () {
    var bridge = createMockBridge({});
    var errors = [];
    var adapter = A.createStorageAdapter({
      bridge: bridge,
      onError: function (info) { errors.push(info); }
    });
    bridge.failNextSave('disque plein');
    await assert.rejects(adapter.saveState('{"n":1}'), function (err) {
      return err.code === 'SAVE_FAILED' && /disque plein/.test(err.message);
    });
    assert.ok(/disque plein/.test(adapter.getStatus().lastError.state));
    assert.strictEqual(errors.length, 1);
    assert.strictEqual(errors[0].code, 'SAVE_FAILED');
    assert.strictEqual(bridge.files.state, undefined);
    await adapter.saveState('{"n":2}');
    assert.strictEqual(bridge.files.state, '{"n":2}');
    assert.strictEqual(adapter.getStatus().lastError.state, null);
  });

  await test('les emplacements state et mode progressent indépendamment', async function () {
    var bridge = createMockBridge({});
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var gate = bridge.holdNextSave();
    var pState = adapter.saveState('{"n":1}');
    await tick();
    var modeDone = false;
    var pMode = adapter.saveMode('baches').then(function () { modeDone = true; });
    await pMode;
    assert.strictEqual(modeDone, true);
    assert.strictEqual(bridge.files.mode, '"baches"');
    assert.strictEqual(bridge.files.state, undefined);
    gate.release();
    await pState;
    assert.strictEqual(bridge.files.state, '{"n":1}');
  });

  await test('validation avant écriture : JSON d\'état et mode refusés', async function () {
    var bridge = createMockBridge({});
    var adapter = A.createStorageAdapter({ bridge: bridge });
    await assert.rejects(adapter.saveState('pas du json'), function (err) { return err.code === 'INVALID_CONTENT'; });
    await assert.rejects(adapter.saveState('[]'), function (err) { return err.code === 'INVALID_CONTENT'; });
    await assert.rejects(adapter.saveState(''), function (err) { return err.code === 'INVALID_CONTENT'; });
    await assert.rejects(adapter.save('inconnu', '{}'), function (err) { return err.code === 'INVALID_SLOT'; });
    await assert.rejects(adapter.save('mode', 'baches'), function (err) { return err.code === 'INVALID_CONTENT'; });
    await assert.rejects(adapter.save('mode', '"inconnu"'), function (err) { return err.code === 'INVALID_CONTENT'; });
    assert.strictEqual(saveCalls(bridge).length, 0);
  });

  await test('sauvegarde préalable native : contenu transmis, échec bloquant', async function () {
    var bridge = createMockBridge({});
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var info = await adapter.backupBeforeRestore('{"current":true}');
    assert.strictEqual(info.fileName, 'pre-restore_1-0.json');
    assert.strictEqual(info.bytes, A.utf8ByteLength('{"current":true}'));
    assert.strictEqual(bridge.calls[bridge.calls.length - 1].op, 'backup');
    await assert.rejects(adapter.backupBeforeRestore(''), function (err) { return err.code === 'INVALID_CONTENT'; });

    var bridge2 = createMockBridge({}, { failBackup: 'disque plein' });
    var adapter2 = A.createStorageAdapter({ bridge: bridge2 });
    await assert.rejects(adapter2.backupBeforeRestore('{"current":true}'), function (err) {
      return err.code === 'BACKUP_FAILED' && /disque plein/.test(err.message);
    });
    assert.ok(/disque plein/.test(adapter2.getStatus().lastError.state));
  });

  await test('pont Tauri : noms de commandes et arguments camelCase', async function () {
    var seen = [];
    var invoke = function (cmd, args) {
      seen.push({ cmd: cmd, args: args });
      return Promise.resolve({});
    };
    var bridge = A.createTauriBridge(invoke);
    await bridge.load('state');
    await bridge.save('state', '{"n":1}');
    await bridge.backupBeforeRestore('{"n":1}');
    await bridge.exportFile({ suggestedName: 'Devis.pdf', filterName: 'PDF', extensions: ['pdf'], bytes: [1, 2, 3] });
    await bridge.openExistingPdf('C:\\temp\\Devis.pdf');
    await bridge.readExistingPdf('C:\\temp\\Devis.pdf');
    await bridge.pickBackupFile();
    assert.deepStrictEqual(seen.map(function (c) { return c.cmd; }),
      ['storage_load', 'storage_save', 'storage_backup_before_restore', 'export_file', 'open_existing_pdf', 'read_existing_pdf', 'pick_backup_file']);
    assert.deepStrictEqual(seen[0].args, { slot: 'state' });
    assert.deepStrictEqual(seen[1].args, { slot: 'state', content: '{"n":1}' });
    assert.deepStrictEqual(seen[2].args, { content: '{"n":1}' });
    assert.deepStrictEqual(seen[3].args, {
      request: { suggestedName: 'Devis.pdf', filterName: 'PDF', extensions: ['pdf'], bytes: [1, 2, 3] }
    });
    assert.deepStrictEqual(seen[4].args, { path: 'C:\\temp\\Devis.pdf' });
    assert.deepStrictEqual(seen[5].args, { path: 'C:\\temp\\Devis.pdf' });
    assert.strictEqual(seen[6].args, undefined);
  });

  await test('détection Tauri : absente en navigateur, invoke lié en Tauri', function () {
    assert.strictEqual(A.detectTauriInvoke({}), null);
    assert.strictEqual(A.detectTauriInvoke({ __TAURI__: {} }), null);
    var calls = [];
    var fakeWindow = {
      __TAURI__: {
        core: {
          invoke: function (cmd, args) { calls.push({ cmd: cmd, args: args, self: this }); return Promise.resolve({}); }
        }
      }
    };
    var invoke = A.detectTauriInvoke(fakeWindow);
    assert.strictEqual(typeof invoke, 'function');
    invoke('storage_load', { slot: 'state' });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].cmd, 'storage_load');
    assert.strictEqual(calls[0].self, fakeWindow.__TAURI__.core);
  });

  await test('repli navigateur : clés et formats localStorage inchangés', async function () {
    var ls = createFakeLocalStorage({});
    var bridge = A.createBrowserBridge(ls);
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var res = await adapter.loadState();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.exists, false);
    assert.deepStrictEqual(ls.map, {});
    await adapter.saveState('{"quotes":[]}');
    assert.strictEqual(ls.map['bachecalc.state.v2'], '{"quotes":[]}');
    await adapter.saveMode('baches');
    assert.strictEqual(ls.map['bachecalc.mode'], 'baches');
    var mode = await adapter.loadMode();
    assert.strictEqual(mode.mode, 'baches');
    var backup = await adapter.backupBeforeRestore('{"quotes":[]}');
    assert.strictEqual(backup.skipped, true);
    ls.failNextSet = 'quota';
    await assert.rejects(adapter.saveState('{"quotes":[1]}'), function (err) {
      return err.code === 'SAVE_FAILED' && /QuotaExceededError/.test(err.message);
    });
    assert.strictEqual(ls.map['bachecalc.state.v2'], '{"quotes":[]}');
  });

  await test('limite de taille : état de plus de 25 Mo refusé avant le pont', async function () {
    var bridge = createMockBridge({});
    var adapter = A.createStorageAdapter({ bridge: bridge });
    var huge = '{"x":"' + 'a'.repeat(A.LIMITS.state) + '"}';
    await assert.rejects(adapter.saveState(huge), function (err) { return err.code === 'TOO_LARGE'; });
    assert.strictEqual(saveCalls(bridge).length, 0);
  });

  console.log('');
  console.log(passed + ' test(s) réussi(s), ' + failed + ' échec(s).');
  if (failed) {
    failures.forEach(function (f) { console.error(f.name + '\n' + (f.error && f.error.stack)); });
    process.exit(1);
  }
})();
