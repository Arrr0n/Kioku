// Kleiner Browser-Test für Kioku. Aufruf: node tests/browser-test.js (braucht Playwright)
// Prüft: Seite anlegen, verlinken, umbenennen, Sicherung herunterladen und laden,
// und dass alte Daten (mit Staffeln, Folgen und eigenem Stand) weiter funktionieren.
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };

// So sahen Seiten vor dem 18.12.2026 aus, als es Folgen zum Abhaken und "Mein Stand" noch gab.
const ALT = {
  id: 'alt1', title: 'Alte Serie', type: 'Serie', parent: '', body: 'Alter Text', cats: ['Test'], tags: [], gallery: [], rels: [], events: [],
  info: [{ k: 'Studio', v: 'Altes Studio' }], status: 'Dabei', progress: 'Ep. 1/2', rating: 8, created: 1, updated: 1,
  seasons: [{ name: 'Staffel 1', eps: [{ n: '1', t: 'Anfang', d: 'Kurz', seen: true }, { n: '2', t: 'Weiter', d: '', seen: false }] }],
};

const server = http.createServer((q, r) => {
  const f = path.join(ROOT, q.url === '/' ? 'index.html' : path.normalize(q.url.split('?')[0]));
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  r.end(fs.readFileSync(f));
});

const store = (page, name) => page.evaluate(n => new Promise((ok, no) => {
  const o = indexedDB.open('mein-wiki', 2);
  o.onerror = () => no(o.error);
  o.onsuccess = () => { const g = o.result.transaction(n).objectStore(n).getAll(); g.onsuccess = () => { o.result.close(); ok(g.result); }; };
}), name);

(async () => {
  await new Promise(ok => server.listen(0, ok));
  const URL0 = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch(), errors = [];
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(URL0);
    await page.locator('.nb.plus').waitFor();
    return page;
  };
  const save = async page => { await page.click('#sv'); await page.locator('#ef').waitFor({ state: 'detached' }); };
  const create = async (page, title, body) => {
    await page.click('.nb.plus');
    await page.fill('#f-title', title);
    await page.fill('#f-type', 'Serie');
    await page.fill('#f-body', body);
    await save(page);
  };
  const more = page => page.click('#nav [data-nav="more"]');
  const sub = async (page, k) => { await more(page); await page.click(`[data-act="msub"][data-k="${k}"]`); };
  const load = async (page, file) => {
    await sub(page, 'data');
    await page.setInputFiles('#impf', file);
    await page.locator('#mo').getByRole('button', { name: 'Laden', exact: true }).click();
    await page.getByText(/\d+ Seiten geladen/).waitFor();
  };
  const step = n => console.log('ok  ' + n);
  try {
    const page = await open();
    await create(page, 'Ziel', 'Text der Zielseite');
    await create(page, 'Quelle', 'Siehe [[Ziel]] und [[Ziel|dort]].');
    assert.equal((await store(page, 'pages')).length, 2);
    step('Seiten anlegen');

    await page.locator('#main a.wl', { hasText: 'Ziel' }).click();
    await page.getByText('Text der Zielseite').first().waitFor();
    step('Link öffnet die Zielseite');

    await page.locator('#main [data-act="edit"]').first().click();
    await page.fill('#f-title', 'Neues Ziel');
    await save(page);
    await page.waitForFunction(() => new Promise(ok => {
      const o = indexedDB.open('mein-wiki', 2);
      o.onsuccess = () => { const g = o.result.transaction('pages').objectStore('pages').getAll(); g.onsuccess = () => { o.result.close(); ok(g.result.some(p => p.body === 'Siehe [[Neues Ziel]] und [[Neues Ziel|dort]].')); }; };
    }));
    step('Umbenennen passt die Links an');

    await sub(page, 'data');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act="exp"]')]);
    const file = await dl.path(), backup = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(backup.pages.length, 2);
    const before = await store(page, 'pages');
    const page2 = await open();
    assert.equal((await store(page2, 'pages')).length, 0);
    await load(page2, { name: 'sicherung.json', mimeType: 'application/json', buffer: fs.readFileSync(file) });
    assert.deepEqual(await store(page2, 'pages'), before);
    assert.equal((await store(page2, 'history')).length, (await store(page, 'history')).length);
    await page2.reload();
    await page2.getByText('Neues Ziel').first().waitFor();
    step('Sicherung herunterladen und in leerem Browser laden');

    const page3 = await open();
    await load(page3, { name: 'alt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([ALT])) });
    await page3.reload();
    await page3.locator('[data-id="alt1"]').first().click();
    await page3.getByText('Alter Text').first().waitFor();
    await page3.getByText('Altes Studio').first().waitFor();
    assert.deepEqual(await store(page3, 'pages'), [ALT]);
    await page3.locator('#main [data-act="edit"]').first().click();
    await page3.locator('#ef').waitFor();
    assert.equal(await page3.inputValue('#f-body'), 'Alter Text');
    step('Alte Daten werden unverändert geladen');

    const eps = [{ name: 'Staffel 1', eps: [{ n: '1', t: 'Anfang', d: 'Kurz' }, { n: '2', t: 'Weiter', d: '' }] }];
    const alt = async () => (await store(page3, 'pages')).find(p => p.id === 'alt1');
    const tab = page3.locator('#ptabs').getByRole('tab', { name: 'Folgen' });
    await save(page3);
    assert.deepEqual((await alt()).seasons, eps);
    await tab.click();
    await page3.getByText('1 · Anfang').waitFor();
    assert.equal(await page3.locator('.ssv button, .ssv input').count(), 0);
    step('Alte Folgenliste bleibt beim Speichern und steht ohne Häkchen auf der Seite');

    const toggle = async () => {
      await page3.locator('#main [data-act="edit"]').first().click();
      await page3.click('#edtabs [data-v="more"]');
      await page3.click('[data-act="epssw"]');
      await save(page3);
    };
    await toggle();
    assert.equal(await tab.count(), 0);
    assert.deepEqual((await alt()).seasons, eps);
    await toggle();
    assert.equal(await tab.count(), 1);
    assert.deepEqual((await alt()).seasons, eps);
    step('Folgenliste aus- und einblenden, ohne Einträge zu verlieren');

    await page3.locator('#main [data-act="edit"]').first().click();
    await page3.click('#edtabs [data-v="more"]');
    await page3.click('#addssnb');
    const neu = page3.locator('#ssns .ssn').last();
    await neu.locator('[data-act="addep"]').click();
    await neu.locator('.et').fill('Neustart');
    await neu.locator('.ed2').fill('Mit [[Held]]');
    await save(page3);
    assert.deepEqual((await alt()).seasons, [...eps, { name: 'Staffel 2', eps: [{ n: '1', t: 'Neustart', d: 'Mit [[Held]]' }] }]);
    await create(page3, 'Held', 'Text');
    assert.equal(await tab.count(), 0);
    await page3.locator('#main [data-act="edit"]').first().click();
    await page3.fill('#f-title', 'Heldin');
    await save(page3);
    await page3.getByText(/an den neuen Namen angepasst/).waitFor();
    assert.equal((await alt()).seasons[1].eps[0].d, 'Mit [[Heldin]]');
    await page3.click('#nav [data-nav="search"]');
    await page3.locator('#main input').first().fill('neustart');
    await page3.locator('#sres [data-id="alt1"]').click();
    await page3.getByText('Neustart').first().waitFor();
    if (process.env.BILDER) {
      const shot = n => page3.screenshot({ path: path.join(process.env.BILDER, n + '.png') });
      await page3.waitForTimeout(900); await shot('seite');
      await page3.locator('#main [data-act="edit"]').first().click();
      await page3.click('#edtabs [data-v="more"]');
      await page3.locator('#epsbox').scrollIntoViewIfNeeded();
      await page3.waitForTimeout(600); await shot('editor');
    }
    step('Folgen eintragen, Links darin umbenennen und über die Suche finden');

    const page4 = await open(), relPage = (id, title, rels) => ({ ...ALT, id, title, body: 'Text', seasons: [], rels });
    const REL = [relPage('r1', 'Ruffy', [{ t: 'Zoro', k: 'Freund' }, { t: 'Rayleigh', k: 'Mentor' }]), relPage('r2', 'Zoro', [{ t: 'Ruffy', k: 'Freund' }]), relPage('r3', 'Rayleigh', [{ t: 'Ruffy', k: 'Schüler' }])];
    await load(page4, { name: 'rel.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(REL)) });
    const dlg = page4.locator('#mo'), ok = () => dlg.getByRole('button', { name: 'Speichern', exact: true }).click();
    const shot4 = async n => { if (process.env.BILDER) { await page4.waitForTimeout(2500); await page4.screenshot({ path: path.join(process.env.BILDER, n + '.png') }); } };
    await sub(page4, 'rels');
    await page4.click('[data-act="rkstd"][data-k="Freund"]');
    assert.equal(await page4.locator('#rk-r').count(), 0);
    await page4.fill('#rk-n', 'Feind');
    await ok();
    await page4.getByText('Diese Beziehung gibt es schon').waitFor();
    await page4.fill('#rk-n', 'Kumpel');
    await ok();
    await dlg.locator('.mo').waitFor({ state: 'detached' });
    await page4.click('[data-act="rkstd"][data-k="Mentor"]');
    await page4.fill('#rk-n', 'Meister');
    await page4.fill('#rk-r', '');
    await ok();
    await page4.getByText('Bitte auch das Gegenstück eintragen').waitFor();
    await page4.fill('#rk-r', 'Lehrling');
    await page4.click('[data-act="rkcol"][data-v="#30d158"]');
    await shot4('beziehung-formular');
    await ok();
    await dlg.locator('.mo').waitFor({ state: 'detached' });
    await shot4('beziehung-liste');
    const [dl4] = await Promise.all([page4.waitForEvent('download'), (async () => { await sub(page4, 'data'); await page4.click('[data-act="exp"]'); })()]);
    const page5 = await open();
    await load(page5, { name: 's.json', mimeType: 'application/json', buffer: fs.readFileSync(await dl4.path()) });
    for (const p of [page4, page5]) {
      await p.reload();
      const see = async (id, yes) => {
        await p.click('#nav [data-nav="home"]');
        await p.locator(`#main [data-id="${id}"]`).first().click();
        await p.locator('#ptabs').getByRole('tab', { name: 'Beziehungen' }).click();
        await p.locator('.rh').first().waitFor();
        const h = (await p.locator('.rh').allTextContents()).map(x => x.trim());
        assert.deepEqual(h, yes);
      };
      await see('r1', ['Kumpel', 'Meister']);
      if (p === page4) await shot4('beziehung-seite');
      await see('r3', ['Lehrling']);
    }
    await page4.locator('#main [data-act="edit"]').first().click();
    await page4.click('#edtabs [data-v="rel"]');
    assert.equal(await page4.locator('.rel .rk option:checked').textContent(), 'Lehrling');
    await save(page4);
    assert.deepEqual((await store(page4, 'pages')).map(p => [p.id, p.rels]), REL.map(p => [p.id, p.rels]));
    await sub(page4, 'rels');
    await page4.click('[data-act="rkstd"][data-k="Mentor"]');
    await page4.click('[data-act="rkstdreset"]');
    await page4.getByText('Mentor ↔ Schüler').waitFor();
    step('Standard-Beziehungen ändern, sichern und zurücksetzen, ohne Einträge zu verlieren');

    assert.deepEqual(errors, []);
    step('Keine JavaScript-Fehler');
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error('FEHLER', e); process.exitCode = 1; server.close(); });
