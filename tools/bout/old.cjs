// 지금 판(gh-pages 가지를 읽기만 해서 임시 폴더에 풀어 둔 사본)에 지어낸 하루치 문자를 넣고 엑셀까지 가며 사람 손을 센다.
// AI 자리에는 가짜 답을 끼운다(브라우저가 AI 주소로 보내는 요청을 가로챈다). 그 밖에 밖으로 나가는 요청은 모두 막는다.
// run.cjs가 부른다. mode는 'min'(꼭 해야 하는 것만) 또는 'careful'(빨간 확인 표시도 하나씩 눌러 확인).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const PORT = 8790;

exports.measureOld = async ({ browser, scenario, oldDir, outDir, mode, counter, sheetOf, thursday }) => {
  const OUT = path.join(outDir, `old-${mode}`) + path.sep;
  fs.mkdirSync(OUT, { recursive: true });
  const blank = { recipient_name: '', recipient_phone: '', address: '', items: '', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '' };

  // 지금 판의 파일을 이 컴퓨터 안에서만 내준다
  const server = http.createServer((req, res) => {
    const file = path.join(oldDir, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!file.startsWith(oldDir) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${PORT}/`;

  try {
    // 폰의 문자 백업 앱이 만드는 모양의 파일 (받은 문자만)
    const t0 = Date.now() - 60 * 60000;
    const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const xml = `<?xml version='1.0' encoding='UTF-8'?>\n<smses count="${scenario.messages.length}">\n${scenario.messages.map((m) => `  <sms address="${m.from}" date="${t0 + m.min * 60000}" type="1" body="${escAttr(m.body)}" />`).join('\n')}\n</smses>\n`;
    fs.writeFileSync(OUT + 'sms-backup.xml', xml);

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
    // 날마다 쓰는 상태: API 키는 이미 넣어 둔 것으로 친다 (가짜 글자)
    await ctx.addInitScript(() => { try { localStorage.setItem('tb_api_key', 'local-fake-key'); } catch (e) { /* 무시 */ } });
    let asked = 0;
    await ctx.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.startsWith(BASE)) return route.continue();
      if (url.startsWith('https://api.anthropic.com/v1/messages')) {
        // 가짜 AI: 요청 글에서 손님 번호를 찾아 정해 둔 답을 한다. 진짜 AI로는 보내지 않는다.
        asked += 1;
        const body = JSON.parse(route.request().postData() || '{}');
        const m = JSON.stringify(body.messages || '').match(/손님 번호: ([\d-]+)/);
        const a = scenario.answers[m ? m[1].replace(/\D/g, '') : ''];
        const reply = (input) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input }] }) });
        if (!a) return reply({ orders: [], summary: '' });
        if (a.fail) return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: 'refused' } }) });
        return reply({ orders: a.orders.map((o) => ({ ...blank, ...o, ship_date: o.ship_date === 'THURSDAY' ? thursday() : (o.ship_date || '') })), summary: a.summary || '' });
      }
      return route.abort(); // 그 밖의 바깥 주소는 막는다
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const { c, click, fill, file } = counter(page);

    // 1. 연다
    await page.goto(`${BASE}index.html`);
    await page.waitForSelector('#btnPick');
    // 2. 폰에서 옮겨 온 백업 파일을 고른다
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click('#btnPick', '백업 파일 고르기')]);
    file('백업 파일 (파일 창에서 찾아 고름)');
    await chooser.setFiles(OUT + 'sms-backup.xml');
    await page.waitForSelector('#loaded:not([hidden])');
    // 3. AI로 읽기
    await click('#btnRead', 'AI로 읽기');
    await page.waitForSelector('#secReview:not([hidden])', { timeout: 60000 });
    await page.waitForFunction(() => !document.querySelector('#btnRead').disabled, null, { timeout: 60000 });
    await page.waitForTimeout(500);

    // 줄을 품목 글로 찾는다
    const rowId = (items) => page.evaluate((want) => { for (const tr of document.querySelectorAll('#rows tr[data-id]')) { const t = tr.querySelector('textarea[aria-label="품목명"]'); if (t && t.value === want) return tr.getAttribute('data-id'); } return null; }, items);
    const cell = (id, label) => page.locator(`#rows tr[data-id="${id}"] [aria-label="${label}"]`);

    // 4. 읽지 못한 대화: 직접 입력하고 넘긴다
    const failKey = Object.keys(scenario.answers).find((k) => scenario.answers[k].fail);
    const man = scenario.manual[failKey];
    const openFailed = async () => { if (!(await page.locator('#detFailed').evaluate((d) => d.open))) await click('#detFailed summary', '읽지 못한 대화 펼치기'); };
    await openFailed();
    await click(page.locator('#failedList .listrow').first().locator('button:has-text("직접 입력")'), '읽지 못한 대화: 직접 입력');
    const manualId = await rowId('');
    await fill(cell(manualId, '품목명'), man.items, '직접 넣는 줄: 품목');
    await fill(cell(manualId, '받는 분'), man.name, '직접 넣는 줄: 이름');
    await fill(cell(manualId, '주소'), man.address, '직접 넣는 줄: 주소');
    await openFailed();
    await click(page.locator('#failedList .listrow').first().locator('button:has-text("넘기기")'), '읽지 못한 대화: 넘기기');

    // 5. 빈칸 채우기 (주소는 저번과 같다던 손님)
    if ((await page.locator('button.tab[data-tab="fix"]').getAttribute('aria-selected')) !== 'true') await click('button.tab[data-tab="fix"]', '고칠 주문 탭');
    const blankKey = Object.keys(scenario.manual).find((k) => k !== failKey);
    const blankId = await rowId(scenario.answers[blankKey].orders[0].items);
    const fix = scenario.manual[blankKey];
    await fill(cell(blankId, '받는 분'), fix.name, '빈칸: 이름');
    await fill(cell(blankId, '주소'), fix.address, '빈칸: 주소');

    // 6. (꼼꼼히 볼 때만) 빨간 확인 표시를 눌러 확인한다
    if (mode === 'careful') {
      for (let i = 0; i < 20; i++) {
        const chip = page.locator('#rows button.chip.red:not([disabled])');
        if (!(await chip.count())) break;
        await click(chip.first(), `빨간 표시 확인: ${(await chip.first().innerText()).trim()}`);
      }
    }
    await page.screenshot({ path: OUT + 'before-export.png', fullPage: true });

    // 7. 엑셀 내보내기
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click('#btnExport', '엑셀 내보내기')]);
    const saved = OUT + download.suggestedFilename();
    await download.saveAs(saved);
    const sheet = await sheetOf(saved);
    await ctx.close();
    return { name: `지금 판 (${mode === 'careful' ? '빨간 표시도 확인' : '꼭 해야 하는 것만'})`, count: c, sheet, file: download.suggestedFilename(), asked, errors, bad: [] };
  } finally {
    server.close();
  }
};
