// 예약 실행 시험: 업체 목록과 맞춰 보기, 기한 지난 자료 지우기.
// 지킬 것: 웹훅이 빠뜨린 문자가 채워진다(누락 0), 채우다가 같은 문자가 두 번 쌓이지 않는다(중복 0),
// 기한이 지난 자료는 사진까지 지워진다, 가게 하나의 일이 무료 한도(DB 질의 50번, 바깥 호출 50번) 안에서 끝난다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { storeMessages, mediaKey } from '../../src/worker/db.js';
import { reconcile, registerHook } from '../../src/worker/provider.js';
import { purge, tick } from '../../src/worker/jobs.js';
import { dayOf, addDays } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
const DAY = 24 * 3600 * 1000;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);

after(() => server && server.stop());

const shopRow = (shop) => server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
// 업체의 '받은 문자 목록' 응답을 흉내 낸다. list는 최신순이다.
const listed = (shop, i, over = {}) => ({
  messageId: `list-${i}`, status: 'received', type: 'sms', subject: '', to: '07000000001', from: `0100000${String(2000 + i)}`,
  body: `목록의 문자 ${i}`, numMedia: 0, mediaUrl: [], direction: 'inbound', accountId: shop.accountId,
  dateCreated: new Date(Date.now() - i * 60000).toISOString(), ...over,
});
function serveList(shop, list) {
  server.outHandler = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === `/v1/accounts/${shop.accountId}/messages` && init.headers.Authorization === `Bearer ${shop.apiKey}`) {
      const page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
      return Response.json({ data: list.slice(page * size, (page + 1) * size), meta: { page, pageSize: size, total: list.length } });
    }
    if (u.pathname.startsWith('/v1/media/')) return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
    return new Response('no', { status: 401 });
  };
}

/* ---------- 맞춰 보기 ---------- */

test('웹훅이 빠뜨린 문자를 업체 목록에서 찾아 채운다. 이미 있는 문자는 다시 쌓지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const list = Array.from({ length: 5 }, (_, i) => listed(shop, i));
  // 다섯 건 가운데 두 건은 웹훅으로 이미 받았다
  for (const i of [1, 3]) await shop.hook({ MessageId: `list-${i}`, Body: `목록의 문자 ${i}`, From: `+82100000${String(2000 + i)}`, Timestamp: list[i].dateCreated });
  serveList(shop, list);
  const res = await reconcile(server.env, await shopRow(shop), Date.now());
  assert.equal(res.added, 3);
  assert.equal(res.seen, 5);
  // 관리자 화면에서 두 숫자를 견줄 수 있게 알림에 같이 적는다 (붙여 넣은 글은 문자가 아니라 세지 않는다)
  assert.equal(res.note, '빠진 문자 3건을 채움 (최근 3일: 업체 목록 5건, 서버 5건)');
  const stored = await shop.stored();
  // 끝 기준: 서버가 받은 문자 수와 업체 목록의 문자 수가 같다
  assert.equal(stored.length, list.length);
  assert.deepEqual(stored.map((m) => m.id).sort(), list.map((m) => m.messageId).sort());
  assert.deepEqual(stored.filter((m) => m.source === 'sync').map((m) => m.id).sort(), ['list-0', 'list-2', 'list-4']);
  assert.equal(stored.find((m) => m.id === 'list-2').from_no, '01000002002');
  // 한 번 더 돌려도 늘지 않는다
  const again = await reconcile(server.env, await shopRow(shop), Date.now());
  assert.equal(again.added, 0);
  assert.equal((await shop.stored()).length, 5);
  assert.equal((await shopRow(shop)).last_sync_note, '빠진 문자 없음 (최근 3일: 업체 목록 5건, 서버 5건)');
  // 업체 목록에 없는 문자가 서버에 있으면 숫자가 달라 보인다. 붙여 넣은 글은 세지 않는다.
  await shop.hook({ MessageId: 'only-hook', Body: '목록에는 없는 문자', From: '+821000002009' });
  server.ai = async () => ({ content: [{ type: 'tool_use', input: { orders: [], summary: '', attention: '' } }] });
  await shop.browser.post('/orders/paste', { text: '카카오톡으로 받은 글이에요' });
  assert.ok((await shop.stored()).some((m) => m.source === 'paste'), '붙여 넣은 글이 쌓여 있다');
  const third = await reconcile(server.env, await shopRow(shop), Date.now());
  assert.equal(third.note, '빠진 문자 없음 (최근 3일: 업체 목록 5건, 서버 6건)');
  // 채운 문자가 화면에도 보인다
  const page = await (await shop.browser.get('/')).text();
  assert.match(page, /목록의 문자 2/);
  assert.match(page, /맞춰 본 때/);
});

test('목록으로 채운 사진 문자는 사진도 받는다', opts, async () => {
  const shop = await server.makeShop();
  serveList(shop, [listed(shop, 0, { type: 'mms', numMedia: 1, mediaUrl: ['https://api.koreaaitel.com/v1/media/s/0'] })]);
  await server.rawDb.prepare('UPDATE shops SET last_sync_at = 0').run();
  await tick(server.env, Date.now());
  const media = await server.rawDb.prepare('SELECT status FROM media WHERE shop_id = ?').bind(shop.id).first();
  assert.equal(media.status, 'stored');
});

test('보낸 문자와 사흘보다 오래된 문자는 채우지 않는다', opts, async () => {
  const shop = await server.makeShop();
  serveList(shop, [
    listed(shop, 0),
    listed(shop, 1, { direction: 'outbound' }),
    listed(shop, 2, { dateCreated: new Date(Date.now() - 4 * DAY).toISOString() }),
    listed(shop, 3, { dateCreated: '' }),
  ]);
  await reconcile(server.env, await shopRow(shop), Date.now());
  assert.deepEqual((await shop.stored()).map((m) => m.id), ['list-0']);
});

test('서버 건수는 맞춰 본 기간(최근 3일)의 문자만 센다. 그보다 오래된 문자는 세지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const old = (id, ago) => ({ id, from: '01000002050', to: '07000000001', type: 'sms', subject: '', body: '지난 문자', media: [], at: now - ago, source: 'hook' });
  // 사흘하고 반나절 전 문자 한 건, 이틀 전 문자 한 건이 서버에 있다. 업체 목록에는 이틀 전 것만 기간 안에 든다.
  await storeMessages(server.env, shop.id, [old('old-1', 3.5 * DAY), old('list-0', 2 * DAY)], now);
  serveList(shop, [listed(shop, 0, { dateCreated: new Date(now - 2 * DAY).toISOString() }), listed(shop, 1, { messageId: 'old-1', dateCreated: new Date(now - 3.5 * DAY).toISOString() })]);
  const res = await reconcile(server.env, await shopRow(shop), now);
  // 오래된 문자까지 세면 "업체 목록 1건, 서버 2건"이 되어 문자가 빠진 것처럼 보인다
  assert.equal(res.note, '빠진 문자 없음 (최근 3일: 업체 목록 1건, 서버 1건)');
});

test('최근 3일의 문자가 볼 수 있는 쪽 수를 넘으면 "빠진 문자 없음"이라고 하지 않고, 다 보지 못했다고 적는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  // 사흘 동안 520건 (다섯 쪽은 500건까지다). 하나도 받지 못한 채다.
  const list = Array.from({ length: 520 }, (_, i) => listed(shop, i, { dateCreated: new Date(now - i * 60000).toISOString() }));
  serveList(shop, list);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 500);
  assert.equal(res.note, '빠진 문자 500건을 채움. 문자가 많아 최근 3일을 끝까지 보지 못함 (업체 목록은 최신 500건까지 봄, 서버 500건)');
  // 한 번 더 돌려도 뒤쪽 20건은 보지 못한다. 채운 것이 없어도 "빠진 문자 없음"이라고 하지 않는다.
  const again = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(again.note, '문자가 많아 최근 3일을 끝까지 보지 못함 (업체 목록은 최신 500건까지 봄, 서버 500건)');
  assert.equal(again.ok, true, '본 데까지는 맞춰 본 것으로 적는다 (다음 차례에 뒤로 밀린다)');
  // 딱 500건이면 끝까지 본 것이다
  const exact = await server.makeShop();
  serveList(exact, Array.from({ length: 500 }, (_, i) => listed(exact, i, { dateCreated: new Date(now - i * 60000).toISOString() })));
  assert.equal((await reconcile(server.env, await shopRow(exact), now)).note, '빠진 문자 500건을 채움 (최근 3일: 업체 목록 500건, 서버 500건)');
});

test('업체가 답하지 않으면 그렇다고 적고, 쌓인 문자는 그대로 둔다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'kept' });
  server.outHandler = async () => new Response('down', { status: 503 });
  const res = await reconcile(server.env, await shopRow(shop), Date.now());
  assert.match(res.note, /맞춰 보지 못함: 응답 503/);
  assert.equal((await shop.stored()).length, 1);
  server.outHandler = async () => { throw new Error('network down'); };
  assert.match((await reconcile(server.env, await shopRow(shop), Date.now())).note, /맞춰 보지 못함/);
});

test('가게마다 자기 키로 자기 계정만 맞춰 본다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  serveList(a, [listed(a, 0)]); // 가짜 업체는 a의 계정과 a의 키에만 답한다
  server.outCalls.length = 0;
  await reconcile(server.env, await shopRow(a), Date.now());
  await reconcile(server.env, await shopRow(b), Date.now());
  assert.equal((await a.stored()).length, 1);
  assert.equal((await b.stored()).length, 0, '다른 가게의 문자가 들어왔다');
  const callsB = server.outCalls.filter((c) => c.url.includes(b.accountId));
  assert.ok(callsB.length >= 1);
  assert.ok(callsB.every((c) => c.headers.Authorization === `Bearer ${b.apiKey}`));
  assert.ok(server.outCalls.every((c) => c.url.startsWith('https://api.koreaaitel.com/')));
});

test('문자 300건을 맞춰 보고 사진까지 받는 예약 실행이 무료 한도 안에서 끝난다', opts, async () => {
  const shop = await server.makeShop();
  // 지우기가 같이 돌지 않는 때(매시 30분)로 맞춰, 맞춰 보기와 사진 받기에 드는 횟수만 센다
  const now = Math.floor(Date.now() / 3600000) * 3600000 + 30 * 60000;
  // 사흘 동안 300건. 그 가운데 290건은 이미 받았고, 10건이 빠졌고, 빠진 것 가운데 4건은 사진 문자다.
  // 빠진 것 하나(150번째)는 목록의 둘째 쪽에 있다. 첫 쪽만 봐서는 못 채운다.
  const list = Array.from({ length: 300 }, (_, i) => listed(shop, i, { dateCreated: new Date(now - i * 600000).toISOString() }));
  for (let i = 0; i < 4; i++) Object.assign(list[i], { type: 'mms', numMedia: 2, mediaUrl: [`https://api.koreaaitel.com/v1/media/${i}/0`, `https://api.koreaaitel.com/v1/media/${i}/1`] });
  const lost = (i) => i < 9 || i === 150;
  await storeMessages(server.env, shop.id, list.filter((_, i) => !lost(i)).map((m) => ({ id: m.messageId, from: m.from, to: m.to, type: 'sms', body: m.body, media: [], at: Date.parse(m.dateCreated) })), now);
  serveList(shop, list);
  // 다른 가게는 이번 차례에 돌지 않게 뒤로 미룬다
  await server.rawDb.prepare('UPDATE shops SET last_sync_at = ? WHERE id <> ?').bind(now, shop.id).run();
  const others = (await server.rawDb.prepare("SELECT COUNT(*) AS n FROM shops WHERE id <> ? AND api_key_enc <> ''").bind(shop.id).first()).n;
  server.counter.db = 0; server.counter.out = 0; server.outCalls.length = 0;
  serveList(shop, list);
  // 여기서는 맞춰 보기와 사진 받기에 드는 횟수만 센다. 미리 읽기는 AI 키가 없으면 돌지 않는다 (읽기의 한도는 따로 시험한다).
  const fakeAI = server.env.AI_CALL;
  server.env.AI_CALL = null;
  try { await tick(server.env, now); } finally { server.env.AI_CALL = fakeAI; }
  assert.equal((await shop.stored()).length, 300);
  assert.equal((await shop.stored()).some((m) => m.id === 'list-150' && m.source === 'sync'), true, '둘째 쪽의 빠진 문자를 못 채웠다');
  const mine = server.outCalls.filter((c) => c.url.includes(shop.accountId) || c.url.includes('/v1/media/'));
  console.log(`예약 실행 한 번: DB 질의 ${server.counter.db}번, 바깥 호출 ${server.counter.out}번 (이 가게 몫 ${mine.length}번, 다른 가게 ${others}곳 포함)`);
  // 이 가게 몫: 목록 3~4쪽과 사진 8장
  assert.ok(mine.length <= 13, `바깥 호출 ${mine.length}번`);
  // DB 질의는 가게 하나에 5번쯤(가진 문자 읽기, 빠진 문자 쌓기, 맞춘 때 적기, 사진 읽기, 사진 적기)이다
  assert.ok(server.counter.db <= 8 + others * 3, `질의 ${server.counter.db}번`);
  assert.equal((await server.rawDb.prepare("SELECT COUNT(*) AS n FROM media WHERE shop_id = ? AND status = 'stored'").bind(shop.id).first()).n, 8);
});

test('가게 하나에서 오류가 나도 다른 가게의 예약 실행은 돈다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  // a의 잠긴 키를 망가뜨린다
  await server.rawDb.prepare("UPDATE shops SET api_key_enc = 'v1.broken.broken', last_sync_at = 0 WHERE id = ?").bind(a.id).run();
  await server.rawDb.prepare('UPDATE shops SET last_sync_at = 1 WHERE id = ?').bind(b.id).run();
  serveList(b, [listed(b, 0)]);
  await tick(server.env, Date.now());
  assert.equal((await b.stored()).length, 1);
  await server.rawDb.prepare("UPDATE shops SET api_key_enc = '' WHERE id = ?").bind(a.id).run();
});

/* ---------- 문자 받을 주소 등록 ---------- */

test('문자 받을 주소를 가게의 키로 등록한다. 이미 있으면 또 등록하지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const hooks = [];
  server.outCalls.length = 0;
  server.outHandler = async (url, init) => {
    if (init.headers.Authorization !== `Bearer ${shop.apiKey}`) return new Response('no', { status: 401 });
    if ((init.method || 'GET') === 'GET') return Response.json({ data: hooks });
    const body = JSON.parse(init.body);
    hooks.push({ id: 'wh-1', url: body.url, events: body.events, active: true });
    return Response.json(hooks[0], { status: 201 });
  };
  // 설정 화면에서 '등록하기'를 켠 채 저장한다
  const page = await (await shop.browser.post('/settings/provider', { number: '070-0000-0001', account_id: shop.accountId, register: '1' })).text();
  assert.match(page, /문자 받을 주소: 등록했어요/);
  assert.deepEqual(hooks, [{ id: 'wh-1', url: shop.hookUrl, events: ['message.received'], active: true }]);
  assert.ok(server.outCalls.every((c) => c.url === `https://api.koreaaitel.com/v1/accounts/${shop.accountId}/webhooks`));
  const again = await registerHook(server.env, await shopRow(shop), shop.hookUrl);
  assert.equal(again.note, '이미 등록돼 있어요.');
  assert.equal(hooks.length, 1);
  // 키가 틀리면 알려 준다
  server.outHandler = async () => new Response('no', { status: 401 });
  assert.match((await registerHook(server.env, await shopRow(shop), shop.hookUrl)).note, /API 키가 맞지 않아요/);
  // 목록은 읽히는데 등록이 403인 키: 등록용 키 칸에 전체 권한 키를 넣으라고 알린다 (12-14 관리자 결정)
  const listed = [];
  server.outHandler = async (url, init) => ((init.method || 'GET') === 'GET' ? Response.json({ data: listed }) : new Response('{"code":"api_key_scope_denied"}', { status: 403 }));
  const denied = await registerHook(server.env, await shopRow(shop), shop.hookUrl);
  assert.equal(denied.ok, false);
  assert.match(denied.note, /'주소 등록에만 쓸 키' 칸에 넣고 다시 저장해 주세요/);
  // 등록된 뒤 다시 저장하면, 목록을 읽어 등록됐다고 알린다
  listed.push({ id: 'wh-2', url: shop.hookUrl, events: ['message.received'], active: true });
  assert.equal((await registerHook(server.env, await shopRow(shop), shop.hookUrl)).note, '이미 등록돼 있어요.');
  // 주소는 있는데 문자 수신이 켜졌는지 모르면 그렇다고 알린다 (등록했다고 하지 않는다)
  listed[0].events = ['call.completed'];
  const unsure = await registerHook(server.env, await shopRow(shop), shop.hookUrl);
  assert.equal(unsure.ok, false);
  assert.match(unsure.note, /문자 수신/);
  // 설정 화면에 등록용 키로 등록하는 길이 적혀 있다
  const settings = (await (await shop.browser.get('/settings')).text()).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
  assert.match(settings, /'주소 등록에만 쓸 키' 칸에 넣고 저장해 주세요/);
});

/* ---------- 기한 지난 자료 지우기 ---------- */

test('마감한 지 7일이 지난 문자는 사진까지 지우고, 안 지난 것은 둔다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const today = dayOf(now);
  await storeMessages(server.env, shop.id, [
    { id: 'old', from: '01000000081', type: 'mms', body: '8일 전에 마감한 문자', media: ['https://api.koreaaitel.com/v1/media/old/0'], at: now - 9 * DAY },
    { id: 'edge', from: '01000000081', type: 'sms', body: '7일 전에 마감한 문자', media: [], at: now - 8 * DAY },
    { id: 'new', from: '01000000081', type: 'mms', body: '어제 마감한 문자', media: ['https://api.koreaaitel.com/v1/media/new/0'], at: now - 2 * DAY },
    { id: 'open', from: '01000000081', type: 'sms', body: '아직 마감하지 않은 문자', media: [], at: now - 20 * DAY },
  ], now - 20 * DAY);
  const settle = (id, on) => server.rawDb.prepare('UPDATE messages SET settled = 1, settled_on = ? WHERE shop_id = ? AND id = ?').bind(on, shop.id, id).run();
  await settle('old', addDays(today, -8));
  await settle('edge', addDays(today, -7));
  await settle('new', addDays(today, -1));
  await server.env.MEDIA.put(mediaKey(shop.id, 'old', 0), JPEG);
  await server.env.MEDIA.put(mediaKey(shop.id, 'new', 0), JPEG);
  await purge(server.env, now);
  assert.deepEqual((await shop.stored()).map((m) => m.id).sort(), ['edge', 'new', 'open']);
  assert.equal(await server.env.MEDIA.get(mediaKey(shop.id, 'old', 0)), null, '지운 문자의 사진 파일이 남았다');
  assert.notEqual(await server.env.MEDIA.get(mediaKey(shop.id, 'new', 0)), null);
  assert.deepEqual((await server.rawDb.prepare('SELECT message_id FROM media WHERE shop_id = ?').bind(shop.id).all()).results, [{ message_id: 'new' }]);
  // 하루 더 지나면 7일 전 것도 지워진다
  await purge(server.env, now + DAY);
  assert.deepEqual((await shop.stored()).map((m) => m.id).sort(), ['new', 'open']);
});

test('두는 기간은 가게마다 다르게 정할 수 있다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  const now = Date.now();
  await server.rawDb.prepare('UPDATE shops SET keep_days = 4 WHERE id = ?').bind(b.id).run();
  for (const s of [a, b]) {
    await storeMessages(server.env, s.id, [{ id: 'm', from: '01000000082', type: 'sms', body: '닷새 전에 마감', media: [], at: now - 6 * DAY }], now - 6 * DAY);
    await server.rawDb.prepare('UPDATE messages SET settled = 1, settled_on = ? WHERE shop_id = ?').bind(addDays(dayOf(now), -5), s.id).run();
  }
  await purge(server.env, now);
  assert.equal((await a.stored()).length, 1, '7일 두는 가게의 문자가 지워졌다');
  assert.equal((await b.stored()).length, 0, '4일 두는 가게의 문자가 남았다');
});

test('마감하지 않은 채 30일이 지난 문자도 지운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  await storeMessages(server.env, shop.id, [{ id: 'd31', from: '01000000083', type: 'sms', body: '31일 전', media: [], at: now - 31 * DAY }], now - 31 * DAY);
  await storeMessages(server.env, shop.id, [{ id: 'd29', from: '01000000083', type: 'sms', body: '29일 전', media: [], at: now - 29 * DAY }], now - 29 * DAY);
  await purge(server.env, now);
  assert.deepEqual((await shop.stored()).map((m) => m.id), ['d29']);
});

test('지울 문자가 많아도 여러 번에 나눠 다 지우고, 한 번에 드는 DB 질의는 한도 안이다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  await storeMessages(server.env, shop.id, Array.from({ length: 120 }, (_, i) => ({ id: `gone-${i}`, from: '01000000084', type: 'sms', body: `옛 문자 ${i}`, media: i % 10 ? [] : ['https://api.koreaaitel.com/v1/media/z/0'], at: now - 40 * DAY })), now - 40 * DAY);
  await storeMessages(server.env, shop.id, [{ id: 'stay', from: '01000000084', type: 'sms', body: '오늘 문자', media: [], at: now }], now);
  server.counter.db = 0;
  const first = await purge(server.env, now);
  assert.ok(server.counter.db <= 12, `질의 ${server.counter.db}번`);
  assert.equal(first, 120, '세 번(45건씩)에 다 지워져야 한다');
  assert.deepEqual((await shop.stored()).map((m) => m.id), ['stay']);
  assert.equal((await server.rawDb.prepare('SELECT COUNT(*) AS n FROM media WHERE shop_id = ?').bind(shop.id).first()).n, 0);
});

test('기한이 지난 로그인과 시작 링크를 지운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  await shop.newLink();
  const count = async (table) => (await server.rawDb.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE shop_id = ?`).bind(shop.id).first()).n;
  assert.equal(await count('sessions'), 1);
  assert.equal(await count('login_codes'), 2);
  await purge(server.env, now);
  assert.equal(await count('sessions'), 1, '살아 있는 로그인이 지워졌다');
  // 1년 넘게 쓰지 않은 로그인과, 기한이 하루 넘게 지난 링크
  await purge(server.env, now + 366 * DAY);
  assert.equal(await count('sessions'), 0);
  assert.equal(await count('login_codes'), 0);
  assert.equal((await shop.browser.get('/')).status, 401);
});

test('예약 실행은 한 시간에 한 번만 지우기를 돌린다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  await storeMessages(server.env, shop.id, [{ id: 'x', from: '01000000085', type: 'sms', body: '옛 문자', media: [], at: now - 40 * DAY }], now - 40 * DAY);
  server.outHandler = async () => Response.json({ data: [] });
  const hour = Math.floor(now / 3600000) * 3600000;
  await tick(server.env, hour + 25 * 60000); // 매시 25분: 지우지 않는다
  assert.equal((await shop.stored()).length, 1);
  await tick(server.env, hour + 3 * 60000);  // 매시 3분: 지운다
  assert.equal((await shop.stored()).length, 0);
});
