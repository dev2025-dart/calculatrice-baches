'use strict';

/*
 * Tests Node métier, maquette, frais de pose, compatibilité des sauvegardes
 * et pagination PDF (v2.2.2).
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
  await test('36 cas métier de base conservés (dimensions, centièmes, tarifs, limites)', async () => {
    const R = C.DEFAULT_RATES;
    const base = { qty: 1, rates: R };
    const cases = [
      [{ type: 'normale', length: '200', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 5400],
      [{ type: 'vinyle', length: '200', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 6300],
      [{ type: 'decoupe', length: '200', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 7200],
      [{ type: 'microperfore', length: '200', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 9000],
      [{ type: 'transparent', length: '200', width: '90', lUnit: 'm', wUnit: 'cm' }, 1.8, 9000],
      [{ type: 'vinyle', length: '280', width: '95', lUnit: 'm', wUnit: 'cm' }, 2.66, 9310],
      [{ type: 'normale', length: '95', width: '100', lUnit: 'm', wUnit: 'cm' }, 0.95, 2850],
      [{ type: 'normale', length: '125', width: '200', lUnit: 'm', wUnit: 'm' }, 2.5, 7500],
      [{ type: 'normale', length: '1000', width: '100', lUnit: 'm', wUnit: 'cm' }, 10, 30000],
      [{ type: 'vinyle', length: '2,5', width: '1,2', lUnit: 'm', wUnit: 'm' }, 3, 10500],
      [{ type: 'vinyle', length: '2.5', width: '1,2', lUnit: 'm', wUnit: 'm' }, 3, 10500],
      [{ type: 'normale', length: '98', width: '125', lUnit: 'cm', wUnit: 'cm' }, 1.225, 3675],
      [{ type: 'vinyle', length: '200', width: '95', lUnit: 'cm', wUnit: 'cm' }, 1.9, 6650],
      [{ type: 'normale', length: '280', width: '100', lUnit: 'cm', wUnit: 'cm' }, 2.8, 8400],
      [{ type: 'normale', length: '125', width: '100', lUnit: 'cm', wUnit: 'cm' }, 1.25, 3750],
      [{ type: 'normale', length: '200', width: '90', lUnit: 'm', wUnit: 'cm', qty: 3 }, 1.8, 16200]
    ];
    for (const [inp, expSurf, expAmt] of cases) {
      const r = C.computeLine(Object.assign({}, base, inp));
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.surface, expSurf);
      assert.strictEqual(r.amount, expAmt);
    }
    for (const bad of [
      { length: '', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: 'abc', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '0', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '-200', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '20000', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '28000', width: '90', lUnit: 'cm', wUnit: 'cm' },
      { length: '2,5,5', width: '90', lUnit: 'm', wUnit: 'cm' },
      { length: '200', width: '90', lUnit: 'm', wUnit: 'cm', qty: '0' },
      { length: '200', width: '90', lUnit: 'm', wUnit: 'cm', qty: '2,5' }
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

  console.log('\n' + passed + ' test(s) réussi(s), ' + failed + ' échec(s).');
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
