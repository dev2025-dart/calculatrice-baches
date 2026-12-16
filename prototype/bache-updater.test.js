'use strict';

/*
 * Tests Node du prototype de mise à jour Tauri Updater v2 (réponses simulées).
 * Exécution : node prototype/bache-updater.test.js
 */

const assert = require('assert');
const U = require('./bache-updater.js');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('ok - ' + name);
  } catch (err) {
    failed += 1;
    console.log('not ok - ' + name + ' :: ' + (err && err.message ? err.message : String(err)));
  }
}

async function run() {
  await test('comparaison SemVer stricte et pré-versions', async () => {
    assert.strictEqual(U.compareSemver('2.2.0', '2.1.1'), 1);
    assert.strictEqual(U.compareSemver('v2.1.1', '2.1.1'), 0);
    assert.strictEqual(U.compareSemver('2.1.0', '2.1.1'), -1);
    assert.strictEqual(U.compareSemver('2.2.0-beta.1', '2.2.0'), -1);
    assert.strictEqual(U.compareSemver('bad-version', '2.1.1'), null);
  });

  await test('mode hors ligne non configuré : zéro appel réseau au check et au install', async () => {
    let calls = 0;
    const ctrl = U.createUpdaterController({
      currentVersion: '2.1.1',
      configured: false,
      bridge: {
        check: async () => { calls += 1; return {}; },
        install: async () => { calls += 1; return {}; }
      }
    });
    const res = await ctrl.checkForUpdate();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.configured, false);
    assert.strictEqual(res.available, false);
    const inst = await ctrl.promptAndInstall();
    assert.strictEqual(inst.ok, false);
    assert.strictEqual(inst.code, 'NOT_CONFIGURED');
    assert.strictEqual(calls, 0);
  });

  await test('détection d\'une nouvelle version depuis un manifeste latest.json simulé', async () => {
    const simulatedManifest = {
      version: '2.2.0',
      notes: 'Activation des mises à jour signées via GitHub Releases.',
      pub_date: '2026-12-20T10:00:00Z',
      platforms: {
        'windows-x86_64': {
          signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSB0ZXN0IHZhbGlkZSBwb3VyIHNpbXVsYXRpb24=',
          url: 'https://github.com/exemple/calculatrice-baches/releases/download/v2.2.0/Calculatrice_Baches_2.2.0_x64-setup.exe'
        }
      }
    };
    const parsed = U.validateLatestManifest(simulatedManifest, '2.1.1', 'windows-x86_64');
    assert.strictEqual(parsed.ok, true);
    assert.strictEqual(parsed.available, true);
    assert.strictEqual(parsed.version, '2.2.0');

    const ctrl = U.createUpdaterController({
      currentVersion: '2.1.1',
      configured: true,
      bridge: {
        check: async () => ({
          available: true,
          version: parsed.version,
          date: parsed.date,
          body: parsed.notes
        }),
        install: async () => ({ restarted: true })
      }
    });

    const chk = await ctrl.checkForUpdate();
    assert.strictEqual(chk.ok, true);
    assert.strictEqual(chk.available, true);
    assert.strictEqual(chk.update.version, '2.2.0');
    assert.ok(chk.update.notes.includes('GitHub Releases'));
  });

  await test('refus d\'un manifeste sans signature Minisign ou avec URL HTTP non chiffrée', async () => {
    const noSig = U.validateLatestManifest({
      version: '2.2.0',
      platforms: {
        'windows-x86_64': {
          signature: '',
          url: 'https://github.com/exemple/repo/releases/download/v2.2.0/setup.exe'
        }
      }
    }, '2.1.1');
    assert.strictEqual(noSig.ok, false);
    assert.strictEqual(noSig.code, 'INVALID_SIGNATURE');

    const httpUrl = U.validateLatestManifest({
      version: '2.2.0',
      platforms: {
        'windows-x86_64': {
          signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSB0ZXN0IHZhbGlkZSBwb3VyIHNpbXVsYXRpb24=',
          url: 'http://example.com/setup.exe'
        }
      }
    }, '2.1.1');
    assert.strictEqual(httpUrl.ok, false);
    assert.strictEqual(httpUrl.code, 'INSECURE_URL');
  });

  await test('aucune installation sans consentement explicite de l\'utilisateur', async () => {
    let installCalled = false;
    let flushCalled = false;
    const ctrl = U.createUpdaterController({
      currentVersion: '2.1.1',
      configured: true,
      flushStorage: async () => { flushCalled = true; },
      confirmInstall: async (info) => {
        assert.strictEqual(info.version, '2.2.0');
        return false;
      },
      bridge: {
        check: async () => ({ available: true, version: '2.2.0', body: 'Correctifs' }),
        install: async () => { installCalled = true; }
      }
    });

    const res = await ctrl.promptAndInstall();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.installed, false);
    assert.strictEqual(res.canceled, true);
    assert.strictEqual(installCalled, false);
    assert.strictEqual(flushCalled, false);
  });

  await test('flush obligatoire avant installation et échec bloquant si flush échoue', async () => {
    const order = [];
    const ctrlOk = U.createUpdaterController({
      currentVersion: '2.1.1',
      configured: true,
      flushStorage: async () => { order.push('flush'); },
      confirmInstall: async () => { order.push('confirm'); return true; },
      bridge: {
        check: async () => ({ available: true, version: '2.2.0', body: 'OK' }),
        install: async (v) => { order.push('install:' + v); return { restarted: true }; }
      }
    });
    const rOk = await ctrlOk.promptAndInstall();
    assert.strictEqual(rOk.ok, true);
    assert.strictEqual(rOk.installed, true);
    assert.deepStrictEqual(order, ['confirm', 'flush', 'install:2.2.0']);

    let installBlocked = true;
    const ctrlFail = U.createUpdaterController({
      currentVersion: '2.1.1',
      configured: true,
      flushStorage: async () => { throw new Error('disk read-only'); },
      confirmInstall: async () => true,
      bridge: {
        check: async () => ({ available: true, version: '2.2.0', body: 'OK' }),
        install: async () => { installBlocked = false; }
      }
    });
    const rFail = await ctrlFail.promptAndInstall();
    assert.strictEqual(rFail.ok, false);
    assert.strictEqual(rFail.code, 'STORAGE_FLUSH_FAILED');
    assert.strictEqual(installBlocked, true);
  });

  await test('erreurs réseau et signature invalide côté Rust renvoient des messages clairs', async () => {
    const ctrlNet = U.createUpdaterController({
      currentVersion: '2.1.1',
      configured: true,
      bridge: {
        check: async () => { throw new Error('HTTP 404 Not Found / network timeout'); },
        install: async () => {}
      }
    });
    const netRes = await ctrlNet.checkForUpdate();
    assert.strictEqual(netRes.ok, false);
    assert.strictEqual(netRes.code, 'NETWORK_ERROR');
    assert.ok(netRes.message.includes('réseau indisponible'));

    const frNet = U.classifyUpdaterError(new Error('Vérification impossible : réseau indisponible ou serveur GitHub inaccessible.'));
    assert.strictEqual(frNet.code, 'NETWORK_ERROR');

    const ctrlSig = U.createUpdaterController({
      currentVersion: '2.1.1',
      configured: true,
      confirmInstall: async () => true,
      bridge: {
        check: async () => ({ available: true, version: '2.2.0', body: 'Test' }),
        install: async () => { throw new Error('minisign signature verification failed'); }
      }
    });
    const sigRes = await ctrlSig.promptAndInstall();
    assert.strictEqual(sigRes.ok, false);
    assert.strictEqual(sigRes.code, 'INVALID_SIGNATURE');
    assert.ok(sigRes.message.includes('refusée par sécurité'));
  });

  await test('pont Tauri updater : noms de commandes et arguments exacts', async () => {
    const calls = [];
    const bridge = U.createTauriUpdaterBridge(async (cmd, args) => {
      calls.push({ cmd: cmd, args: args });
      return { available: false };
    });
    await bridge.check();
    await bridge.install('2.2.0');
    assert.deepStrictEqual(calls, [
      { cmd: 'updater_check', args: undefined },
      { cmd: 'updater_install', args: { expectedVersion: '2.2.0' } }
    ]);
  });

  console.log('\n' + passed + ' test(s) réussi(s), ' + failed + ' échec(s).');
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
