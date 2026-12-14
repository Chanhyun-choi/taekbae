// 주소 등록에만 쓸 키 (12-14 관리자 결정).
// 권한을 골라 발급한 키로는 문자 받을 주소를 등록하지도, 등록 목록을 보지도 못하고(업체 문서, 12-14 19:08 진짜 403),
// 업체 화면에는 문자 웹훅을 등록하는 자리가 문서에 없다. 그래서 사장이 전체 권한 키를 '주소 등록에만 쓸 키' 칸에 한 번 넣으면
// 서버는 그 키로 등록만 하고 어디에도 저장하지 않는다. 서버에 두는 키는 권한을 고른 키뿐이다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { unseal } from '../../src/worker/crypto.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const shopRow = (shop) => server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const rand = () => Math.random().toString(36).slice(2, 12);
// 저장한 뒤 맨 위에 뜨는 알림 글만 (아래 칸의 안내 글과 섞이지 않게)
const noticeOf = (html) => { const t = textOf(html); const m = t.match(/저장했어요\..*?(?= 다른 기기에서도 보기)/); assert.ok(m, t.slice(0, 200)); return m[0]; };

// 가짜 업체: 전체 권한 키(full)는 웹훅 목록을 읽고 등록한다. 그 밖의 키(권한을 고른 키)는 웹훅에 403, 모르는 키는 401.
function provider(shop, full) {
  const hooks = [];
  const calls = [];
  server.outHandler = async (url, init) => {
    const auth = init.headers.Authorization || '';
    calls.push({ url: String(url), method: init.method || 'GET', auth });
    if (auth === `Bearer ${full}`) {
      if ((init.method || 'GET') === 'GET') return Response.json({ data: hooks });
      const body = JSON.parse(init.body);
      hooks.push({ id: `wh-${hooks.length + 1}`, url: body.url, events: body.events, active: true });
      return Response.json(hooks.at(-1), { status: 201 });
    }
    if (auth.startsWith('Bearer key-') || auth.startsWith('Bearer scoped-')) return new Response('{"code":"api_key_scope_denied"}', { status: 403 });
    return new Response('{"code":"unauthorized"}', { status: 401 });
  };
  return { hooks, calls };
}

// DB의 모든 표를 글자로 (등록용 키가 어디에도 남지 않았는지 보려고)
async function dumpAll() {
  const names = (await server.rawDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results
    .map((r) => r.name).filter((n) => !n.startsWith('_cf') && !n.startsWith('sqlite_'));
  let all = '';
  for (const n of names) all += JSON.stringify((await server.rawDb.prepare(`SELECT * FROM "${n}"`).all()).results);
  return all;
}

test('등록용 키로 주소를 등록하고, 그 키는 화면에도 DB에도 남지 않는다. 서버에는 권한을 고른 키만 남는다', opts, async () => {
  const shop = await server.makeShop();
  const full = `full-${rand()}${rand()}`;
  const scoped = `scoped-${rand()}${rand()}`;
  const { hooks, calls } = provider(shop, full);
  // 사장이 설정에서 권한을 고른 키(API 키 칸)와 전체 권한 키(등록용 칸)를 같이 넣고 저장한다
  const html = await (await shop.browser.post('/settings/provider', { account_id: shop.accountId, api_key: scoped, reg_key: full, register: '1' })).text();
  const page = textOf(html);
  assert.match(page, /문자 받을 주소: 등록했어요\./);
  assert.match(page, /등록에 쓴 키는 저장하지 않았어요\. 이제 통신 업체 화면의 개발자 메뉴, API 키에서 그 키\(권한이 '전체 권한'인 키\)를 폐기해 주세요/);
  assert.deepEqual(hooks.map((h) => h.url), [shop.hookUrl]);
  // 등록은 전체 권한 키로만 했다. 그 키로 웹훅 말고 다른 곳을 부르지 않았다.
  assert.ok(calls.length >= 2);
  assert.ok(calls.every((c) => c.auth === `Bearer ${full}` && c.url.endsWith(`/accounts/${shop.accountId}/webhooks`)), JSON.stringify(calls));
  // 서버에 남은 키는 권한을 고른 키다
  const row = await shopRow(shop);
  assert.equal(await unseal(server.env.SECRET_KEY, row.api_key_enc), scoped);
  // 전체 권한 키는 화면에도 DB 어디에도 없다
  assert.equal(html.includes(full), false, '등록용 키가 화면에 나왔다');
  assert.equal((await dumpAll()).includes(full), false, '등록용 키가 DB에 남았다');
  // 맞춰 보기도 권한을 고른 키로 부른다
  calls.length = 0;
  await shop.admin.post(`/admin/shops/${shop.id}/sync`);
  assert.ok(calls.length > 0 && calls.every((c) => c.auth === `Bearer ${scoped}`), JSON.stringify(calls));

  // 그 뒤 권한을 고른 키만 있는 채로 '등록하기'를 켜고 저장하면: 아직 웹훅 문자가 없으니 등록용 칸으로 이끈다
  provider(shop, full);
  let again = textOf(await (await shop.browser.post('/settings/provider', { number: '070-0000-0001', register: '1' })).text());
  assert.match(again, /권한을 골라 발급한 API 키로는 문자 받을 주소를 등록하거나 등록됐는지 볼 수 없어요/);
  assert.match(again, /'주소 등록에만 쓸 키' 칸에 넣고 다시 저장해 주세요/);
  // 웹훅으로 문자가 들어온 뒤에는 등록돼 있다고 알린다 (저장할 때마다 등록하라고 하지 않는다)
  await shop.hook();
  again = noticeOf(await (await shop.browser.post('/settings/provider', { number: '070-0000-0001', register: '1' })).text());
  assert.match(again, /웹훅으로 문자가 들어온 적이 있어서 주소는 등록돼 있어요/);
  assert.doesNotMatch(again, /주소 등록에만 쓸 키/);
});

test('API 키 칸과 등록용 칸에 같은 키를 넣으면 API 키 칸의 값은 저장하지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const full = `full-${rand()}${rand()}`;
  const before = (await shopRow(shop)).api_key_enc;
  provider(shop, full);
  const page = textOf(await (await shop.browser.post('/settings/provider', { api_key: full, reg_key: full, register: '1' })).text());
  assert.match(page, /등록했어요/);
  assert.match(page, /같은 키를 넣으셔서 API 키 칸의 값은 저장하지 않았어요/);
  assert.equal((await shopRow(shop)).api_key_enc, before, '넣어 둔 키가 바뀌었다');
  assert.equal((await dumpAll()).includes(full), false, '전체 권한 키가 DB에 남았다');
});

test('등록용 키가 틀리거나 권한을 고른 키면 그 칸의 키라고 알리고, 등록하기를 꺼도 등록을 해 본다', opts, async () => {
  const shop = await server.makeShop();
  const full = `full-${rand()}${rand()}`;
  // 권한을 고른 키를 등록용 칸에 넣었다 (등록하기는 끔)
  const { calls } = provider(shop, full);
  let page = noticeOf(await (await shop.browser.post('/settings/provider', { reg_key: `scoped-${rand()}` })).text());
  assert.ok(calls.length > 0, '등록용 키를 넣었는데 등록을 해 보지 않았다');
  assert.match(page, /'주소 등록에만 쓸 키'도 권한을 골라 발급한 키라서 등록할 수 없어요/);
  assert.match(page, /다시 할 때는 그 키를 한 번 더 넣어 주세요/);
  assert.doesNotMatch(page, /폐기해 주세요/);
  // 틀린 키
  provider(shop, full);
  page = textOf(await (await shop.browser.post('/settings/provider', { reg_key: `wrong-${rand()}` })).text());
  assert.match(page, /'주소 등록에만 쓸 키'가 맞지 않아요/);
  // 넣어 둔 API 키는 그대로다
  assert.equal(await unseal(server.env.SECRET_KEY, (await shopRow(shop)).api_key_enc), shop.apiKey);
  // 이미 등록된 주소면 또 등록하지 않고, 키를 폐기하라고 알린다
  const p = provider(shop, full);
  p.hooks.push({ id: 'wh-0', url: shop.hookUrl, events: ['message.received'], active: true });
  page = textOf(await (await shop.browser.post('/settings/provider', { reg_key: full })).text());
  assert.match(page, /문자 받을 주소: 이미 등록돼 있어요\./);
  assert.match(page, /폐기해 주세요/);
  assert.equal(p.hooks.length, 1);
  assert.ok(p.calls.every((c) => c.method === 'GET'));
});

test('넣어 둔 API 키로 웹훅 목록이 읽히면 전체 권한 키로 보고 바꿔 넣으라고 알린다', opts, async () => {
  const shop = await server.makeShop();
  provider(shop, shop.apiKey); // 넣어 둔 키가 전체 권한 키다
  const page = textOf(await (await shop.browser.post('/settings/provider', { register: '1' })).text());
  assert.match(page, /문자 받을 주소: 등록했어요\./);
  assert.match(page, /넣어 둔 API 키로 웹훅 목록이 읽혀서 전체 권한 키로 보여요/);
  // 권한을 고른 키면 이 말이 없다
  provider(shop, `full-${rand()}`);
  await server.rawDb.prepare('UPDATE shops SET last_hook_at = ? WHERE id = ?').bind(Date.now(), shop.id).run();
  const page2 = textOf(await (await shop.browser.post('/settings/provider', { register: '1' })).text());
  assert.doesNotMatch(page2, /전체 권한 키로 보여요/);
});

test('설정과 관리자 화면에 등록용 키 칸과 안내가 있다', opts, async () => {
  const shop = await server.makeShop();
  const settings = await (await shop.browser.get('/settings')).text();
  const admin = await (await shop.admin.get('/admin')).text();
  for (const html of [settings, admin]) {
    assert.match(html, /<input name="reg_key" type="password" autocomplete="off"/);
    assert.match(textOf(html), /'주소 등록에만 쓸 키' 칸에 넣고 저장해 주세요\. 그 키는 저장하지 않아요/);
    assert.doesNotMatch(textOf(html), /웹훅에 직접 등록해 주세요/);
  }
});
