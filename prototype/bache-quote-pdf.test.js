'use strict';

/*
 * Tests Node métier, maquette, frais de pose, compatibilité des sauvegardes
 * et pagination PDF (v2.2.3).
 * Exécution : node prototype/bache-quote-pdf.test.js
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'src', 'index.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');

const coreMatch = html.match(/<script id="core-script">([\s\S]*?)<\/script>/);
assert(coreMatch, 'core-script introuvable dans src/index.html');

const sandbox = {
  console,
  TextEncoder,
  TextDecoder,
  Intl,
  Date,
  Math,
  Number,
  String,
  Array,
  Object,
  JSON,
  RegExp,
  Error,
  Uint8Array,
  Buffer,
  crypto: crypto.webcrypto
};
sandbox.globalThis = sandbox;
vm.runInNewContext(coreMatch[1], sandbox, { filename: 'core-script.js' });
const C = sandbox.BacheCore;

function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('ok - ' + name);
  } catch (err) {
    failed += 1;
    console.log('not ok - ' + name + ' :: ' + (err && err.stack ? err.stack : String(err)));
  }
}

/* Parseur léger des flux de page PDF générés par createPdfCanvas. */
function parsePdfPages(pdfBytes) {
  const txt = Buffer.from(pdfBytes).toString('latin1');
  assert(txt.startsWith('%PDF-1.4\n'), 'En-tête %PDF-1.4 manquant');
  assert(txt.includes('%%EOF\n'), 'Marqueur %%EOF manquant');

  const objMap = new Map();
  const objRe = /(\d+) 0 obj\r?\n([\s\S]*?)\r?\nendobj\r?\n/g;
  let m;
  while ((m = objRe.exec(txt)) !== null) {
    objMap.set(Number(m[1]), m[2]);
  }

  const pageStreams = [];
  for (const [, body] of objMap) {
    if (!body.includes('/Type /Page ') && !body.includes('/Type /Page\n')) continue;
    const cm = /\/Contents (\d+) 0 R/.exec(body);
    assert(cm, 'Page sans référence /Contents');
    const cBody = objMap.get(Number(cm[1]));
    const sm = /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(cBody);
    assert(sm, 'Flux de contenu introuvable');
    pageStreams.push(sm[1]);
  }

  return pageStreams.map((stream) => {
    const texts = [];
    const textRe = /BT \/(F\d+) ([\d.]+) Tf ([\d.]+ [\d.]+ [\d.]+) rg (?:[\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ )([\d.-]+) ([\d.-]+) Tm \(([\s\S]*?)\) Tj ET/g;
    let tm;
    while ((tm = textRe.exec(stream)) !== null) {
      const unescaped = tm[6]
        .replace(/\\([()\\])/g, '$1')
        .replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
      texts.push({
        font: tm[1],
        size: parseFloat(tm[2]),
        color: tm[3],
        x: parseFloat(tm[4]),
        y: parseFloat(tm[5]),
        text: unescaped
      });
    }
    return { stream, texts };
  });
}

/* JPEG minimal valide (en-tête SOF0 avec dimensions réelles) identique à la sortie <canvas>. */
function makeMinimalJpegDataUrl(w, h) {
  const bytes = Buffer.from([
    0xFF, 0xD8,
    0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xFF, 0xC0, 0x00, 0x11, 0x08, (h >> 8) & 0xFF, h & 0xFF, (w >> 8) & 0xFF, w & 0xFF,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xFF, 0xD9
  ]);
  return 'data:image/jpeg;base64,' + bytes.toString('base64');
}

function makeSampleLines(count, longDesignation) {
  const types = longDesignation
    ? ['normale', 'vinyle', 'decoupe', 'microperfore', 'transparent']
    : ['normale', 'vinyle'];
  const out = [];
  for (let i = 0; i < count; i++) {
    const type = types[i % types.length];
    const lm = longDesignation ? (2 + (i % 5) * 0.4) : 2;
    const wm = longDesignation ? (0.9 + (i % 3) * 0.3) : 1;
    const surface = C.round3(lm * wm);
    out.push({
      id: 'l-' + i,
      type,
      l: String(Math.round(lm * 100)),
      lu: 'm',
      lm,
      h: String(Math.round(wm * 100)),
      hu: 'cm',
      wm,
      qty: (i % 3) + 1,
      surface
    });
  }
  return out;
}

async function run() {
  await test('calculs métier : saisie naturelle des dimensions, tarifs et limites', async () => {
    const R = C.DEFAULT_RATES;
    const base = { qty: 1, rates: R };
    const cases = [
      // Saisie naturelle en mètres : la valeur saisie = la valeur en mètres
      [{ type: 'normale', length: '2', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 5400],
      [{ type: 'vinyle', length: '2', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 6300],
      [{ type: 'decoupe', length: '2', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 7200],
      [{ type: 'microperfore', length: '2', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 9000],
      [{ type: 'transparent', length: '2', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 9000],
      [{ type: 'vinyle', length: '2,8', width: '95', lUnit: 'm', wUnit: 'cm' }, 2.66, 9310],
      [{ type: 'normale', length: '0,95', width: '100', lUnit: 'm', wUnit: 'cm' }, 0.95, 2850],
      [{ type: 'normale', length: '1,25', width: '2', lUnit: 'm', wUnit: 'm' }, 2.5, 7500],
      [{ type: 'normale', length: '10', width: '100', lUnit: 'm', wUnit: 'cm' }, 10, 30000],
      [{ type: 'vinyle', length: '2,5', width: '1,2', lUnit: 'm', wUnit: 'm' }, 3, 10500],
      [{ type: 'vinyle', length: '2.5', width: '1,2', lUnit: 'm', wUnit: 'm' }, 3, 10500],
      // Centimètres : toujours décimaux (25 cm = 0,25 m)
      [{ type: 'normale', length: '98', width: '125', lUnit: 'cm', wUnit: 'cm' }, 1.225, 3675],
      [{ type: 'vinyle', length: '200', width: '95', lUnit: 'cm', wUnit: 'cm' }, 1.9, 6650],
      [{ type: 'normale', length: '280', width: '100', lUnit: 'cm', wUnit: 'cm' }, 2.8, 8400],
      [{ type: 'normale', length: '125', width: '100', lUnit: 'cm', wUnit: 'cm' }, 1.25, 3750],
      [{ type: 'normale', length: '2', width: '90', lUnit: 'm', wUnit: 'cm', qty: 3 }, 1.8, 16200],
      // Exemple métier V2.2.3 : 2 m × 25 cm = 0,5 m² ; 6 000 FCFA/m² → 3 000 FCFA
      [{ type: 'normale', length: '2', width: '25', lUnit: 'm', wUnit: 'cm', rates: Object.assign({}, R, { normale: 6000 }) }, 0.5, 3000],
      [{ type: 'normale', length: '2', width: '90', lUnit: 'm', wUnit: 'cm', rates: Object.assign({}, R, { normale: 6000 }) }, 1.8, 10800],
      [{ type: 'normale', length: '1,5', width: '25', lUnit: 'm', wUnit: 'cm' }, 0.375, 1125],
      [{ type: 'normale', length: '250', width: '100', lUnit: 'cm', wUnit: 'cm' }, 2.5, 7500]
    ];
    for (const [inp, expSurf, expAmt] of cases) {
      const r = C.computeLine(Object.assign({}, base, inp));
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.surface, expSurf);
      assert.strictEqual(r.amount, expAmt);
    }
    // Changement d'unité : la valeur saisie n'est jamais réécrite ni reconvertie
    assert.strictEqual(C.parseDimension('25', 'cm').meters, 0.25);
    assert.strictEqual(C.parseDimension('25', 'm').meters, 25);
    for (const bad of [
      { length: '', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: 'abc', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '0', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '-2', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '101', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '28000', width: '90', lUnit: 'cm', wUnit: 'cm' },
      { length: '2,5,5', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '2', width: '90', lUnit: 'm', wUnit: 'cm', qty: '0' },
      { length: '2', width: '90', lUnit: 'm', wUnit: 'cm', qty: '2,5' }
    ]) {
      const r = C.computeLine(Object.assign({}, base, { type: 'normale' }, bad));
      assert.strictEqual(r.ok, false);
    }
  });

  await test('prix de la maquette et remises : défaut 5 000, 0 %, 10 %, 100 % et entrées invalides', async () => {
    assert.strictEqual(C.DEFAULT_MOCKUP_PRICE, 5000);
    const d0 = plain(C.computeMockupPricing(5000, 0));
    assert.deepStrictEqual(d0, { ok: true, price: 5000, discountPct: 0, discount: 0, net: 5000 });

    const d10 = plain(C.computeMockupPricing('5 000', '10'));
    assert.deepStrictEqual(d10, { ok: true, price: 5000, discountPct: 10, discount: 500, net: 4500 });

    const d100 = plain(C.computeMockupPricing(5000, 100));
    assert.deepStrictEqual(d100, { ok: true, price: 5000, discountPct: 100, discount: 5000, net: 0 });

    const dDec = plain(C.computeMockupPricing('5000', '12,5'));
    assert.deepStrictEqual(dDec, { ok: true, price: 5000, discountPct: 12.5, discount: 625, net: 4375 });

    for (const [p, pct] of [
      [-1, 0],
      ['-500', 0],
      ['abc', 0],
      ['', 0],
      [Infinity, 0],
      [NaN, 0],
      [5000, -1],
      [5000, 100.1],
      [5000, 'abc'],
      [5000, ''],
      [5000, Infinity]
    ]) {
      assert.strictEqual(C.computeMockupPricing(p, pct).ok, false, `aurait dû refuser (${p}, ${pct})`);
    }
  });

  await test('prix de la pose : défaut 5 000, nombre de poses, remises et entrées invalides', async () => {
    assert.strictEqual(C.DEFAULT_POSE_PRICE, 5000);
    const d0 = plain(C.computePosePricing(5000, 1, 0));
    assert.deepStrictEqual(d0, { ok: true, unitPrice: 5000, qty: 1, gross: 5000, discountPct: 0, discount: 0, net: 5000 });

    const d3 = plain(C.computePosePricing(5000, 3, 10));
    assert.deepStrictEqual(d3, { ok: true, unitPrice: 5000, qty: 3, gross: 15000, discountPct: 10, discount: 1500, net: 13500 });

    const dQty = plain(C.computePosePricing('5 000', '2', '25'));
    assert.deepStrictEqual(dQty, { ok: true, unitPrice: 5000, qty: 2, gross: 10000, discountPct: 25, discount: 2500, net: 7500 });

    const d100 = plain(C.computePosePricing(5000, 2, 100));
    assert.deepStrictEqual(d100, { ok: true, unitPrice: 5000, qty: 2, gross: 10000, discountPct: 100, discount: 10000, net: 0 });

    for (const [p, q, pct] of [
      [-1, 1, 0],
      ['abc', 1, 0],
      [5000, 0, 0],
      [5000, 1.5, 0],
      [5000, 10000, 0],
      [5000, 1, -1],
      [5000, 1, 100.1],
      [5000, 1, 'abc'],
      [5000, 1, '']
    ]) {
      assert.strictEqual(C.computePosePricing(p, q, pct).ok, false, `aurait dû refuser (${p}, ${q}, ${pct})`);
    }
  });

  await test('normalisation et compatibilité des anciennes sauvegardes sans mockupPrice', async () => {
    const def = C.defaultState();
    assert.strictEqual(def.settings.mockupPrice, 5000);

    const oldState = {
      settings: {
        rates: { normale: 3100, vinyle: 3500, decoupe: 4000, microperfore: 5000, transparent: 5000 },
        theme: 'light',
        company: { name: 'Atelier Historique' },
        counter: 3,
        memory: 0
      },
      lines: [],
      quote: { id: 'q-cur', number: 'DEV-2026-0003', date: '2026-12-01', client: 'Client A' },
      quotes: [
        {
          id: 'q-old-1',
          number: 'DEV-2026-0001',
          date: '2026-11-10',
          client: 'Ancien Client',
          lines: [
            { type: 'normale', label: 'Bâche normale', l: '200', lu: 'm', lm: 2, h: '100', hu: 'cm', wm: 1, qty: 1, surface: 2, rate: 3000, amount: 6000 }
          ],
          total: 6000,
          totalSurface: 2,
          totalQty: 1
        }
      ],
      reports: []
    };

    const env = await C.buildBackupEnvelope(oldState, 'baches');
    delete env.state.settings.mockupPrice;
    delete env.state.quotes[0].mockup;
    delete env.state.quotes[0].subtotal;
    const payload = { state: env.state, mode: env.mode };
    const canonical = C.backupCanonicalJson(payload);
    const digest = await crypto.webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    env.checksum.value = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');

    const val = await C.validateBackupText(JSON.stringify(env));
    assert.strictEqual(val.ok, true);
    assert.strictEqual(val.warnings.length, 0, 'Aucun faux avertissement attendu : ' + JSON.stringify(val.warnings));
    assert.strictEqual(val.state.settings.mockupPrice, 5000);
    assert.strictEqual(val.state.quotes[0].total, 6000, 'Le montant historique d\'un ancien devis ne doit jamais être recalculé');
    assert.strictEqual(val.state.quotes[0].mockup, null);

    const oldDoc = C.docFromArchive(val.state.quotes[0], null, null);
    assert.strictEqual(oldDoc.total, 6000);
    assert.strictEqual(oldDoc.mockup, null);
  });

  await test('compatibilité des anciennes sauvegardes sans posePrice : prix de pose par défaut 5 000', async () => {
    assert.strictEqual(C.defaultState().settings.posePrice, 5000);

    const oldState = {
      settings: {
        rates: { normale: 3100, vinyle: 3500, decoupe: 4000, microperfore: 5000, transparent: 5000 },
        mockupPrice: 5000,
        theme: 'light',
        company: { name: 'Atelier Historique' },
        counter: 3,
        memory: 0
      },
      lines: [],
      quote: { id: 'q-cur', number: 'DEV-2026-0003', date: '2026-12-01', client: 'Client A' },
      quotes: [
        {
          id: 'q-old-1',
          number: 'DEV-2026-0001',
          date: '2026-11-10',
          client: 'Ancien Client',
          lines: [
            { type: 'normale', label: 'Bâche normale', l: '200', lu: 'm', lm: 2, h: '100', hu: 'cm', wm: 1, qty: 1, surface: 2, rate: 3000, amount: 6000 }
          ],
          total: 6000,
          totalSurface: 2,
          totalQty: 1
        }
      ],
      reports: []
    };

    const env = await C.buildBackupEnvelope(oldState, 'baches');
    delete env.state.settings.posePrice;
    delete env.state.quotes[0].pose;
    const payload = { state: env.state, mode: env.mode };
    const canonical = C.backupCanonicalJson(payload);
    const digest = await crypto.webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    env.checksum.value = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');

    const val = await C.validateBackupText(JSON.stringify(env));
    assert.strictEqual(val.ok, true);
    assert.strictEqual(val.warnings.length, 0, 'Aucun faux avertissement attendu : ' + JSON.stringify(val.warnings));
    assert.strictEqual(val.state.settings.posePrice, 5000, 'Prix de pose par défaut appliqué aux anciennes sauvegardes');
    assert.strictEqual(val.state.quotes[0].total, 6000, 'Le montant historique d\'un ancien devis ne doit jamais être recalculé');
    assert.strictEqual(val.state.quotes[0].pose, null);

    const oldDoc = C.docFromArchive(val.state.quotes[0], null, null);
    assert.strictEqual(oldDoc.total, 6000);
    assert.strictEqual(oldDoc.pose, null, 'Un devis ancien sans frais de pose n\'affiche pas de ligne de pose');
  });

  await test('totaux sans double comptage et indépendance tarif général vs devis ponctuel', async () => {
    const st = C.defaultState();
    st.settings.mockupPrice = 5000;
    st.lines = makeSampleLines(2, true);
    // Ligne 0 : 2 * 0.9 = 1.8 m² * qty 1 * 3000 = 5400
    // Ligne 1 : 2.4 * 1.2 = 2.88 m² * qty 2 * 3500 = 20160
    const linesOnlyTotal = 5400 + 20160;
    const mockup = C.computeMockupPricing(7000, 10); // net = 6300
    const exp = C.buildExport(st, { client: 'Client Test', clientStatus: 'Entreprise', mockup });

    assert.strictEqual(exp.doc.totalQty, 3, 'totalQty limité aux bâches uniquement');
    assert.strictEqual(exp.doc.totalSurface, C.round3(1.8 + 2.88 * 2), 'totalSurface limité aux bâches');
    assert.deepStrictEqual(plain(exp.doc.mockup), { price: 7000, discountPct: 10, discount: 700, net: 6300 });
    // Frais de pose par défaut de l'export : 1 pose × 5 000 FCFA, remise 0 %
    assert.deepStrictEqual(plain(exp.doc.pose), { unitPrice: 5000, qty: 1, gross: 5000, discountPct: 0, discount: 0, net: 5000 });
    assert.strictEqual(exp.doc.subtotal, linesOnlyTotal + 6300 + 5000);
    assert.strictEqual(exp.doc.total, linesOnlyTotal + 6300 + 5000, 'Pas de double comptage de la maquette ni des frais de pose');
    assert.strictEqual(st.settings.mockupPrice, 5000, 'Le paramètre général reste inchangé');
    assert.strictEqual(st.settings.posePrice, C.DEFAULT_POSE_PRICE, 'Le prix de pose général reste inchangé');
    assert.strictEqual(st.lines.length, 2, 'La maquette n\'est jamais ajoutée à state.lines');
    assert.strictEqual(exp.fileName.startsWith('Devis_Client_Test_'), true);
    assert.strictEqual(exp.fileName.endsWith('.pdf'), true);

    const arch = C.archiveQuote(st, '2026-12-16T12:00:00', { mockup });
    assert.strictEqual(arch.total, linesOnlyTotal + 6300);
    assert.strictEqual(arch.subtotal, linesOnlyTotal);
    assert.strictEqual(arch.pose, null, 'Sans options de pose, un devis archivé ne porte pas de frais de pose');
    st.quotes.push(arch);
    const env = await C.buildBackupEnvelope(st, 'baches');
    const val = await C.validateBackupText(JSON.stringify(env));
    assert.strictEqual(val.ok, true);
    assert.strictEqual(val.warnings.length, 0);
  });

  await test('scénarios PDF 1, 4, 5, 6, 12 et 25 lignes (logo/sans logo, désignations courtes/longues)', async () => {
    const logoUrl = makeMinimalJpegDataUrl(220, 80);
    const stampUrl = makeMinimalJpegDataUrl(180, 90);

    for (const withLogo of [false, true]) {
      for (const longDes of [false, true]) {
        for (const count of [1, 4, 5, 6, 12, 25]) {
          const st = C.defaultState();
          st.settings.company = {
            name: 'Atelier Bâches Signalétique',
            slogan: 'Qualité grand format',
            phone: '+225 01 02 03 04 05',
            address: '12 Rue des Artisans\nAbidjan',
            email: 'devis@atelier.local'
          };
          if (withLogo) {
            st.settings.logo = { dataUrl: logoUrl, w: 220, h: 80 };
            st.settings.stamp = { dataUrl: stampUrl, w: 180, h: 90 };
          }
          st.lines = makeSampleLines(count, longDes);
          const mockup = C.computeMockupPricing(5000, 10);
          const exp = C.buildExport(st, { client: 'Entreprise Alpha', clientStatus: 'Entreprise', mockup });
          const pages = parsePdfPages(exp.bytes);
          assert(pages.length >= 1, `PDF vide pour count=${count}`);

          // Répétition de l'en-tête sur les pages suivantes contenant des lignes du tableau
          for (let pi = 1; pi < pages.length; pi++) {
            const pTexts = pages[pi].texts.map((t) => t.text);
            const hasTableContent = pTexts.some((t) => t.includes('FCFA') && !t.includes('TOTAL'));
            if (hasTableContent) {
              assert(
                pTexts.includes('Désignations') && pTexts.includes('Montant'),
                `En-tête non répété page ${pi + 1} (count=${count}, logo=${withLogo}, long=${longDes})`
              );
            }
          }

          // Condition normale (sans logo, 4 bâches + maquette = 5 lignes sur 1 page ; avec 5+ bâches, >= 5 lignes en page 1)
          const p1AmountRows = pages[0].texts.filter((t) => t.x > 420 && t.text.endsWith('FCFA') && t.y > 84 && !t.text.includes('TOTAL'));
          if (count >= 5 || (count === 4 && !withLogo && !longDes)) {
            assert(
              p1AmountRows.length >= 5,
              `Moins de 5 lignes sur la page 1 (${p1AmountRows.length}) pour count=${count}, logo=${withLogo}, long=${longDes}`
            );
          }

          // Une seule ligne « Frais de pose » dans tout le PDF (montant net après remise)
          const allPose = [];
          pages.forEach((p, idx) => {
            p.texts.forEach((t) => {
              if (t.text.startsWith('Frais de pose')) allPose.push({ page: idx, y: t.y, text: t.text });
            });
          });
          assert.strictEqual(allPose.length, 1, `Frais de pose doit apparaître 1 fois (count=${count})`);

          // Maquette unique sur la page des totaux
          const allMockups = [];
          pages.forEach((p, idx) => {
            p.texts.forEach((t) => {
              if (t.text.startsWith('Maquette')) allMockups.push({ page: idx, y: t.y, text: t.text });
            });
          });
          assert.strictEqual(allMockups.length, 1, `Maquette doit apparaître 1 fois (count=${count})`);

          const totalsPages = pages.map((p, idx) => ({ idx, hasTotal: p.texts.some((t) => t.text === 'TOTAL GÉNÉRAL') })).filter((x) => x.hasTotal);
          assert.strictEqual(totalsPages.length, 1, 'TOTAL GÉNÉRAL doit apparaître 1 fois');
          const totalsPageIdx = totalsPages[0].idx;
          assert.strictEqual(allPose[0].page, totalsPageIdx, 'Frais de pose doit figurer sur la même page que les totaux');
          assert.strictEqual(allMockups[0].page, totalsPageIdx, 'Maquette doit figurer sur la même page que les totaux');
          assert.strictEqual(totalsPageIdx, pages.length - 1, 'Les totaux doivent figurer sur la dernière page');

          // Libellés du PDF : en-tête « Prix Unitaire », plus aucun « PU »
          const headerTexts = [];
          pages.forEach((p) => { p.texts.forEach((t) => headerTexts.push(t.text)); });
          assert(headerTexts.includes('Prix Unitaire'), `En-tête « Prix Unitaire » absent (count=${count})`);
          assert(!headerTexts.some((t) => t.trim() === 'PU'), `Ancien libellé « PU » encore présent (count=${count})`);

          // Zone NB : tout le texte en rouge, note des frais de pose en grand et en gras
          const redNotes = [];
          pages.forEach((p) => { p.texts.forEach((t) => { if (t.color === '0.78 0.08 0.08') redNotes.push(t); }); });
          assert(redNotes.some((t) => t.text.startsWith('NB :')), 'Préfixe « NB : » rouge absent');
          assert(redNotes.some((t) => /^Remise sur prix de maquette/.test(t.text)), 'Note de remise rouge absente');
          const supportNote = redNotes.find((t) => t.text.startsWith('Type de support :'));
          assert(supportNote, 'Note « Type de support » rouge absente');
          assert(/Bâche|Vinyle|Microperforé/.test(supportNote.text), 'Le type de support doit provenir des lignes du devis');
          const poseNote = redNotes.find((t) => t.text.startsWith('Les frais de pose'));
          assert(poseNote, 'Note « Les frais de pose sont obligatoire » rouge absente');
          assert.strictEqual(poseNote.size, 14, 'La note des frais de pose doit être en grand caractère');
          assert.strictEqual(poseNote.font, 'F2', 'La note des frais de pose doit être en gras');

          const lastPage = pages[pages.length - 1];
          const maqY = allMockups[0].y;
          const hasSubTotal = pages.some((p) => p.texts.some((t) => /sous-total/i.test(t.text)));
          assert.strictEqual(hasSubTotal, false, 'La ligne Sous-total ne doit plus apparaître dans le PDF');
          const totalGenEl = lastPage.texts.find((t) => t.text === 'TOTAL GÉNÉRAL');
          const expectedTotalText = C.money(exp.doc.total);
          const normSpaces = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
          const totalValEl = lastPage.texts.find((t) => totalGenEl && Math.abs(t.y - totalGenEl.y) < 1 && t.x > 300);
          const sigEl = lastPage.texts.find((t) => t.text === 'Signature Numérique');
          const footerEl = lastPage.texts.find((t) => t.text.includes('Merci pour votre confiance'));
          assert(totalGenEl && totalValEl && sigEl && footerEl, 'Éléments obligatoires manquants sur la dernière page');
          assert.strictEqual(normSpaces(totalValEl.text), normSpaces(expectedTotalText), `TOTAL GÉNÉRAL attendu ${expectedTotalText}, reçu ${totalValEl.text}`);
          assert(maqY > totalGenEl.y, `Maquette (${maqY}) doit être au-dessus de TOTAL GÉNÉRAL (${totalGenEl.y})`);
          assert(totalGenEl.y > sigEl.y, `TOTAL GÉNÉRAL (${totalGenEl.y}) doit être au-dessus de Signature (${sigEl.y})`);
          assert(sigEl.y > footerEl.y + 30, `Signature (${sigEl.y}) trop proche du pied (${footerEl.y})`);

          // Signature numérique : italique (police bolditalic) et soulignement
          assert.strictEqual(sigEl.font, 'F4', 'Signature Numérique doit être en italique');
          assert(lastPage.stream.includes('0.22 0.22 0.22 RG'), 'Signature Numérique doit être soulignée');

          // La dernière ligne du tableau (Frais de pose) est juste au-dessus des totaux
          const rowAmountsOnLast = lastPage.texts.filter((t) => t.x > 420 && t.text.endsWith('FCFA') && t.y > totalGenEl.y + 20);
          const minRowY = Math.min(...rowAmountsOnLast.map((r) => r.y));
          assert(Math.abs(minRowY - allPose[0].y) < 2, `Frais de pose (${allPose[0].y}) n'est pas la dernière ligne du tableau (min=${minRowY})`);
        }
      }
    }
  });

  await test('modèle 2 : présentation de référence et montants identiques au modèle 1', async () => {
    const st = C.defaultState();
    st.settings.company = { name: 'TM Digital CI', slogan: 'Imprimerie & Solution IT', phone: '+225 07 98 01 20 97', address: 'Bouake, N\'GUATTA KRO' };
    st.quote.client = 'M. WILLY';
    st.quote.clientStatus = 'Particulier';
    st.lines = makeSampleLines(2, true);
    const mockup = C.computeMockupPricing(5000, 10);
    const pose = C.computePosePricing(5000, 2, 5);

    const exp1 = C.buildExport(st, { client: st.quote.client, clientStatus: st.quote.clientStatus, mockup, pose, template: '1' });
    const exp2 = C.buildExport(st, { client: st.quote.client, clientStatus: st.quote.clientStatus, mockup, pose, template: '2' });

    // Le modèle 2 n'est qu'une présentation : mêmes données métier, mêmes montants
    assert.strictEqual(exp2.doc.total, exp1.doc.total, 'Le total doit être identique entre les modèles');
    assert.strictEqual(exp2.doc.subtotal, exp1.doc.subtotal);
    assert.deepStrictEqual(plain(exp2.doc.mockup), plain(exp1.doc.mockup));
    assert.deepStrictEqual(plain(exp2.doc.pose), plain(exp1.doc.pose));

    const parsed = C.parsePdfBytes(exp2.bytes);
    assert.strictEqual(parsed.ok, true, parsed.error || '');
    assert(parsed.pages.length >= 1, 'Le modèle 2 doit produire au moins une page');
    const texts = [];
    parsed.pages.forEach((p) => { p.ops.forEach((op) => { if (op.type === 'text') texts.push(op.text); }); });
    assert(texts.includes('DEVIS'), 'Titre DEVIS absent du modèle 2');
    assert(texts.includes('Désignations') && texts.includes('Qte') && texts.includes('PU') && texts.includes('Montant'),
      'En-têtes de tableau du modèle de référence absents');
    assert(texts.includes('Total :') && texts.includes('Déjà reçu :') && texts.includes('SOLDE A PAYER :'),
      'Lignes Total / Déjà reçu / SOLDE A PAYER absentes');
    assert(texts.includes('Facturé à :'), 'Libellé « Facturé à : » absent');
    assert(texts.some((t) => t.includes('Merci pour votre confiance, TM Digital CI')), 'Mention de remerciement absente');
    assert(texts.some((t) => t.startsWith('N° : ')), 'Référence du devis absente');
    assert(texts.some((t) => t.startsWith('Date : ')), 'Date du devis absente');
    assert.strictEqual(texts.filter((t) => t.startsWith('Frais de pose')).length, 1, 'Une seule ligne Frais de pose attendue');
    const totalTxt = C.money(exp2.doc.total);
    const normSp2 = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
    assert(texts.some((t) => normSp2(t) === normSp2(totalTxt)), 'Montant total du modèle 2 incorrect : ' + totalTxt);
    // Bandeaux colorés du modèle 2 : palette navy de la référence par défaut
    const def2 = C.resolvePdfTheme({}, '2');
    assert.strictEqual(def2.primary, '0.118 0.227 0.541', 'Navy #1e3a8a attendu par défaut pour le modèle 2');
    const bgFills = [];
    parsed.pages.forEach((p) => { p.ops.forEach((op) => { if (op.type === 'rect' && op.fill) bgFills.push(op.color); }); });
    assert(bgFills.includes(def2.background), 'Fonds colorés du modèle 2 absents');
    // Police Helvetica (F5) de la référence
    const fontRefs = new Set();
    parsed.pages.forEach((p) => { p.ops.forEach((op) => { if (op.type === 'text') fontRefs.add(op.font); }); });
    assert(fontRefs.has('F5'), 'Police Helvetica attendue dans le modèle 2');
    assert(!fontRefs.has('F1'), 'Le modèle 2 ne doit pas utiliser la police Times du modèle 1');

    // Géométrie exacte du document de référence « Modèle 2 PDF.pdf »
    const ops = parsed.pages[0].ops;
    const H = 841.92;
    const devis = ops.find((o) => o.type === 'text' && o.text === 'DEVIS');
    assert(devis, 'Titre DEVIS absent');
    assert(Math.abs(devis.matrix[4] - 483.26) < 1, `Titre DEVIS mal positionné (x=${devis.matrix[4]})`);
    assert(Math.abs(devis.matrix[5] - (H - 57.23)) < 0.3, `Titre DEVIS mal positionné (y=${devis.matrix[5]})`);
    const company = ops.find((o) => o.type === 'text' && o.text === 'TM Digital CI');
    assert(company, 'Nom de société absent');
    assert(Math.abs(company.matrix[4] - 40) < 0.1 && Math.abs(company.matrix[5] - (H - 54.36)) < 0.3, 'Bloc société mal positionné');
    const headerRect = ops.find((o) => o.type === 'rect' && o.fill && Math.abs(o.h - 20) < 0.2 && o.color === '0.118 0.227 0.541');
    assert(headerRect, 'Bandeau d\'en-tête navy absent');
    assert(Math.abs(headerRect.x - 40) < 0.1 && Math.abs(headerRect.w - 515) < 0.1, 'Bandeau d\'en-tête mal dimensionné');
    assert(Math.abs(headerRect.y - (H - 264.826 - 20)) < 0.3, 'Bandeau d\'en-tête mal positionné');
    const totalsBox = ops.find((o) => o.type === 'rect' && o.fill && Math.abs(o.w - 215) < 0.2 && Math.abs(o.h - 65) < 0.2);
    assert(totalsBox, 'Encadré des montants absent');
    assert(Math.abs(totalsBox.x - 340) < 0.1, 'Encadré des montants mal positionné');
    const sep = ops.find((o) => o.type === 'line' && Math.abs(o.y1 - (H - 130)) < 0.2);
    assert(sep, 'Filet supérieur du modèle 2 absent');
  });

  await test('choix du modèle PDF : défaut modèle 1, persistance et valeurs invalides', async () => {
    assert.strictEqual(C.DEFAULT_PDF_TEMPLATE, '1');
    assert.strictEqual(C.PDF_TEMPLATES.length, 2, 'Deux modèles exactement');
    const st = C.defaultState();
    assert.strictEqual(st.settings.pdfTemplate, '1', 'Modèle 1 par défaut');
    st.settings.pdfTemplate = '2';
    const norm = C.normalizeState(JSON.parse(JSON.stringify(st)));
    assert.strictEqual(norm.settings.pdfTemplate, '2', 'Le choix doit persister');
    st.settings.pdfTemplate = 'x';
    const norm2 = C.normalizeState(JSON.parse(JSON.stringify(st)));
    assert.strictEqual(norm2.settings.pdfTemplate, '1', 'Valeur invalide -> modèle 1');
    assert.strictEqual(C.PDF_TEMPLATES.some((t) => t.id === '3'), false, 'Aucun troisième modèle');
  });

  await test('thème de couleurs : défauts par modèle, validation, contraste et application', async () => {
    const def = C.resolvePdfTheme({});
    assert.strictEqual(def.primary, '0.000 0.439 0.753', 'Couleur principale par défaut du modèle 1 (#0070C0)');
    assert.strictEqual(def.background, '0.000 0.439 0.753', 'Couleur de fond par défaut du modèle 1 (#0070C0)');
    assert.strictEqual(def.onBackground, '1 1 1', 'Texte blanc attendu sur fond sombre par défaut');

    // Modèle 2 : palette exacte de la référence (navy #1e3a8a)
    const def2 = C.resolvePdfTheme({}, '2');
    assert.strictEqual(def2.primary, '0.118 0.227 0.541');
    assert.strictEqual(def2.background, '0.118 0.227 0.541');

    const light = C.resolvePdfTheme({ pdfColors: { primary: '#800000', background: '#e8f4f8' } });
    assert.strictEqual(light.primary, '0.502 0.000 0.000');
    assert.strictEqual(light.background, '0.910 0.957 0.973');
    assert.strictEqual(light.onBackground, '0.05 0.05 0.05', 'Texte sombre attendu sur fond clair');

    const bad = C.resolvePdfTheme({ pdfColors: { primary: 'red', background: '#12345' } });
    assert.strictEqual(bad.primary, def.primary, 'Couleur principale invalide -> défaut');
    assert.strictEqual(bad.background, def.background, 'Couleur de fond invalide -> défaut');

    // Persistance via normalizeState (personnalisation explicite)
    const st = C.defaultState();
    st.settings.pdfColors = { primary: '#123456', background: '#abcdef' };
    st.settings.pdfColorsCustom = true;
    const norm = C.normalizeState(JSON.parse(JSON.stringify(st)));
    assert.strictEqual(norm.settings.pdfColors.primary, '#123456');
    assert.strictEqual(norm.settings.pdfColors.background, '#abcdef');
    assert.strictEqual(norm.settings.pdfColorsCustom, true);
    const st2 = C.defaultState();
    st2.settings.pdfColors = { primary: 'notacolor', background: '#zzzzzz' };
    const norm2 = C.normalizeState(JSON.parse(JSON.stringify(st2)));
    assert.strictEqual(norm2.settings.pdfColors.primary, C.DEFAULT_PDF_COLORS.primary);
    assert.strictEqual(norm2.settings.pdfColors.background, C.DEFAULT_PDF_COLORS.background);
    // Ancien état sans indicateur et avec les couleurs par défaut : non personnalisé
    assert.strictEqual(C.defaultState().settings.pdfColorsCustom, false);
    assert.strictEqual(C.effectivePdfColors(C.defaultState().settings, '2').primary, '#1e3a8a');

    // Application des couleurs personnalisées aux deux modèles
    st.lines = makeSampleLines(2, false);
    for (const template of ['1', '2']) {
      const exp = C.buildExport(st, { client: 'Client', clientStatus: 'Entreprise', template, mockup: C.computeMockupPricing(5000, 0) });
      const parsed = C.parsePdfBytes(exp.bytes);
      assert.strictEqual(parsed.ok, true);
      let hasPrimary = false, hasBg = false;
      parsed.pages.forEach((p) => {
        p.ops.forEach((op) => {
          if (op.type === 'text' && op.color === '0.071 0.204 0.337') hasPrimary = true;   // #123456
          if (op.type === 'rect' && op.fill && op.color === '0.671 0.804 0.937') hasBg = true; // #abcdef
        });
      });
      assert(hasPrimary, `Couleur principale absente du modèle ${template}`);
      assert(hasBg, `Couleur des fonds absente du modèle ${template}`);
    }
    // Sans personnalisation, chaque modèle garde sa palette propre
    const st3 = C.defaultState();
    st3.lines = makeSampleLines(1, false);
    const m2 = C.buildExport(st3, { client: 'Client', clientStatus: 'Entreprise', template: '2' });
    const m2p = C.parsePdfBytes(m2.bytes);
    let navy = false;
    m2p.pages.forEach((p) => p.ops.forEach((op) => {
      if (op.type === 'rect' && op.fill && op.color === '0.118 0.227 0.541') navy = true;
    }));
    assert(navy, 'Palette par défaut du modèle 2 non appliquée');
  });

  await test('empreinte PDF : stable pour les mêmes données, différente dès qu\'un élément change', async () => {
    const st = C.defaultState();
    st.lines = makeSampleLines(2, false);
    st.quote.client = 'Client A';
    const fp1 = C.pdfDataFingerprint(st.quote, st.settings.pdfTemplate, st.settings.pdfColors);
    const fp2 = C.pdfDataFingerprint(st.quote, st.settings.pdfTemplate, st.settings.pdfColors);
    assert.strictEqual(fp1, fp2, 'Empreinte stable pour des données identiques');
    st.quote.client = 'Client B';
    const fp3 = C.pdfDataFingerprint(st.quote, st.settings.pdfTemplate, st.settings.pdfColors);
    assert.notStrictEqual(fp1, fp3, 'L\'empreinte change avec le client');
    st.settings.pdfTemplate = '2';
    const fp4 = C.pdfDataFingerprint(st.quote, st.settings.pdfTemplate, st.settings.pdfColors);
    assert.notStrictEqual(fp3, fp4, 'L\'empreinte change avec le modèle');
    st.settings.pdfColors = { primary: '#123456', background: '#abcdef' };
    const fp5 = C.pdfDataFingerprint(st.quote, st.settings.pdfTemplate, st.settings.pdfColors);
    assert.notStrictEqual(fp4, fp5, 'L\'empreinte change avec les couleurs');
  });

  await test('parseur PDF : pages, textes, images et rejet propre des fichiers invalides', async () => {
    const st = C.defaultState();
    st.lines = makeSampleLines(1, false);
    st.settings.logo = { dataUrl: makeMinimalJpegDataUrl(120, 60), w: 120, h: 60 };
    const exp = C.buildExport(st, { client: 'Client', clientStatus: 'Entreprise' });
    const parsed = C.parsePdfBytes(exp.bytes);
    assert.strictEqual(parsed.ok, true, parsed.error || '');
    assert(parsed.pages.length >= 1);
    const allTexts = [];
    parsed.pages.forEach((p) => p.ops.forEach((op) => { if (op.type === 'text') allTexts.push(op.text); }));
    assert(allTexts.includes('DEVIS'), 'Le texte du PDF doit être extrait');
    assert(allTexts.some((t) => t.startsWith('Bâche')), 'Les lignes du devis doivent apparaître dans le PDF');
    assert(Object.keys(parsed.images).length >= 1, 'L\'image du logo doit être extraite');
    let hasImgOp = false;
    parsed.pages.forEach((p) => p.ops.forEach((op) => { if (op.type === 'image') hasImgOp = true; }));
    assert(hasImgOp, 'L\'opérateur image doit apparaître dans le contenu');

    const bad = C.parsePdfBytes('ceci n\'est pas un pdf');
    assert.strictEqual(bad.ok, false, 'Un fichier invalide doit être rejeté proprement');
    const empty = C.parsePdfBytes(new Uint8Array([37, 80, 68, 70]));
    assert.strictEqual(empty.ok, false, 'Un PDF sans objet doit être rejeté');

    // Document long : plusieurs pages, chacune avec du contenu, pieds de page numérotés
    for (const template of ['1', '2']) {
      const stLong = C.defaultState();
      stLong.lines = makeSampleLines(25, true);
      const longPdf = C.buildExport(stLong, { client: 'Client Long', clientStatus: 'Entreprise', template });
      const parsedLong = C.parsePdfBytes(longPdf.bytes);
      assert.strictEqual(parsedLong.ok, true, parsedLong.error || '');
      assert(parsedLong.pages.length > 1, `Le modèle ${template} doit paginer un devis de 25 lignes`);
      parsedLong.pages.forEach((p, idx) => {
        const ops = p.ops.filter((op) => op.type === 'text');
        assert(ops.length > 0, `Page ${idx + 1} du modèle ${template} sans texte`);
      });
      const longTexts = [];
      parsedLong.pages.forEach((p) => p.ops.forEach((op) => { if (op.type === 'text') longTexts.push(op.text); }));
      assert(longTexts.includes('Page 1 / ' + parsedLong.pages.length), `Pagination absente (modèle ${template})`);
      assert(longTexts.includes('Page ' + parsedLong.pages.length + ' / ' + parsedLong.pages.length), `Dernière page non numérotée (modèle ${template})`);
      assert.strictEqual(longTexts.filter((t) => t.startsWith('Frais de pose')).length, 1, `Une seule ligne Frais de pose attendue (modèle ${template})`);
    }
  });

  await test('compatibilité des anciennes saisies : entrée reconstruite en mètres, montant conservé', async () => {
    // Ligne ancienne « 200 » en mètres (règle des centièmes) avec lm = 2 : au
    // chargement, l'entrée redevient « 2 » (saisie naturelle) sans toucher aux
    // mètres normalisés ni au montant.
    const st = C.defaultState();
    st.lines = [{ type: 'normale', l: '200', lu: 'm', lm: 2, h: '90', hu: 'cm', wm: 0.9, qty: 1, surface: 1.8 }];
    const norm = C.normalizeState(JSON.parse(JSON.stringify(st)));
    assert.strictEqual(norm.lines[0].l, '2', 'L\'entrée affichée doit devenir « 2 » (2 m)');
    assert.strictEqual(norm.lines[0].lm, 2);
    assert.strictEqual(C.lineAmount(norm, norm.lines[0]), 5400, 'Le montant reste inchangé');
    assert.strictEqual(C.parseDimension('200', 'm').meters, 200, 'La saisie « 200 » en mètres représente bien 200 m');
  });

  console.log('\n' + passed + ' test(s) réussi(s), ' + failed + ' échec(s).');
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
