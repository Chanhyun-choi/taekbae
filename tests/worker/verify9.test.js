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
