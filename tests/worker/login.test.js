// 들어오기와 가게 사이의 벽 시험.
// 지킬 것: 로그인한 가게는 자기 문자만 본다, 시작 링크는 한 번만 쓰인다, 키는 화면으로 내려가지 않는다.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
let a, b;

before(async () => {
  if (!server) return;
  a = await server.makeShop('가게하나');
  b = await server.makeShop('가게둘');
  await a.hook({ MessageId: 'a-1', Body: '하나네 손님 문자 가나다', From: '+821000000021' });
  await b.hook({ MessageId: 'b-1', Body: '둘이네 손님 문자 라마바', From: '+821000000022' });
});
after(() => server && server.stop());

/* ---------- 로그인이 없을 때 ---------- */

test('로그인 없이 열면 문자가 보이지 않는다', opts, async () => {
  const res = await server.fetch('/');
  const page = await res.text();
  assert.equal(res.status, 401);
  assert.equal(page.includes('손님 문자'), false);
  assert.match(page, /시작 링크/);
  // 설정과 사진 주소는 첫 화면으로 돌려보낸다
  for (const path of ['/settings', '/m/a-1/0', '/?day=2026-12-14']) {
    const r = await server.fetch(path);
    assert.ok([303, 401].includes(r.status), `${path}: ${r.status}`);
    assert.equal((await r.text()).includes('손님 문자'), false);
  }
  // 로그인 없이 무언가를 바꾸는 요청도 안 된다
  const r = await server.browser().post('/settings/device');
  assert.equal(r.status, 401);
});

test('엉뚱한 쿠키로는 들어갈 수 없다', opts, async () => {
  const res = await server.fetch('/', { headers: { Cookie: 'tb_s=not-a-real-token; tb_a=not-a-real-token' } });
  assert.equal(res.status, 401);
  const admin = await server.fetch('/admin', { headers: { Cookie: 'tb_a=not-a-real-token' } });
  assert.equal((await admin.text()).includes('가게하나'), false);
});

/* ---------- 시작 링크 ---------- */

test('시작 링크는 열기만 해서는 쓰이지 않고, 단추를 눌러야 쓰인다', opts, async () => {
  const link = await a.newLink();
  const phone = server.browser();
  // 카카오톡 같은 앱이 미리보기를 만들려고 링크를 먼저 열어도 죽지 않아야 한다
  for (let i = 0; i < 3; i++) {
    const res = await phone.get(link);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /이 기기에서 시작하기/);
  }
  assert.equal((await phone.get('/')).status, 401, '열기만 했는데 로그인이 됐다');
  const res = await phone.post(link);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/');
  // 쿠키는 화면의 코드가 읽을 수 없고(HttpOnly), https로만 가고(Secure), 다른 사이트의 요청에 실리지 않는다(SameSite)
  assert.match(phone.lastSetCookie, /^tb_s=[\w-]{40,}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
  const inbox = await phone.get('/');
  assert.equal(inbox.status, 200);
  assert.match(await inbox.text(), /하나네 손님 문자 가나다/);
});

test('한 번 쓴 시작 링크는 다시 쓸 수 없다', opts, async () => {
  const link = await a.newLink();
  assert.equal((await server.browser().post(link)).status, 303);
  const thief = server.browser();
  const res = await thief.post(link);
  assert.equal(res.status, 410);
  assert.equal(thief.jar.size, 0);
  assert.equal((await thief.get('/')).status, 401);
  assert.match(await (await thief.get(link)).text(), /쓸 수 없는 링크/);
});

test('기한이 지난 시작 링크와 지어낸 링크는 쓸 수 없다', opts, async () => {
  const link = await a.newLink();
  await server.rawDb.prepare('UPDATE login_codes SET expires_at = ? WHERE used_at IS NULL AND shop_id = ?').bind(Date.now() - 1000, a.id).run();
  assert.equal((await server.browser().post(link)).status, 410);
  assert.equal((await server.browser().post('/in/made-up-code-000000000000')).status, 410);
});

test('다른 사이트에서 보낸 요청은 받지 않는다 (Origin 확인)', opts, async () => {
  const link = await a.newLink();
  const phone = server.browser();
  assert.equal((await phone.post(link, {}, 'https://evil.test')).status, 403);
  assert.equal((await phone.post(link, {}, null)).status, 403);
  assert.equal((await phone.post(link)).status, 303, '막힌 요청이 링크를 써 버렸다');
  // 로그인한 뒤에도 같다
  assert.equal((await a.browser.post('/settings/device', {}, 'https://evil.test')).status, 403);
  assert.equal((await a.browser.post('/settings/logout', {}, null)).status, 403);
  assert.equal((await a.browser.get('/')).status, 200, '막힌 요청이 로그인을 지웠다');
  assert.equal((await server.browser().post('/admin/login', { token: server.adminToken }, 'https://evil.test')).status, 403);
});

test('요즘 브라우저가 붙이는 출처 표시(Sec-Fetch-Site)가 있으면 그것으로 가린다', opts, async () => {
  // 우리 화면에서 보낸 요청. 브라우저가 Origin을 null로 적어 보내는 경우에도 통해야 한다.
  assert.equal((await a.browser.post('/settings/device', {}, 'null', 'same-origin')).status, 200);
  assert.equal((await a.browser.post('/settings/device', {}, null, 'same-origin')).status, 200);
  // 다른 사이트에서 보낸 요청은 Origin을 무엇으로 적었든 받지 않는다
  for (const site of ['cross-site', 'same-site', 'none']) {
    assert.equal((await a.browser.post('/settings/device', {}, ORIGIN, site)).status, 403, site);
    assert.equal((await a.browser.post('/settings/logout', {}, ORIGIN, site)).status, 403, site);
  }
  assert.equal((await a.browser.get('/')).status, 200);
  // 표시가 없는 옛 브라우저에서 Origin이 null이면 받지 않는다
  assert.equal((await a.browser.post('/settings/device', {}, 'null')).status, 403);
});

test('링크를 칸에 붙여 넣어서도 들어올 수 있다 (홈 화면 아이콘으로 연 화면용)', opts, async () => {
  const phone = server.browser();
  const res = await phone.post('/in', { link: `${ORIGIN}${await a.newLink()}` });
  assert.equal(res.status, 303);
  assert.equal((await phone.get('/')).status, 200);
  // 틀린 값은 받지 않는다
  const bad = await server.browser().post('/in', { link: '아무 글자' });
  assert.equal(bad.status, 410);
  assert.match(await bad.text(), /쓸 수 없는 링크/);
});

test('사장이 만든 다른 기기용 링크로 같은 가게의 문자함이 열린다', opts, async () => {
  const page = await (await a.browser.post('/settings/device')).text();
  const link = page.match(/https:\/\/taekbae\.test(\/in\/[\w-]+)/)[1];
  const pc = server.browser();
  await pc.post(link);
  assert.match(await (await pc.get('/')).text(), /하나네 손님 문자 가나다/);
  // 기한은 10분이다
  const row = await server.rawDb.prepare('SELECT expires_at - created_at AS ttl FROM login_codes WHERE shop_id = ? ORDER BY created_at DESC LIMIT 1').bind(a.id).first();
  assert.equal(row.ttl, 10 * 60 * 1000);
});

test('나가기를 누르면 그 기기의 로그인이 서버에서도 지워진다', opts, async () => {
  const phone = server.browser();
  await phone.post(await a.newLink());
  const token = phone.jar.get('tb_s');
  assert.equal((await phone.post('/settings/logout')).status, 303);
  assert.equal(phone.jar.size, 0);
  // 지운 쿠키를 누가 베껴 두었어도 쓸 수 없다
  const res = await server.fetch('/', { headers: { Cookie: `tb_s=${token}` } });
  assert.equal(res.status, 401);
});

test('기한이 지난 로그인은 통하지 않는다', opts, async () => {
  const phone = server.browser();
  await phone.post(await a.newLink());
  assert.equal((await phone.get('/')).status, 200);
  await server.rawDb.prepare("UPDATE sessions SET expires_at = ? WHERE kind = 'shop' AND shop_id = ? AND created_at = (SELECT MAX(created_at) FROM sessions WHERE shop_id = ?)").bind(Date.now() - 1000, a.id, a.id).run();
  assert.equal((await phone.get('/')).status, 401);
});

test('DB에는 로그인 표와 링크 값이 그대로 있지 않고 지문만 있다', opts, async () => {
  const link = await a.newLink();
  const phone = server.browser();
  await phone.post(link);
  const token = phone.jar.get('tb_s');
  const code = link.split('/').pop();
  const dump = JSON.stringify([
    (await server.rawDb.prepare('SELECT * FROM sessions').all()).results,
    (await server.rawDb.prepare('SELECT * FROM login_codes').all()).results,
  ]);
  assert.equal(dump.includes(token), false);
  assert.equal(dump.includes(code), false);
});

/* ---------- 가게 사이의 벽 ---------- */

test('가게는 자기 문자만 본다', opts, async () => {
  const pageA = await (await a.browser.get('/')).text();
  const pageB = await (await b.browser.get('/')).text();
  assert.match(pageA, /하나네 손님 문자 가나다/);
  assert.equal(pageA.includes('둘이네 손님 문자'), false);
  assert.equal(pageA.includes('010-0000-0022'), false);
  assert.match(pageB, /둘이네 손님 문자 라마바/);
  assert.equal(pageB.includes('하나네 손님 문자'), false);
});

test('가게 로그인으로는 관리자 화면에, 관리자 로그인으로는 문자함에 들어갈 수 없다', opts, async () => {
  const res = await a.browser.get('/admin');
  const page = await res.text();
  assert.equal(page.includes('가게둘'), false);
  assert.match(page, /관리자 암호/);
  assert.equal((await a.browser.post('/admin/shops', { name: '몰래만든가게' })).status, 401);
  assert.equal((await a.browser.post(`/admin/shops/${b.id}/link`)).status, 401);
  assert.equal(await server.rawDb.prepare("SELECT COUNT(*) AS n FROM shops WHERE name = '몰래만든가게'").first('n'), 0);
  // 가게 쿠키의 값을 관리자 쿠키 이름으로 바꿔 보내도 안 된다
  const forged = await server.fetch('/admin', { headers: { Cookie: `tb_a=${a.browser.jar.get('tb_s')}` } });
  assert.equal((await forged.text()).includes('가게둘'), false);
  // 관리자는 손님 문자를 보는 화면이 없다
  const admin = await server.admin();
  assert.equal((await admin.get('/')).status, 401);
  const adminPage = await (await admin.get('/admin')).text();
  assert.equal(adminPage.includes('손님 문자'), false);
});

test('가게의 설정을 바꿔도 다른 가게는 그대로다', opts, async () => {
  await a.browser.post('/settings/provider', { number: '070-0000-0009', account_id: 'acct-changed' });
  const rowB = await server.rawDb.prepare('SELECT number, account_id FROM shops WHERE id = ?').bind(b.id).first();
  assert.equal(rowB.account_id, b.accountId);
  // 되돌려 둔다
  await a.browser.post('/settings/provider', { number: '070-0000-0001', account_id: a.accountId });
});

/* ---------- 관리자 ---------- */

test('관리자 암호가 틀리면 들어갈 수 없다', opts, async () => {
  const x = server.browser();
  assert.equal((await x.post('/admin/login', { token: 'wrong' })).status, 401);
  assert.equal((await x.post('/admin/login', { token: '' })).status, 401);
  assert.equal((await x.post('/admin/login', {})).status, 401);
  assert.equal(x.jar.size, 0);
  assert.equal((await x.post('/admin/shops', { name: '몰래' })).status, 401);
});

test('관리자 암호가 서버에 없거나 짧으면 어떤 값으로도 들어갈 수 없다', opts, async () => {
  const keep = server.env.ADMIN_TOKEN;
  try {
    for (const weak of [undefined, '', 'short']) {
      server.env.ADMIN_TOKEN = weak;
      for (const given of ['', 'short', 'undefined']) {
        assert.equal((await server.browser().post('/admin/login', { token: given })).status, 401);
      }
    }
  } finally { server.env.ADMIN_TOKEN = keep; }
});

/* ---------- 키가 화면으로 내려가지 않는다 ---------- */

test('API 키와 서명 비밀 값은 어느 화면에도 나오지 않고, DB에도 잠긴 채로만 있다', opts, async () => {
  const pages = [];
  for (const path of ['/', '/settings']) pages.push(await (await a.browser.get(path)).text());
  pages.push(await (await a.browser.post('/settings/provider', { number: '070-0000-0001', account_id: a.accountId })).text());
  pages.push(await (await a.admin.get('/admin')).text());
  pages.push(await (await a.admin.post(`/admin/shops/${a.id}/sync`)).text());
  const all = pages.join('\n');
  for (const secret of [a.apiKey, a.signing, b.apiKey, b.signing, server.env.SECRET_KEY, server.adminToken]) {
    assert.equal(all.includes(secret), false, '비밀 값이 화면에 나왔다');
  }
  assert.match(all, /넣어 둠/);
  const row = await server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(a.id).first();
  const dump = JSON.stringify(row);
  assert.equal(dump.includes(a.apiKey), false);
  assert.equal(dump.includes(a.signing), false);
  assert.match(row.api_key_enc, /^v1\./);
});

test('모든 화면에 지킴 머리글이 붙는다', opts, async () => {
  for (const res of [await a.browser.get('/'), await a.browser.get('/settings'), await server.fetch('/'), await server.fetch('/admin'), await server.fetch('/no-such-page')]) {
    assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'/);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    // 'no-referrer'면 안 된다: 브라우저가 폼을 보낼 때 Origin을 null로 적어 옛 브라우저에서 단추가 전부 막힌다 (진짜 브라우저로 띄워 보고 찾았다)
    assert.equal(res.headers.get('Referrer-Policy'), 'same-origin');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    // 화면 안에 끼워 넣은 코드(인라인 스크립트)가 없다
    const page = await res.text();
    assert.equal(/<script(?![^>]*\ssrc=)/.test(page), false);
    assert.equal(/\son\w+=/.test(page), false);
  }
});

test('서버 안에서 오류가 나도 내용을 화면에 드러내지 않는다', opts, async () => {
  const keep = server.env.SECRET_KEY;
  server.env.SECRET_KEY = 'broken';
  try {
    const { res } = await a.hook();
    assert.equal(res.status, 500);
    const page = await res.text();
    assert.equal(/SECRET_KEY|Error|at /.test(page), false);
    assert.match(page, /잠깐 문제가 생겼어요/);
  } finally { server.env.SECRET_KEY = keep; }
});
