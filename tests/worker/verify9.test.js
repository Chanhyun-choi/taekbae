// 아홉 번째 검증 뒤 (12-14): 웹훅 받기와 문자 받을 주소 등록.
// 배포한 뒤 진짜 업체와 이어 보니 맞춰 보기는 됐는데 웹훅으로는 문자가 한 건도 들어오지 않았다. 그런데 서버는
// 웹훅을 받지 못한 까닭을 어디에도 남기지 않았고, 설정에는 '지금 이어져 있어요'가 떴다. 그 길들을 지킨다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';
import { registerHook } from '../../src/worker/provider.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const shopRow = (shop) => server.env.DB.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
// 관리자 화면에서 이 가게의 칸만 (다른 시험의 가게 글과 섞이지 않게)
const adminText = async (shop) => textOf((await (await shop.admin.get('/admin')).text()).split('<section class="box">').find((part) => part.includes(`/admin/shops/${shop.id}/`)) || '');
const settingsText = async (shop) => textOf(await (await shop.browser.get('/settings')).text());
// 넘긴 웹훅 기록은 1분에 한 번까지만 적으므로, 시험마다 지운다
const clearMiss = (shop) => server.env.DB.prepare('UPDATE shops SET hook_miss_at = NULL, hook_miss_note = \'\' WHERE id = ?').bind(shop.id).run();

test('서명이 맞지 않는 웹훅은 받지 않고, 그 까닭과 요청의 칸 이름을 관리자와 설정 화면에 알린다 (값은 적지 않는다)', opts, async () => {
  const shop = await server.makeShop();
  // 키와 서명 비밀 값을 넣었지만 문자가 들어온 적은 없다: '이어져 있어요'라고 하지 않는다
  let page = await settingsText(shop);
  assert.doesNotMatch(page, /지금 이어져 있어요/);
  assert.match(page, /연결 정보는 넣었지만, 통신 업체에서 문자가 넘어온 적이 아직 없어요/);
  // 다른 비밀 값으로 서명한 웹훅
  const { res } = await shop.hook({ Body: '갈치 2박스 가나시 다라로 12' }, { secret: 'wrong-secret' });
  assert.equal(res.status, 401);
  assert.equal((await shop.stored()).length, 0);
  page = await adminText(shop);
  assert.match(page, /통신 업체에서 온 웹훅을 받지 못했어요/);
  assert.match(page, /서명이 맞지 않아 받지 않음/);
  assert.match(page, /application\/x-www-form-urlencoded, 칸 MessageId, AccountId, From, To, Direction, Type, Subject, Body, Status, NumMedia, Timestamp\)/);
  // 손님 번호와 문자 내용은 적히지 않는다
  assert.doesNotMatch(page, /갈치|다라로|01000000001|\+821000000001/);
  assert.match(await settingsText(shop), /서명이 맞지 않아 받지 않음/);
  // 서명 없이 온 요청
  await clearMiss(shop);
  await shop.hook({}, { signature: null });
  assert.match(await adminText(shop), /서명\(X-Signature\) 없이 와서 받지 않음/);
  // 제대로 된 문자가 들어오면 넘긴 기록은 보이지 않고 '이어져 있어요'가 된다
  await shop.hook();
  assert.equal((await shop.stored()).length, 1);
  page = await adminText(shop);
  assert.doesNotMatch(page, /웹훅을 받지 못했어요/);
  assert.match(await settingsText(shop), /지금 이어져 있어요\. 마지막으로 문자가 들어온 때/);
});

test('JSON으로 온 웹훅은 칸 이름 대신 폼 모양이 아니라고만 적는다 (글 내용이 기록에 새지 않게)', opts, async () => {
  const shop = await server.makeShop();
  const body = JSON.stringify({ MessageId: 'm1', From: '+821000000002', Body: '고등어 3손 보내주세요' });
  const res = await server.fetch(`/hook/${shop.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': 'AAAA' }, body });
  await server.settle();
  assert.equal(res.status, 401);
  const page = await adminText(shop);
  assert.match(page, /서명이 맞지 않아 받지 않음.*\(application\/json, 폼 모양이 아님\)/);
  assert.doesNotMatch(page, /고등어|01000000002|MessageId/);
});

test('넘긴 웹훅 기록은 1분에 한 번까지만 적는다 (서명 없이 마구 불러도 DB에 계속 쓰지 않는다)', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({}, { signature: null });
  const first = await shopRow(shop);
  await shop.hook({}, { secret: 'wrong-secret' });
  const second = await shopRow(shop);
  assert.equal(second.hook_miss_at, first.hook_miss_at);
  assert.match(second.hook_miss_note, /서명\(X-Signature\) 없이/);
});

test('받은 쪽 칸이 문서와 다른 말이거나 비어 있어도 받은 문자로 쌓는다 (맞춰 보기와 같은 판정)', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ Direction: 'incoming' });
  await shop.hook({ Direction: '' });
  await shop.hook({ Direction: 'MO', Status: '' });
  await shop.hook({ Direction: 'inbound', Status: 'RECEIVED' });
  assert.equal((await shop.stored()).length, 4);
  // 보낸 문자, 받은 쪽인데 실패 상태, 받은 쪽 칸이 비었는데 보낸 상태, 문자 id 없음은 쌓지 않고 까닭을 적는다
  await clearMiss(shop);
  await shop.hook({ Direction: 'outbound', Status: 'delivered' });
  assert.match(await adminText(shop), /받은 문자가 아니라서 넘김 \(Direction outbound, Status delivered\)/);
  await shop.hook({ Status: 'failed' });
  await shop.hook({ Direction: '', Status: 'sent' });
  await clearMiss(shop);
  await shop.hook({ MessageId: '' });
  assert.match(await adminText(shop), /문자 id 없음/);
  assert.equal((await shop.stored()).length, 4);
});

test('웹훅의 시각이 숫자(초나 밀리초)로 와도 읽는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  await shop.hook({ Timestamp: String(Math.floor(now / 1000)) });
  await shop.hook({ Timestamp: String(now) });
  const rows = await shop.stored();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => Math.abs(r.at - now) < 2000));
  // 알아볼 수 없는 시각은 받지 않고 까닭을 적는다
  await clearMiss(shop);
  const { res } = await shop.hook({ Timestamp: '어제' });
  assert.equal(res.status, 400);
  assert.match(await adminText(shop), /시각\(Timestamp\)을 알아보지 못해 받지 않음/);
});

test('주소 등록 확인: 꺼진 웹훅, 끝의 /, 다른 목록 모양, 다른 이벤트 모양', opts, async () => {
  const shop = await server.makeShop();
  const row = await shopRow(shop);
  const posts = [];
  const serve = (list) => {
    posts.length = 0;
    server.outHandler = async (url, init) => {
      if ((init.method || 'GET') !== 'GET') { posts.push(init.body); return new Response('{"code":"api_key_scope_denied"}', { status: 403 }); }
      return Response.json(list);
    };
  };
  const check = async (list) => { serve(list); return registerHook(server.env, row, shop.hookUrl); };
  const hook = (over = {}) => ({ id: 'wh-1', url: shop.hookUrl, events: ['message.received'], active: true, ...over });
  // 꺼진 웹훅은 '이미 등록돼 있어요'가 아니다
  for (const off of [{ active: false }, { enabled: false }, { status: 'inactive' }]) {
    const res = await check({ data: [hook(off)] });
    assert.equal(res.ok, false, JSON.stringify(off));
    assert.match(res.note, /꺼져 있어요/);
    assert.equal(posts.length, 0, '꺼진 웹훅이 있는데 또 등록하려 했다');
  }
  // 켜진 것이 하나라도 있으면 등록된 것
  assert.equal((await check({ data: [hook({ active: false }), hook({ id: 'wh-2' })] })).note, '이미 등록돼 있어요.');
  // 끝에 /가 붙거나 호스트 글자가 대문자여도 같은 주소다. 가게 id의 대소문자가 다르면 다른 주소다.
  assert.equal((await check({ data: [hook({ url: `${shop.hookUrl}/` })] })).note, '이미 등록돼 있어요.');
  assert.equal((await check({ data: [hook({ url: ` ${shop.hookUrl.replace('taekbae.test', 'TAEKBAE.test')} ` })] })).note, '이미 등록돼 있어요.');
  const flip = shop.id.replace(/[A-Za-z]/, (c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()));
  const other = `${ORIGIN}/hook/${flip}`;
  assert.notEqual(other, shop.hookUrl);
  assert.match((await check({ data: [hook({ url: other })] })).note, /직접 등록해 주세요/);
  // 목록이 data 배열이 아닌 모양
  for (const list of [[hook()], { items: [hook()] }, { webhooks: [hook()] }, { data: { webhooks: [hook()] } }, { data: { items: [hook()] } }]) {
    assert.equal((await check(list)).note, '이미 등록돼 있어요.', JSON.stringify(list));
  }
  // 이벤트가 객체 배열이거나 다른 칸 이름이거나 쉼표로 이은 글자
  for (const ev of [{ events: [{ name: 'message.received' }] }, { events: [{ type: 'Message.Received' }] }, { events: undefined, event_types: ['message.received'] }, { events: 'message.received, call.completed' }]) {
    assert.equal((await check({ data: [hook(ev)] })).note, '이미 등록돼 있어요.', JSON.stringify(ev));
  }
  // 목록을 알아보지 못하면 새로 등록하지 않고 직접 보라고 한다
  const unknown = await check({ data: { hooks: 'x' } });
  assert.equal(unknown.ok, false);
  assert.match(unknown.note, /웹훅 목록을 알아보지 못했어요/);
  assert.equal(posts.length, 0);
});

test('주소 등록 확인: 웹훅 조회 권한이 없는 키와 틀린 계정 ID는 그렇다고 알린다', opts, async () => {
  const shop = await server.makeShop();
  const row = await shopRow(shop);
  let posted = 0;
  const serve = (getStatus, postStatus = 403) => {
    posted = 0;
    server.outHandler = async (url, init) => {
      if ((init.method || 'GET') !== 'GET') { posted += 1; return new Response('{}', { status: postStatus }); }
      return getStatus === 200 ? Response.json({ data: [] }) : new Response('{}', { status: getStatus });
    };
  };
  // 목록을 볼 수 없는 키: 등록됐는지 알려 줄 수 없다고 하고, 다시 저장하면 알려 준다고 약속하지 않는다
  serve(403);
  let res = await registerHook(server.env, row, shop.hookUrl);
  assert.equal(res.ok, false);
  assert.match(res.note, /웹훅 목록을 볼 수 없어서 등록됐는지 알려 드릴 수 없어요/);
  assert.match(res.note, /마지막으로 문자가 들어온 때/);
  assert.doesNotMatch(res.note, /다시 저장하면/);
  assert.equal(posted, 0);
  // 계정 ID가 틀림 (목록 404, 또는 목록은 됐는데 등록이 404)
  serve(404);
  assert.match((await registerHook(server.env, row, shop.hookUrl)).note, /계정 ID를 찾지 못했어요/);
  serve(200, 404);
  assert.match((await registerHook(server.env, row, shop.hookUrl)).note, /계정 ID를 찾지 못했어요/);
  // 업체가 잠시 답하지 않으면 등록하지 않고 다시 하라고 한다
  serve(503);
  res = await registerHook(server.env, row, shop.hookUrl);
  assert.match(res.note, /응답 503/);
  assert.equal(posted, 0);
});

test('관리자 화면에 맞춰 보기로 채운 문자 수가 보이고, 설정의 문자 받을 주소에 복사 단추가 있다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook();
  await server.env.DB.prepare("INSERT INTO messages (shop_id, id, from_no, to_no, type, subject, body, num_media, at, received_at, source) VALUES (?, 'sync-1', '01000000003', '07000000001', 'sms', '', '전복 1', 0, ?, ?, 'sync')")
    .bind(shop.id, Date.now(), Date.now()).run();
  assert.match(await adminText(shop), /받은 문자 2건 \(그 가운데 맞춰 보기로 채운 문자 1건\) · 마지막으로 문자가 들어온 때/);
  const html = await (await shop.browser.get('/settings')).text();
  assert.ok(html.includes(`data-copy="${shop.hookUrl}"`), '문자 받을 주소 복사 단추가 없다');
  assert.ok(ORIGIN);
});

/* ---------- 아홉 번째 검증의 주문 흐름 쪽 (화면과 요청). 규칙 쪽은 tests/verify9.test.js ---------- */

const DAY = 24 * 3600 * 1000;
const strip = (html) => textOf(html).trim();
const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '' } }] });
// 가짜 AI: 손님 이름표별로 답한다 (함수를 주면 그 함수가 답을 고른다)
function aiBy(map) { server.ai = async (payload, thread) => (typeof map === 'function' ? map(thread) : map[thread.key]) || answer([]); }
const cardById = (page, id) => { const p = page.split(`id="r${id}"`)[1]; return p ? p.split('</article>')[0] : ''; };
const fieldsIn = (form) => Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const rowsOf = async (shop) => (await server.rawDb.prepare('SELECT id, status, exported, data FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ id: r.id, status: r.status, ...JSON.parse(r.data) }));
const FROM = '+821000000911';
const KEY = '01000000911';
const SEOUL = '서울시 가나구 다라로 12 301호';
const BUSAN = '부산시 마바구 사아로 7';
// 고치기 화면을 열어 폼을 그대로 읽는다 (화면이 싣는 st, fp도 같이)
async function editForm(shop, id) {
  const edit = await (await shop.browser.get(`/orders/${id}/edit`)).text();
  const part = edit.split(`action="/orders/${id}/edit"`)[1].split('</form>')[0];
  const form = fieldsIn(part);
  for (const m of part.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) form[m[1]] = m[2];
  return form;
}

test('카드 K1: 사장이 주소를 바로잡은 뒤 취소로 뺀 주문이 처음과 같은 주소로 다시 읽히면, 카드가 "받는 주소는 달라요"라고 하지 않는다', opts, async () => {
  const shop = await server.makeShop();
  // 손님 문자에 주소가 둘 있다. AI가 보내는 사람의 주소(부산)를 받는 곳으로 읽었다
  await shop.hook({ MessageId: 'k1a', From: FROM, Body: '갈치 2 / 저는 부산시 마바구 사아로 7 살고요 받는 곳은 서울시 가나구 다라로 12 301호예요' });
  aiBy({ [KEY]: answer([order({ address: BUSAN })]) });
  await shop.browser.post('/orders/read');
  await shop.browser.post('/orders/1/edit', { ...(await editForm(shop, 1)), address: SEOUL }); // 받는 곳을 서울로 바로잡았다
  await shop.browser.post('/orders/1/drop', { st: 'today' }); // 손님이 전화로 취소했다
  await shop.hook({ MessageId: 'k1b', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ address: BUSAN })]) }); // 같은 (취소된) 주문을 같은 실수로 다시 부산으로 읽었다
  await shop.browser.post('/orders/read');
  const x = (await rowsOf(shop)).find((r) => r.status !== 'drop');
  const card = strip(cardById(await (await shop.browser.get('/orders')).text(), x.id));
  assert.ok(card.includes('뺀 주문과 비슷함'), card);
  assert.equal(card.includes('받는 주소는 달라요'), false, card);
  assert.match(card, /주소를 고친 주문이 있어요. 고치기 전에 처음 읽힌 주소로는 같은 곳이에요. 손님 문자를 보고 같은 주문인지 봐 주세요/);
});

test('흡수 풀기 H1(서버): 같은 주문 두 줄 가운데 한 줄의 품목을 바로잡은 뒤 새 문자로 다시 읽혀 한 줄만 나오면, 두 줄이 막혀 파일 만들기 폼이 없다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'h1a', From: FROM, Body: '갈치 2 부산 동생네로 부산시 마바구 사아로 7' });
  aiBy({ [KEY]: answer([order({ items: '생선 2', address: BUSAN }), order({ items: '생선 2', address: BUSAN })]) });
  await shop.browser.post('/orders/read');
  await shop.browser.post('/orders/1/edit', { ...(await editForm(shop, 1)), items: '갈치 2' });
  await shop.hook({ MessageId: 'h1b', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ items: '생선 2', address: BUSAN })]) });
  await shop.browser.post('/orders/read');
  const rows = (await rowsOf(shop)).filter((r) => r.status !== 'drop');
  assert.equal(rows.length, 2, JSON.stringify(rows.map((r) => [r.id, r.items, r.marks])));
  const fresh = rows.find((r) => r.id !== 1);
  assert.ok(fresh.marks.includes('maybe_same'), JSON.stringify(fresh));
  const page = await (await shop.browser.get('/orders')).text();
  assert.equal(page.includes('action="/orders/close"'), false, '두 줄이 막히지 않고 파일 만들기 폼이 나왔다');
});

test('K2: 붙여 넣은 글의 줄에 붙은 "이미 내보낸 주문일 수 있음"(사흘 전 주문)을 확인해 지운 뒤 품목을 고쳐도 같은 표시가 다시 붙지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const real = Date.now;
  try {
    Date.now = () => real() - 3 * DAY; // 사흘 전
    await shop.hook({ MessageId: 'k2a', From: FROM, Body: '갈치 2 서울시 가나구 다라로 12 301호', Timestamp: new Date(Date.now()).toISOString() });
    aiBy({ [KEY]: answer([order({ recipient_phone: '010-0000-0911' })]) });
    await shop.browser.post('/orders/read');
    const page = await (await shop.browser.get('/orders')).text();
    await shop.browser.post('/orders/close', fieldsIn(page.split('action="/orders/close"')[1]));
    assert.ok((await rowsOf(shop)).some((r) => r.exported), '사흘 전 주문이 나갔다');
  } finally { Date.now = real; }
  // 오늘: 카카오톡 대화를 붙여 넣었는데 같은 손님의 갈치 주문 얘기가 있다. 사장은 새 주문이라고 안다
  aiBy((thread) => (thread.key.startsWith('p') ? answer([order({ recipient_phone: '010-0000-0911', items: '갈치 2마리' })]) : null));
  await shop.browser.post('/orders/paste', { text: '김영희 010-0000-0911 갈치 2마리 서울시 가나구 다라로 12 301호 또 보내주세요' });
  let x = (await rowsOf(shop)).find((r) => !r.exported && r.status !== 'drop');
  assert.ok(x && x.marks.includes('maybe_sent'), JSON.stringify(x));
  await shop.browser.post(`/orders/${x.id}/ok`, { mark: 'maybe_sent', st: x.status });
  x = (await rowsOf(shop)).find((r) => r.id === x.id);
  assert.equal(x.marks.includes('maybe_sent'), false, '확인해서 지웠다');
  await shop.browser.post(`/orders/${x.id}/edit`, { ...(await editForm(shop, x.id)), items: '갈치 2' }); // 품목만 문자대로 고쳤다
  x = (await rowsOf(shop)).find((r) => r.id === x.id);
  assert.equal(x.marks.includes('maybe_sent'), false, `확인해서 지운 표시가 다시 붙었다 (sentOk=${JSON.stringify(x.sentOk)})`);
});

test('카드 K3: 품목이 비슷한 뺀 줄과 받는 곳이 같은 뺀 줄이 서로 다르면, 카드가 둘을 한데 묶어 "받는 주소도 같은 곳으로 보여요"라고 하지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const S302 = '서울시 가나구 다라로 12 302호';
  const DJ = '대전시 자차구 카타로 5';
  await shop.hook({ MessageId: 'k3a', From: FROM, Body: '병어 2 엄마네로 / 고등어 3 서울시 가나구 다라로 12 302호', Timestamp: new Date(Date.now() - 3600000).toISOString() });
  aiBy({ [KEY]: answer([order({ items: '병어 2', address: '' })]) }); // AI가 병어만 읽었고 주소는 못 읽었다
  await shop.browser.post('/orders/read');
  // 사장이 문자를 보면서 고등어를 손으로 넣었다
  const page0 = await (await shop.browser.get(`/orders/new?from=${KEY}`)).text();
  await shop.browser.post('/orders/new', { ...fieldsIn(page0.split('action="/orders/new"')[1]), key: KEY, items: '고등어 3', name: '김영희', phone: '010-0000-0911', address: S302 });
  await shop.browser.post('/orders/1/edit', { only: 'blank', address: DJ, st: 'today' }); // 엄마네 주소(대전)를 손님에게 듣고 채웠다
  await shop.browser.post('/orders/1/drop', { st: 'today' }); // 손님이 전화로 둘 다 취소했다
  await shop.browser.post('/orders/2/drop', { st: 'today' });
  await shop.hook({ MessageId: 'k3b', From: FROM, Body: '아까 건 취소하고 병어 2 서울시 가나구 다라로 12 302호로 보내 주세요' });
  aiBy({ [KEY]: answer([order({ items: '병어 2', address: S302 })]) });
  await shop.browser.post('/orders/read');
  const x = (await rowsOf(shop)).find((r) => r.status !== 'drop' && r.items === '병어 2' && r.address === S302);
  assert.ok(x);
  const card = strip(cardById(await (await shop.browser.get('/orders')).text(), x.id));
  assert.ok(card.includes('뺀 주문과 비슷함'), card);
  assert.doesNotMatch(card, /같은 곳으로 보여요|받는 주소도 비슷해요/);
  assert.match(card, /받는 주소는 달라요/); // 품목이 비슷한 뺀 줄(대전 병어)을 두고 적는다
});

test('카드: 뺀 주문과 받는 주소의 한쪽이 앞이나 뒤가 잘린 것이면 "같은 곳으로 보여요"라고 하지 않고 같은 집인지 보게 한다 (글자가 같을 때만 같은 곳)', opts, async () => {
  // '다라로 12'와 '다라로 12 302호'는 같은 읽기의 두 줄을 견줄 때는 같은 곳으로 본다(잘려 읽히기 쉬워서). 그러나 카드가 같은 곳이라고 말하면
  // 사장이 다른 집(302호)으로 가는 새 주문을 취소한 주문으로 알고 뺀다. 무작위 누르기에서 카드 글을 믿고 주문을 빼는 일의 대부분이 이 경우였다.
  const cardFor = async (first, again) => {
    const shop = await server.makeShop();
    await shop.hook({ MessageId: 'cs1', From: FROM, Body: '갈치 2' });
    aiBy({ [KEY]: answer([order({ address: first })]) });
    await shop.browser.post('/orders/read');
    await shop.browser.post('/orders/1/drop', { st: 'today' }); // 손님이 전화로 취소했다
    await shop.hook({ MessageId: 'cs2', From: FROM, Body: '갈치 2 또 보내 주세요' });
    aiBy({ [KEY]: answer([order({ address: again })]) });
    await shop.browser.post('/orders/read');
    const x = (await rowsOf(shop)).find((r) => r.status !== 'drop');
    return strip(cardById(await (await shop.browser.get('/orders')).text(), x.id));
  };
  const cut = await cardFor('서울시 가나구 다라로 12', '서울시 가나구 다라로 12 302호');
  assert.ok(cut.includes('뺀 주문과 비슷함'), cut);
  assert.doesNotMatch(cut, /같은 곳으로 보여요/);
  assert.match(cut, /받는 주소가 한쪽은 더 짧게 적혀 있어요\(호수나 앞쪽이 빠졌어요\)\. 같은 집인지 봐 주세요/);
  const same = await cardFor('서울특별시 가나구 다라로 12 302호', '서울시 가나구 다라로 12 302호'); // 시 이름의 꼴만 다르다
  assert.match(same, /받는 주소도 같은 곳으로 보여요/);
});

test('빼기: 같은 주문일 수 있던 줄의 표시가 풀리면, 뺀 뒤에 그 줄로 데려가 취소라서 뺀 것이면 그 줄도 보라고 알린다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'dt1', From: FROM, Body: '대하 1kg 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' }), order({ items: '대하 1kg' })]) }); // 같은 주문을 두 번 읽었다
  await shop.browser.post('/orders/read');
  const rows = await rowsOf(shop);
  assert.ok(rows.find((r) => r.id === 2).marks.includes('maybe_same'), JSON.stringify(rows));
  // 손님이 전화로 취소해서 첫 줄을 뺐다. 둘째 줄은 짝이 빠져 표시가 풀린다
  const res = await shop.browser.post('/orders/1/drop', { st: 'today' });
  const loc = res.headers.get('location') || '';
  assert.match(loc, /n=droptwin&k=1&t=2#r2$/);
  // 알림은 화면이 내려간 그 줄의 카드 안에 있다 (맨 위에 두면 폰에서 보이지 않는다)
  const card = strip(cardById(await (await shop.browser.get(loc.replace(/#.*$/, ''))).text(), 2));
  assert.match(card, /방금 뺀 주문과 같은 주문일 수 있던 이 주문은 짝이 빠져서 빨간 표시가 풀렸어요/);
  assert.match(card, /손님이 취소해서 뺀 것이면, 이 주문도 같은 주문인지 보고 빼 주세요/);
  // 표시가 풀리는 줄이 없으면(막힌 줄을 뺀 경우) 이 알림으로 가지 않는다
  const res2 = await shop.browser.post('/orders/2/drop', { st: 'today' });
  assert.doesNotMatch(res2.headers.get('location') || '', /droptwin/);
});

test('확인 E1: 고치기 화면을 연 사이에 새 문자로 그 줄이 다시 읽혀 없어졌으면, 옛 고치기 화면과 빈칸 저장은 저장되지 않았다고 알리고 새 줄을 바꾸지 않는다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'e1a', From: FROM, Body: '갈치 2 서울시 가나구 다라로 12 301호', Timestamp: new Date(Date.now() - 3600000).toISOString() });
  aiBy({ [KEY]: answer([order({ address: '' })]) });
  await shop.browser.post('/orders/read');
  const form = await editForm(shop, 1); // 폰에서 고치기 화면을 열어 두었다
  await shop.hook({ MessageId: 'e1b', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ items: '갈치 2마리', address: '' })]) });
  await shop.browser.post('/orders/read'); // 다시 읽혀 줄 1이 줄 2로 바뀌었다
  const r1 = await shop.browser.post('/orders/1/edit', { ...form, address: SEOUL });
  const r2 = await shop.browser.post('/orders/1/edit', { only: 'blank', address: SEOUL, st: 'today' });
  const locs = [r1, r2].map((r) => r.headers.get('location') || '');
  assert.ok(locs.every((l) => l.includes('n=editgone')), locs.join(' / '));
  assert.ok(strip(await (await shop.browser.get(locs[0])).text()).includes('고친 내용은 저장되지 않았어요'));
  assert.equal((await rowsOf(shop)).find((r) => r.id === 2).address, '', '새 줄은 그대로다');
});
