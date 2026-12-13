// 새 판(가짜 AI를 끼워 이 컴퓨터에 띄운 서버)에 같은 하루치 문자를 넣고 엑셀까지 가며 사람 손을 센다.
// 준비(가게 만들기, 문자가 웹훅으로 들어옴, 예약 실행이 미리 읽어 둠, 기기 로그인)는 세지 않는다. 날마다 하는 일만 센다.
// run.cjs가 부른다.
//   mode  'strict' 빨간 표시가 남으면 파일을 막는 설정(기본), 'loose' 막지 않는 설정(관리자가 가게 설정에서 끔)
//   seen  꼭 봐야 할 문자에 "봤어요"를 누를지 (누르지 않아도 파일은 만들어진다)
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

exports.measureNew = async ({ browser, scenario, base, adminToken, outDir, mode, seen, counter, sheetOf }) => {
  const OUT = path.join(outDir, `new-${mode}${seen ? '' : '-noseen'}`) + path.sep;
  fs.mkdirSync(OUT, { recursive: true });
  const signing = 'local-sign-' + crypto.randomBytes(8).toString('hex');
  let shopId = '';
  // 통신 업체가 보내는 모양의 웹훅을 서명해서 보낸다
  async function hook(m, t0) {
    const params = { MessageId: 'm-' + crypto.randomBytes(6).toString('hex'), AccountId: 'acct-local', From: '+82' + m.from.slice(1), To: '+827000000001', Direction: 'inbound', Type: 'sms', Subject: '', Body: m.body, Status: 'received', NumMedia: '0', Timestamp: new Date(t0 + m.min * 60000).toISOString() };
    const url = `${base}/hook/${shopId}`;
    const sig = crypto.createHmac('sha256', signing).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64');
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Signature': sig }, body: new URLSearchParams(params).toString() });
    if (res.status !== 204) throw new Error('웹훅 ' + res.status);
  }

  /* ----- 준비 (세지 않는다) ----- */
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await admin.goto(`${base}/admin`);
  await admin.fill('input[name=token]', adminToken);
  await admin.click('button:has-text("들어가기")');
  const shopName = '겨루기수산' + crypto.randomBytes(2).toString('hex');
  await admin.fill('input[name=name]', shopName);
  await admin.click('button:has-text("더하기")');
  const box = () => admin.locator('section.box', { hasText: shopName });
  await box().locator('summary:has-text("통신 업체 연결")').click();
  await box().locator('input[name=number]').fill('070-0000-0001');
  await box().locator('input[name=account_id]').fill('acct-local');
  await box().locator('input[name=api_key]').fill('local-key-' + crypto.randomBytes(8).toString('hex'));
  await box().locator('input[name=signing]').fill(signing);
  await box().locator('input[name=register]').uncheck();
  await box().locator('form[action$="/provider"] button').click();
  shopId = (await box().locator('form[action$="/link"]').getAttribute('action')).split('/')[3];
  if (mode === 'loose') {
    // 관리자가 가게 설정에서 "빨간 표시가 남으면 막기"를 끈다
    const cfg = box().locator('form[action$="/config"]');
    if (!(await cfg.isVisible())) await box().locator('details:has(form[action$="/config"]) > summary').first().click();
    await cfg.locator('input[name=strict_marks]').uncheck();
    await cfg.locator('button[type=submit]').click();
    await admin.waitForLoadState('networkidle');
  }
  const newLink = async () => { await box().locator('button:has-text("시작 링크 만들기")').click(); return admin.locator('p.link code').first().innerText(); };
  const t0 = Date.now() - 60 * 60000;
  for (const m of scenario.messages) await hook(m, t0);
  // 예약 실행이 하듯 미리 읽어 둔다 (다른 기기에서 "지금 읽기")
  const preCtx = await browser.newContext();
  const pre = await preCtx.newPage();
  await pre.goto(await newLink());
  await pre.click('button:has-text("이 기기에서 시작하기")');
  await pre.goto(`${base}/orders`);
  for (let i = 0; i < 3; i++) { const b = pre.locator('button:has-text("지금 읽기")'); if (!(await b.count())) break; await b.first().click(); await pre.waitForLoadState('networkidle'); }
  // 사장의 PC (이미 로그인해 둔 기기)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const page = await ctx.newPage();
  const errors = [], bad = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
  await page.goto(await newLink());
  await page.click('button:has-text("이 기기에서 시작하기")');

  /* ----- 여기서부터 센다 ----- */
  const { c, click, fill } = counter(page);
  const settle = () => page.waitForLoadState('networkidle');
  // 1. 연다 (문자는 이미 들어와 읽혀 있다)
  await page.goto(`${base}/orders`);

  // 2. 읽지 못한 문자: 문자를 보면서 직접 넣고, 넣으면서 그 문자를 끝낸다
  const failKey = Object.keys(scenario.answers).find((k) => scenario.answers[k].fail);
  const failCard = () => page.locator('#t' + failKey);
  const man = scenario.manual[failKey];
  await click(failCard().locator('a:has-text("주문 직접 넣기")'), '읽지 못한 문자: 주문 직접 넣기');
  await fill('textarea[name=items]', man.items, '직접 넣는 줄: 품목');
  await fill('input[name=name]', man.name, '직접 넣는 줄: 이름');
  await fill('textarea[name=address]', man.address, '직접 넣는 줄: 주소');
  await click('button:has-text("저장하고 끝내기")', '직접 넣는 줄: 저장하고 끝내기'); await settle();
  if (await failCard().count()) throw new Error('저장하고 끝내기 뒤에도 읽지 못한 문자가 남아 있음');

  // 3. 사장이 꼭 봐야 할 문자 (항의). 답은 폰으로 한다. 여기서는 봤다고만 누른다.
  const att = page.locator('#first button:has-text("봤어요")');
  if (seen && await att.count()) { await click(att.first(), '꼭 봐야 할 문자: 봤어요'); await settle(); }

  // 4. 빈칸 채우기 (주소는 저번과 같다던 손님): 카드 안의 빈칸 칸에 바로 적는다
  const blankKey = Object.keys(scenario.manual).find((k) => k !== failKey);
  const fix = scenario.manual[blankKey];
  const fillin = page.locator('article.order', { hasText: scenario.answers[blankKey].orders[0].items }).first().locator('form.fillin');
  await fill(fillin.locator('input[name=name]'), fix.name, '빈칸: 이름');
  await fill(fillin.locator('textarea[name=address]'), fix.address, '빈칸: 주소');
  await click(fillin.locator('button:has-text("빈칸 저장")'), '빈칸이 있는 줄: 빈칸 저장'); await settle();

  // 5. 빨간 확인 표시: 막는 설정이면 하나씩 눌러 확인해야 파일이 열린다
  if (mode === 'strict') {
    for (let i = 0; i < 20; i++) {
      const b = page.locator('#fix form.mark.act button');
      if (!(await b.count())) break;
      await click(b.first(), `빨간 표시 확인: ${(await b.first().innerText()).trim()}`); await settle();
    }
  }
  await page.goto(`${base}/orders`); // 세지 않는다 (화면 맨 위로 돌아가 찍으려는 것)
  await page.screenshot({ path: OUT + 'before-close.png', fullPage: true });
  const closeBtn = page.locator('form[action="/orders/close"] button');
  if (!(await closeBtn.count())) throw new Error('파일 만들기가 막혀 있음: ' + (await page.locator('#close').innerText()).replace(/\s+/g, ' ').slice(0, 300));

  // 6. 파일 만들기 (내려받기는 저절로 시작된다)
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click(closeBtn, `파일 만들기: ${(await closeBtn.innerText()).trim()}`)]);
  const saved = OUT + download.suggestedFilename();
  await download.saveAs(saved);
  const sheet = await sheetOf(saved);
  for (const x of [adminCtx, preCtx, ctx]) await x.close();
  const label = `${mode === 'strict' ? '빨간 표시를 막는 설정' : '막지 않는 설정'}, 봤어요 ${seen ? '누름' : '안 누름'}`;
  return { name: `새 판 (${label})`, count: c, sheet, file: download.suggestedFilename(), errors, bad };
};
