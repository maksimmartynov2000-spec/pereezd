// Проверка: вид на ширине 393 (iPhone 15) и 744 (iPad mini), светлая и тёмная тема; список файлов в sw.js;
// номер версии, старые сохранения, обновление в фоне, стёртая копия, работа без интернета, два приложения на одном адресе.
// Запуск: node tools/check.js   (нужен Playwright; скриншоты — в .work/)
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WORK = path.join(ROOT, '.work');

// Что лежит в репозитории, но самому приложению не нужно. Всё остальное должно быть в списке FILES в sw.js.
const NOT_SITE = [/^sw\.js$/, /^tools\//, /(^|\/)\./, /\.md$/i, /^LICENSE/i, /^CNAME$/];

const PAGE = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const SW = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const RX_META = /(<meta name="app-build" content=")([^"]*)/, RX_BUILD = /^(const BUILD = ')([^']*)/m, RX_FILES = /^const FILES = \[([\s\S]*?)\];$/m;
const FILES = [...((SW.match(RX_FILES) || [])[1] || '').matchAll(/(['"])(.+?)\1/g)].map((m) => m[2]);

// Сайт на время проверок — в памяти: адрес → содержимое. Приложения лежат в папках, как на github.io.
const site = new Map();
let down = false; // «интернета нет»
let slow = 0;     // на сколько мс задерживать файлы, которые качает sw.js (у них ?v= в адресе)
const V = (n) => `2026-01-0${n}·${String(n).repeat(8)}`;
const putPage = (app, n) => site.set(app, PAGE.replace(RX_META, (_, a) => a + V(n)));
const putSw = (app, n, more = []) => site.set(app + 'sw.js', SW.replace(RX_BUILD, (_, a) => a + V(n)).replace(RX_FILES, () => 'const FILES = ' + JSON.stringify([...FILES, ...more]) + ';'));
const put = (app, n, more) => {
  for (const f of FILES) if (f !== './' && fs.existsSync(path.join(ROOT, f))) site.set(app + f, fs.readFileSync(path.join(ROOT, f)));
  putPage(app, n); putSw(app, n, more);
};
const TYPES = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', json: 'application/json', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  if (slow && req.url.includes('?v=')) await new Promise((r) => setTimeout(r, slow));
  if (down) { req.socket.destroy(); return; }
  const p = decodeURIComponent(req.url.split('?')[0]).replace(/\/index\.html$/, '/');
  if (!site.has(p)) { res.writeHead(404); res.end(); return; }
  // как GitHub Pages: браузеру разрешено держать файл 10 минут. В /fix/ — нельзя: иначе он откроет страницу без сети и без нашей копии
  res.writeHead(200, { 'Content-Type': TYPES[p.split('.').pop()] || 'text/html; charset=utf-8', 'Cache-Control': p.startsWith('/fix/') ? 'no-store' : 'max-age=600' });
  res.end(site.get(p));
});

let fails = 0;
const ok = (cond, what) => { console.log((cond ? '  ✓ ' : '  ✗ ') + what); if (!cond) fails++; };

(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  console.log('Файлы:');
  const repo = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => f && fs.existsSync(path.join(ROOT, f)) && !NOT_SITE.some((rx) => rx.test(f)));
  const lost = repo.filter((f) => !FILES.includes(f === 'index.html' ? './' : f));
  const extra = FILES.filter((f) => f !== './' && !repo.includes(f));
  ok(lost.length === 0, 'все файлы сайта есть в списке FILES в sw.js' + (lost.length ? ' — нет: ' + lost.join(', ') : ''));
  ok(extra.length === 0, 'в списке FILES нет лишнего' + (extra.length ? ' — лишние: ' + extra.join(', ') : ''));
  const mark = (PAGE.match(RX_META) || [])[2];
  ok(mark && mark === (SW.match(RX_BUILD) || [])[2], `метка в index.html и sw.js одна и та же (${mark})`);

  // ---------- номер версии: целое число, +1 в каждом PR, который меняет приложение ----------
  console.log('Версия:');
  const git = (...a) => { try { return execFileSync('git', ['-c', 'core.quotePath=false', ...a], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }).trimEnd(); } catch (e) { return null; } };
  const RX_VER = /<meta name="app-version" content="([^"]*)">/;
  const verOf = (html) => Number(((html || '').match(RX_VER) || [])[1]) || 0;
  const rawVer = (PAGE.match(RX_VER) || [])[1], ver = verOf(PAGE);
  ok(/^[1-9]\d*$/.test(rawVer || ''), `номер версии — целое число (${rawVer})`);
  const base = git('merge-base', 'origin/main', 'HEAD');
  if (!base) console.log('  – сравнить с main не с чем (нет origin/main)');
  else {
    // метки и номер сами по себе — не изменение приложения
    const bare = (t) => (t || '').replace(RX_META, '$1').replace(RX_BUILD, '$1').replace(/<meta name="app-version"[^>]*>\n?/, '').trimEnd();
    const names = (git('diff', '--name-only', base) || '').split('\n').concat(repo.filter((f) => git('cat-file', '-e', base + ':' + f) === null));
    const changed = names.some((f) => f === 'index.html' || f === 'sw.js'
      ? bare(git('show', base + ':' + f)) !== bare(fs.existsSync(path.join(ROOT, f)) ? fs.readFileSync(path.join(ROOT, f), 'utf8') : '')
      : f && !NOT_SITE.some((rx) => rx.test(f)));
    const was = verOf(git('show', base + ':index.html')), main = verOf(git('show', 'origin/main:index.html'));
    // приложение только что создано из шаблона: в main один коммит, номер в нём — от шаблона
    const first = git('rev-list', '--count', base) === '1' && git('rev-parse', '--is-shallow-repository') === 'false';
    if (!main) ok(ver >= 1, 'в main номера ещё нет — начинаем отсчёт');
    else if (!changed) ok(ver === was, `приложение не менялось — номер прежний (${was})`);
    else if (first) ok(ver === 1, 'первый PR нового приложения — версия 1');
    else ok(ver === main + 1, `приложение изменилось — номер на 1 больше, чем в main (${main} → ${main + 1})`);
  }

  put('/', 1);
  const url = origin + '/';

  const land = (p) => p.evaluate(() => { const s = document.querySelector('#splash'); if (s) s.click(); }); // закрыть заставку

  // ---------- иконка и заставка ----------
  console.log('Иконка и заставка:');
  {
    const png = fs.readFileSync(path.join(ROOT, 'icon.png'));
    ok(png.readUInt32BE(16) === 180 && png.readUInt32BE(20) === 180 && png[25] === 2, 'icon.png — 180×180, без прозрачности');
    ok(/<link rel="apple-touch-icon" href="icon\.png">/.test(PAGE), 'иконка указана для экрана «Домой»');
    const start = async (o, u = url) => {
      const c = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block', ...o });
      await c.route(/dolarapi|bcra/, (r) => r.abort());
      const p = await c.newPage(); p.bad = []; p.on('pageerror', (e) => p.bad.push(String(e)));
      await p.goto(u);
      return p;
    };
    const on = (p) => p.evaluate(() => { const s = document.querySelector('#splash'); return !!s && getComputedStyle(s).display !== 'none' && !s.classList.contains('off'); });
    const p = await start({});
    ok(await on(p) && await p.evaluate(() => window.appBusy()), 'обычный запуск — заставка есть, обновление ждёт');
    await p.waitForTimeout(3000);
    ok(await p.evaluate(() => !document.querySelector('#splash') && !window.appBusy()), 'сама закрылась');
    await p.reload(); await p.mouse.click(200, 700); await p.waitForTimeout(500);
    ok(await p.evaluate(() => !document.querySelector('#splash')) && await p.getAttribute('[data-a="tab"][data-v="day"]', 'aria-current') !== null, 'касание закрывает сразу и ничего под ней не нажимает');
    const q = await start({}, url + '?app-v=1');
    ok(!(await on(q)), 'после фонового обновления заставки нет');
    ok(p.bad.length + q.bad.length === 0, 'без ошибок JS ' + p.bad.concat(q.bad).join('; '));
    await p.context().close(); await q.context().close();
    await Promise.all([['iphone15', 393, 852], ['iphone-land', 852, 393], ['ipadmini', 744, 1133], ['desktop', 1440, 900]].flatMap(([n, w, h]) => ['light', 'dark'].map(async (s) => {
      const x = await start({ viewport: { width: w, height: h }, colorScheme: s });
      await x.waitForTimeout(1500);
      await x.screenshot({ path: path.join(WORK, `splash-${n}-${s}.png`) });
      await x.context().close();
    })));
  }

  console.log('Факты:');
  {
    const c = await browser.newContext({ serviceWorkers: 'block' }), p = await c.newPage();
    await p.route(/dolarapi|bcra/, (r) => r.abort());
    await p.goto(url); await land(p); await p.click('[data-a="tab"][data-v="fit"]');
    const bad = await p.evaluate(() => [...document.querySelectorAll('.fact')].filter((f) => { const no = f.querySelector('.tag.no'), a = f.querySelectorAll('a[href^="https://"]').length; return !f.querySelector('.tag') || (no ? a > 0 : !a); }).map((f) => f.textContent.slice(0, 60)));
    ok(bad.length === 0 && await p.evaluate(() => document.querySelectorAll('.fact').length) > 50 && !/undefined|\{ars/.test(await p.textContent('#m')), 'у каждого факта статус, у собранного — ссылка ' + bad.join('; '));
    await c.close();
  }

  console.log('Вид:');
  for (const [name, w, h] of [['iphone15', 393, 852], ['ipadmini', 744, 1133], ['ipadmini-land', 1133, 744], ['desktop', 1440, 900]]) {
    for (const scheme of ['light', 'dark']) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 1, hasTouch: true, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(String(e)));
      await page.route(/dolarapi|bcra/, (r) => r.abort()); // курс проверяем отдельно, внешние сайты здесь не нужны
      await page.goto(url);
      await land(page);
      await page.waitForTimeout(500);
      for (const tab of await page.$$eval('[data-a="tab"]', (b) => b.map((x) => x.dataset.v))) { // каждая вкладка
        await page.click(`[data-a="tab"][data-v="${tab}"]`);
        if (tab === 'fit') await page.click('details.topic summary');
        await page.waitForTimeout(100);
        const sw = await page.evaluate(() => document.documentElement.scrollWidth);
        const small = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.offsetParent && el.childNodes.length && parseFloat(getComputedStyle(el).fontSize) < 15).length);
        const low = await page.evaluate(() => [...document.querySelectorAll('button, select, input')].filter((el) => el.offsetParent && el.getBoundingClientRect().height < 43.5 && !el.closest('label')).length);
        ok(sw <= w && small === 0 && low === 0, `${name} ${scheme} ${tab}: нет прокрутки вбок (${sw} ≤ ${w}), мелкого текста (${small}) и мелких кнопок (${low})`);
        await page.screenshot({ path: path.join(WORK, `${name}-${scheme}-${tab}.png`), fullPage: true });
      }
      ok(errs.length === 0, `${name} ${scheme}: без ошибок JS ${errs.join('; ')}`);
      await ctx.close();
    }
  }

  // ---------- само приложение: два профиля, обмен ответами, курс ----------
  console.log('Двое:');
  {
    const person = async (reply) => {
      const c = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
      await c.route(/dolarapi|bcra/, reply || ((r) => r.abort()));
      const p = await c.newPage(); p.bad = [];
      p.on('pageerror', (e) => p.bad.push(String(e)));
      await p.goto(url);
      await land(p);
      return p;
    };
    const go = (p, t) => p.click(`[data-a="tab"][data-v="${t}"]`);
    const vote = (p, k, v) => p.evaluate(([k, v]) => document.querySelector(`[data-a="vote"][data-k="${k}"][data-v="${v}"]`).click(), [k, v]);
    const text = (p, s) => p.textContent(s);
    // после выбора в списке и галочки страница перерисовывается не сразу: ждём нужный текст, а не читаем с ходу
    const sees = (p, s, re) => p.waitForFunction(([s, src]) => { const e = document.querySelector(s); return e && new RegExp(src).test(e.textContent); }, [s, re.source], { timeout: 5000 }).then(() => true, () => false);
    const code = async (p) => {
      await p.evaluate(() => { navigator.share = (x) => { window.__sent = x.text; return Promise.resolve(); }; });
      await p.click('[data-a="share"]'); await p.click('[data-a="send"]');
      const t = await p.evaluate(() => window.__sent);
      await p.click('#dlg [data-a="close"]');
      return t;
    };
    const take = async (p, t) => { await p.click('[data-a="share"]'); await p.fill('#code', t); await p.click('[data-a="take"]'); };
    const a = await person(), b = await person();
    for (const p of [a, b]) await go(p, 'fit');
    await vote(a, 'visa', 'y'); await vote(a, 'tax', 'n'); await vote(a, 'med', 'q');
    await vote(b, 'visa', 'y'); await vote(b, 'tax', 'y');
    await b.evaluate(() => { document.querySelector('[data-a="set"]').click(); });
    await b.fill('#name0', '<b>Имя</b>'); await b.click('#set [data-a="close"]');
    const mine = await code(a), theirs = await code(b);
    await take(a, mine);
    ok(/ваш собственный/.test(await text(a, '#codemsg')), 'свой код себе не подставляется');
    await a.fill('#code', 'PEREEZD1.мусор'); await a.click('[data-a="take"]');
    ok(/не читается/.test(await text(a, '#codemsg')), 'испорченный код не принимается');
    await a.fill('#code', theirs); await a.click('[data-a="take"]');
    await take(b, mine);
    ok(/Совпали в 1 из 2/.test(await text(a, '#sum')) && /Налоги/.test(await text(a, '#sum')), 'у первого виден общий итог: совпало 1 из 2, обсудить налоги');
    ok(/Совпали в 1 из 2/.test(await text(b, '#sum')), 'у второго итог такой же');
    ok(await a.evaluate(() => !document.querySelector('.who b') && document.querySelector('.who').textContent.includes('<b>Имя</b>')), 'имя из кода показано как текст');
    const med = await b.evaluate(() => document.querySelector('details[data-k="med"]').innerHTML);
    ok(/ответ есть/.test(med) && !/надо выяснить/.test(med), 'чужой ответ скрыт, пока нет своего');
    await vote(b, 'med', 'q');
    ok(/Совпали в 2 из 3/.test(await text(b, '#sum')), 'ответили — ответ открылся');
    await a.click('[data-a="who"][data-v="1"]'); await a.reload(); await go(a, 'fit');
    ok(/Совпали в 1 из 2/.test(await text(a, '#sum')) && await a.getAttribute('[data-a="who"][data-v="1"]', 'aria-pressed') === 'true', 'после перезапуска всё на месте');
    await go(a, 'plan'); await a.fill('#add', 'Своё дело'); await a.press('#add', 'Enter');
    ok(/0 из 19/.test(await text(a, '#m')) && /Своё дело/.test(await text(a, '#m')), 'своё дело добавилось в план');
    await go(a, 'mon');
    ok(await a.inputValue('#rent') === 'ba-d' && /1\s080/.test(await a.textContent('#rent option:checked')), 'жильё по умолчанию — по сделкам');
    await a.selectOption('#rent', 'pal');
    ok(await sees(a, '#m', /Цен сделок по району нет/), 'у района без цен сделок так и написано');
    await a.selectOption('#rent', 'own'); await a.fill('#own', '1000'); await a.click('[data-a="life"][data-v="own"]'); await a.fill('#life', '500'); await a.click('[data-b="med"]');
    ok(await sees(a, '#total', /^\$1\s500$/), 'бюджет сложился: 1000 + 500');
    ok(a.bad.length + b.bad.length === 0, 'без ошибок JS ' + a.bad.concat(b.bad).join('; '));

    console.log('Курс:');
    let calls = 0;
    const reply = (r) => { calls++; return r.fulfill({ json: /bcra/.test(r.request().url()) ? { results: [{ fecha: '2027-01-02', detalle: [{ tipoCotizacion: 1999 }] }] } : [{ casa: 'oficial', compra: 2000, venta: 2100, fechaActualizacion: '2027-01-02T10:00:00Z' }, { casa: 'blue', compra: 2100, venta: 2200 }] }); };
    const c = await person(reply);
    await c.waitForTimeout(400);
    ok(/2\s000/.test(await text(c, '#fx')) && /обновлено сегодня/.test(await text(c, '#m')), 'курс скачался сам');
    await c.reload(); await c.waitForTimeout(300);
    ok(calls === 2, `в тот же день второй раз не скачивается (запросов ${calls})`);
    ok(/1\s605/.test(await text(b, '#m') + await b.evaluate(() => { document.querySelector('[data-a="tab"][data-v="day"]').click(); return document.querySelector('#fx').textContent; })), 'курс не скачался — виден прежний, с датой');
    for (const p of [a, b, c]) await p.context().close();
  }

  // ---------- обновление: приложение само по себе, без опоры на его содержимое ----------
  // busy и экран подменяем, чтобы проверка подходила любому приложению; страницу удлиняем, чтобы было что прокручивать
  const phone = async () => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 } });
    await ctx.addInitScript(() => {
      window.__busy = false; window.__screen = { tab: 'первая' }; window.__restored = null;
      const fix = (k, v) => Object.defineProperty(window, k, { get: () => v, set() {} });
      fix('appBusy', () => window.__busy);
      fix('appScreen', { save: () => window.__screen, restore: (s) => { window.__restored = s; } });
      document.addEventListener('readystatechange', () => { document.documentElement.style.minHeight = '4000px'; });
      new MutationObserver((_, o) => {
        if (!document.body) return;
        window.__early = window.appUpdated; // каким был признак, пока на экране ещё ничего нет
        document.body.style.minHeight = '4000px'; o.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    return ctx;
  };
  const open = async (ctx, addr) => {
    const page = await ctx.newPage();
    await page.goto(origin + addr);
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(200);
    await page.evaluate(() => { window.__same = true; }); // пропадёт, если страница перезагрузится
    return page;
  };
  const build = (page) => page.evaluate(() => window.__upd.build);
  const found = (page) => page.evaluate(() => window.__upd.found);
  const same = (page) => page.evaluate(() => window.__same === true);
  const caches_ = (page) => page.evaluate(async () => (await caches.keys()).sort());
  const check = (page) => page.evaluate(() => window.__upd.check());
  const till = (page, key, v) => page.waitForFunction(([k, v]) => window.__upd && window.__upd[k] === v, [key, v], { timeout: 6000 }).then(() => true, () => false);
  const vis = async (page, state) => {
    await page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { get: () => s, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state).catch(() => {}); // страница могла уже уйти на новую версию
    await page.waitForTimeout(1000);
  };
  const saved = (page) => page.evaluate(() => Object.keys(localStorage).sort());
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const updated = async (page, v) => eq(await page.evaluate(() => [window.__early, window.appUpdated]), [v, v]); // и до первого экрана, и потом

  console.log('Старые сохранения:');
  put('/saves/', 1);
  for (const s of JSON.parse(fs.readFileSync(path.join(__dirname, 'saves.json'), 'utf8'))) {
    const c = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
    // ключ — как APP_KEY в index.html; поменяли его в приложении — прогресс у людей пропадёт, и проверка это покажет
    await c.addInitScript((d) => { for (const k in d) localStorage.setItem('app-' + location.pathname.replace(/[^a-z0-9]+/gi, '-') + ':' + k, JSON.stringify(d[k])); }, s['данные']);
    const p = await c.newPage(), bad = [];
    p.on('pageerror', (e) => bad.push(String(e)));
    await p.goto(origin + '/saves/');
    await p.waitForTimeout(300);
    for (const [sel, want] of Object.entries(s['видно'])) {
      const got = await p.evaluate((q) => { const el = document.querySelector(q); return el && ('value' in el ? el.value : el.textContent.trim()); }, sel);
      if (got !== want) bad.push(`${sel}: «${got}» вместо «${want}»`);
    }
    ok(bad.length === 0, s['что'] + (bad.length ? ' — ' + bad.join('; ') : ''));
    await c.close();
  }

  console.log('Обновление в фоне:');
  put('/one/', 1);
  let ctx = await phone(), page = await open(ctx, '/one/?class=7#part');
  ok(eq([await page.evaluate(() => window.__upd.on), await found(page), await caches_(page)], [true, '', ['app:/one/:' + V(1)]]), 'первый запуск — копия на устройстве, имя из адреса приложения');
  // версия может стоять и в закрытых настройках — главное, чтобы была на странице
  ok(new RegExp('Версия\\s*' + ver + '(?![\\d·.-])').test(await page.evaluate(() => { const b = document.body.cloneNode(true); b.querySelectorAll('script, style').forEach((x) => x.remove()); return b.textContent; })), `человек видит «Версия ${ver}»`);
  ok(await updated(page, false), 'обычный запуск — appUpdated: false');
  await vis(page, 'hidden'); await vis(page, 'visible');
  ok(await same(page), 'та же версия — свернули и вернулись, ничего не происходит');

  const note = await page.$('#note'); // заметка есть только в самом шаблоне
  if (note) { await note.fill('пишу заметку'); await note.evaluate((el) => el.blur()); }
  await page.evaluate(() => { window.scrollTo(0, 777); window.__screen = { tab: 'третья' }; });
  const keys = await saved(page);
  put('/one/', 2);
  await page.waitForFunction(() => !document.querySelector('#splash')); // заставка на снимок попасть не должна
  const before = await page.screenshot();
  await check(page);
  ok(await till(page, 'found', V(2)), 'новая версия скачалась');
  await page.waitForTimeout(500);
  ok(await same(page) && await build(page) === V(1) && before.equals(await page.screenshot()), 'на экране ничего не изменилось, перезагрузки нет');
  await vis(page, 'hidden');
  ok(await till(page, 'build', V(2)), 'свернули — включилась новая версия');
  ok(await page.evaluate(() => Math.round(window.scrollY)) === 777, 'прокрутка на месте');
  ok(eq(await page.evaluate(() => window.__restored), { tab: 'третья' }), 'свой экран вернулся (appScreen)');
  ok(await updated(page, true), 'appUpdated: true, и готов до первого экрана — заставку можно не показывать');
  const kept = await saved(page);
  ok(keys.every((k) => kept.includes(k)), 'сохранения на месте');
  ok(page.url() === origin + '/one/?class=7#part', 'адрес прежний, без служебной метки');
  ok(eq(await caches_(page), ['app:/one/:' + V(2)]), 'прежняя копия удалена');
  if (note) ok(await page.inputValue('#note') === 'пишу заметку', 'заметка сохранилась');
  await page.reload();
  ok(await updated(page, false), 'страницу перезагрузили — appUpdated снова false');

  await page.evaluate(() => {
    window.__same = true;
    const t = document.createElement('textarea'); t.id = '__field'; document.body.prepend(t); t.focus();
  });
  put('/one/', 3);
  await check(page); await till(page, 'found', V(3));
  await vis(page, 'hidden');
  ok(await same(page), 'курсор в поле ввода — не обновляется, даже если свернули');
  await vis(page, 'visible');
  await page.evaluate(() => { document.activeElement.blur(); window.__busy = true; });
  await vis(page, 'hidden');
  ok(await same(page), 'appBusy вернула true — не обновляется');
  await vis(page, 'visible');
  await page.evaluate(() => { window.__busy = false; });
  await page.waitForTimeout(300);
  ok(await same(page), 'освободился, но приложение на экране — не перезагружается');
  await vis(page, 'hidden');
  ok(await till(page, 'build', V(3)), 'свернули свободным — обновилось');

  put('/one/', 4);
  await check(page); await till(page, 'found', V(4));
  await page.close(); page = await open(ctx, '/one/');
  ok(await till(page, 'build', V(4)), 'закрыли и открыли заново — сразу новая версия');
  ok(await updated(page, false), 'и это обычный запуск — appUpdated: false');

  console.log('Только целиком и одной версии:');
  putSw('/one/', 5); // sw.js уже новый, а страницу сервер отдаёт прежнюю
  await check(page); await page.waitForTimeout(1000);
  ok(eq([await found(page), await caches_(page)], ['', ['app:/one/:' + V(4)]]), 'метки не совпали — работает прежняя версия');
  put('/one/', 5, ['img/проба 1.txt']); // файл из списка не скачивается
  await check(page); await page.waitForTimeout(1000);
  ok(eq([await found(page), await caches_(page)], ['', ['app:/one/:' + V(4)]]), 'один файл не скачался — работает прежняя версия');
  site.set('/one/img/проба 1.txt', 'картинка');
  await check(page);
  ok(await till(page, 'found', V(5)), 'всё на месте — новая версия принята');
  await vis(page, 'hidden');
  ok(await till(page, 'build', V(5)), 'и включилась');

  console.log('Два приложения на одном адресе:');
  put('/one-2/', 1); put('/', 1); // похожее имя и приложение в корне
  const two = await open(ctx, '/one-2/'), root = await open(ctx, '/');
  await page.evaluate(() => caches.open('чужая копия'));
  const others = ['app:/:' + V(1), 'app:/one-2/:' + V(1), 'чужая копия'];
  put('/one/', 6);
  await check(page); await till(page, 'found', V(6)); await vis(page, 'hidden');
  ok(await till(page, 'build', V(6)), 'первое обновилось');
  ok(eq(await caches_(page), [...others, 'app:/one/:' + V(6)].sort()), 'чужие копии целы');
  put('/', 2);
  await check(root); await till(root, 'found', V(2)); await vis(root, 'hidden'); await till(root, 'build', V(2));
  ok(eq(await caches_(page), ['app:/:' + V(2), 'app:/one-2/:' + V(1), 'app:/one/:' + V(6), 'чужая копия'].sort()), 'приложение в корне тоже чужого не трогает');
  ok(await same(two) && await build(two) === V(1), 'второе не заметило');

  console.log('Копию на устройстве стёрли:');
  put('/fix/', 1, ['img/a.txt']); site.set('/fix/img/a.txt', 'картинка');
  let fix = await open(ctx, '/fix/');
  const FIX = 'app:/fix/:' + V(1);
  const OWN = FILES.map((f) => '/fix/' + f.replace('./', '')).sort(); // файлы самого приложения
  const inCopy = (p) => p.evaluate(async (n) => (await (await caches.open(n)).keys()).map((r) => new URL(r.url).pathname).sort(), FIX);
  const filled = async (p) => { for (let i = 0; i < 30; i++) { if (eq(await inCopy(p), [...OWN, '/fix/img/a.txt'].sort())) return true; await p.waitForTimeout(200); } return false; };
  const reopen = async (p) => { await p.close(); return open(ctx, '/fix/'); };
  const foreign = (await caches_(fix)).filter((k) => k !== FIX);
  const offline = async (on) => { down = on; await ctx.setOffline(on); };

  await fix.evaluate((n) => caches.delete(n), FIX);
  slow = 1500;
  fix = await reopen(fix);
  ok(await build(fix) === V(1) && eq(await inCopy(fix), []), 'открыли с интернетом — приложение на экране раньше, чем докачалась копия');
  ok(await filled(fix) && await same(fix), 'копия докачалась сама, без перезагрузки');
  slow = 0;
  ok(eq((await caches_(fix)).filter((k) => k !== FIX), foreign), 'чужие копии целы');
  await fix.close(); await offline(true);
  fix = await ctx.newPage();
  ok(await fix.goto(origin + '/fix/').then(() => true, () => false) && await build(fix) === V(1), 'и без интернета приложение открывается');
  ok(await fix.evaluate(() => fetch('img/a.txt').then((r) => r.text(), () => '')) === 'картинка', 'файлы — тоже с устройства');

  await fix.evaluate(async (n) => (await caches.open(n)).delete('img/a.txt'), FIX);
  await fix.close(); fix = await ctx.newPage();
  ok(await fix.goto(origin + '/fix/').then(() => true, () => false) && await build(fix) === V(1), 'пропал один файл, связи нет — приложение всё равно открывается');
  await offline(false);
  fix = await reopen(fix);
  ok(await filled(fix), 'связь появилась — файл вернулся');

  await fix.evaluate(async (n) => (await caches.open(n)).delete('img/a.txt'), FIX);
  putPage('/fix/', 2); site.set('/fix/img/a.txt', 'картинка новой версии'); // страница на сайте уже другая, sw.js — ещё прежний
  fix = await reopen(fix); await fix.waitForTimeout(1000);
  ok(await build(fix) === V(1) && eq(await inCopy(fix), OWN), 'на сайте другая версия — её файлы в копию не попадают');
  put('/fix/', 2, ['img/a.txt']);
  await check(fix); await till(fix, 'found', V(2)); await vis(fix, 'hidden');
  ok(await till(fix, 'build', V(2)) && eq((await caches_(fix)).filter((k) => k.startsWith('app:/fix/')), ['app:/fix/:' + V(2)]), 'выкладка закончилась — обновилось как обычно');
  await fix.close();

  console.log('Без интернета:');
  put('/one-2/', 2, ['img/проба 1.txt']); site.set('/one-2/img/проба 1.txt', 'картинка');
  await check(two); await till(two, 'found', V(2));
  for (const p of [page, two, root]) await p.close();
  down = true; await ctx.setOffline(true);
  const errs = [];
  for (const [addr, n] of [['/one/', 6], ['/one/index.html', 6], ['/one-2/?class=7', 2], ['/', 2]]) {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(String(e)));
    p.on('requestfailed', (r) => { if (r.url().startsWith(origin) && !/\/sw\.js$/.test(r.url())) errs.push(r.url()); });
    const opened = await p.goto(origin + addr).then(() => true, () => false);
    ok(opened && await till(p, 'build', V(n)), `${addr} открывается`);
    if (addr.startsWith('/one-2/') && opened) ok(await p.evaluate(() => fetch('img/проба 1.txt').then((r) => r.text(), () => '')) === 'картинка', 'файл из папки — тоже с устройства');
    if (opened) await check(p);
    await p.close();
  }
  ok(errs.length === 0, 'без ошибок ' + errs.join('; '));
  down = false; await ctx.setOffline(false);
  await ctx.close();

  await browser.close();
  server.close();
  console.log(fails ? `\nНе прошло: ${fails}` : '\nВсё прошло. Скриншоты — в .work/');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
