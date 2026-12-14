// 12-14 여덟 번째 검증(일곱 번째 검증을 반영한 수정을 다른 에이전트 둘이 본 것)에서 찾은 것의 재현 시험 (서버 쪽).
// 맞춰 보기(업체의 받은 문자 목록과 견주기)가 업체 목록이 문서와 조금 다를 때 "빠진 문자 없음"이라고 적던 길과,
// 주문 카드의 받는 곳 문장, 옛 고치기 화면의 알림이다.
// 지어낸 손님과 가짜 AI, 가짜 업체만 쓴다. 진짜 AI와 통신 업체에는 닿지 않는다.
// 고치기 전에는 실패했다. 제목은 고친 뒤의 기대다. 규칙 쪽 재현은 tests/verify8.test.js에 있다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { reconcile } from '../../src/worker/provider.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const MIN = 60000, DAY = 24 * 3600 * 1000;
const text = async (res) => res.text();
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const shopRow = (shop) => server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
const count = async (shop) => (await server.rawDb.prepare('SELECT COUNT(*) AS n FROM messages WHERE shop_id = ?').bind(shop.id).first()).n;
// 업체 목록의 문자 한 건 (문서의 모양. 번호는 지어낸 것)
const item = (shop, i, at, over = {}) => ({ messageId: `s8-${i}`, status: 'received', type: 'sms', subject: '', to: '07000000001', from: `0100000${String(2000 + (i % 7000))}`,
  body: `목록의 문자 ${i}`, numMedia: 0, mediaUrl: [], direction: 'inbound', accountId: shop.accountId, dateCreated: new Date(at).toISOString(), ...over });
// 서버가 웹훅으로 이미 받은 문자를 넣는다 (skip에 든 것은 웹훅이 빠뜨렸다)
async function hookAll(shop, list, skip = new Set()) {
  for (const m of list) {
    if (skip.has(m.messageId)) continue;
    await shop.hook({ MessageId: m.messageId, From: `+82${m.from.slice(1)}`, Body: m.body, Timestamp: new Date(m.dateCreated).toISOString() });
  }
}
// 문자함 맨 위의 알림 (없으면 빈 글자)
const banner = async (shop) => { const top = (await text(await shop.browser.get('/'))).split('<nav class="days">')[0]; const m = /<p class="notice">([\s\S]*?)<\/p>/.exec(top); return m ? strip(m[1]) : ''; };
const pageOf = (url) => Number(new URL(url).searchParams.get('page'));
// 빠진 문자 하나를 채우는지 본다
async function fillsOne(shop, list, missing, now) {
  await hookAll(shop, list, new Set([missing]));
  const before = await count(shop);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(await count(shop), before + 1, res.note);
  assert.match(res.note, /^빠진 문자 1건을 채움/, res.note);
  return res;
}

/* ---------- 맞춰 보기 ---------- */

test('맞춰 보기 R1. 업체가 쪽 크기를 말없이 50으로 줄이고 쪽 번호를 무시하면, 50건만 보고 "빠진 문자 없음"이라고 적지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 70 }, (_, i) => item(shop, i, now - (i + 1) * 20 * MIN));
  await hookAll(shop, list.slice(0, 50)); // 웹훅이 뒤쪽 20건을 모두 빠뜨렸다
  server.outHandler = async () => Response.json({ data: list.slice(0, 50) });
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.doesNotMatch(res.note, /빠진 문자 없음/, res.note);
  assert.match(res.note, /쪽을 넘겨 보지 못해/);
  assert.match(await banner(shop), /끝까지 넘겨 보지 못했어요/);
});

test('맞춰 보기 R1. 업체가 쪽을 1부터 세서 0쪽과 1쪽이 같은 첫 쪽이어도, 2쪽을 보고 빠진 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 150 }, (_, i) => item(shop, i, now - (i + 1) * 8 * MIN));
  server.outHandler = async (url) => { const p = Math.max(1, pageOf(url)); return Response.json({ data: list.slice((p - 1) * 100, p * 100), meta: { page: p, pageSize: 100, total: list.length } }); };
  await fillsOne(shop, list, list[120].messageId, now);
});

test('맞춰 보기 R2. 마지막 쪽 뒤의 쪽을 업체가 404로 답해도 맞춰 보기가 실패하지 않고 빠진 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 30 }, (_, i) => item(shop, i, now - (i + 1) * 30 * MIN));
  server.outHandler = async (url) => (pageOf(url) ? new Response('없는 쪽', { status: 404 }) : Response.json({ data: list, meta: { page: 0, pageSize: 100, total: list.length } }));
  const res = await fillsOne(shop, list, list[5].messageId, now);
  // 다 차지 않은 쪽 뒤의 404는 목록의 끝이다. 받지 못한 쪽이 있다고 적거나 알리지 않는다 (망가뜨리기에서 찾은 빈틈)
  assert.doesNotMatch(res.note, /받지 못해/, res.note);
  assert.doesNotMatch(await banner(shop), /중간까지만/);
});

test('맞춰 보기 R2. 다 찬 쪽 뒤의 쪽을 받지 못하면, 본 데까지 채우고 끝까지 보지 못했다고 알린다', opts, async () => {
  for (const status of [500, 404]) {
    const shop = await server.makeShop();
    const now = Date.now();
    const list = Array.from({ length: 100 }, (_, i) => item(shop, i, now - (i + 1) * 10 * MIN));
    await hookAll(shop, list, new Set([list[7].messageId]));
    server.outHandler = async (url) => (pageOf(url) ? new Response('오류', { status }) : Response.json({ data: list, meta: { page: 0, pageSize: 100, total: 180 } }));
    const res = await reconcile(server.env, await shopRow(shop), now);
    assert.equal(res.added, 1, res.note);
    assert.match(res.note, /2쪽을 받지 못해 최근 3일을 끝까지 보지 못함/, `${status}: ${res.note}`);
    assert.match(await banner(shop), /중간까지만 받아 왔어요/);
  }
});

test('맞춰 보기 R3. 목록이 data 칸이 아닌 곳에 오면 읽고, 목록이 아예 없으면 "빠진 문자 없음"이라고 적지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 6 }, (_, i) => item(shop, i, now - (i + 1) * 60 * MIN));
  server.outHandler = async (url) => Response.json({ messages: pageOf(url) ? [] : list });
  await fillsOne(shop, list, list[2].messageId, now);
  const shop2 = await server.makeShop();
  await hookAll(shop2, list);
  server.outHandler = async () => Response.json({ result: 'ok' });
  const res = await reconcile(server.env, await shopRow(shop2), now);
  assert.match(res.note, /^맞춰 보지 못함: 업체 목록의 모양을 알아보지 못함/, res.note);
  assert.match(await banner(shop2), /맞춰 보지 못하고 있어요/);
});

test('맞춰 보기 R4. 쪽의 처음과 끝만 보면 최신 것부터 온 것 같아도, 가운데가 오래된 것부터 오면 일찍 끝내지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  // 0쪽: 맨 앞에 최근 문자 하나, 그 뒤로 5일 전 5분 동안 늦어지는 옛 문자 99건 (끝이 처음보다 이르다). 1쪽: 최근 문자들
  const head = item(shop, 0, now - 30 * MIN);
  const old = Array.from({ length: 99 }, (_, i) => item(shop, 1000 + i, now - 5 * DAY + i * 3000));
  const recent = Array.from({ length: 10 }, (_, i) => item(shop, 1 + i, now - (2 + i) * 60 * MIN));
  const pages = [[head, ...old], recent, []];
  server.outHandler = async (url) => Response.json({ data: pages[pageOf(url)] || [], meta: { total: 110 } });
  await fillsOne(shop, [head, ...recent], recent[4].messageId, now);
});

test('맞춰 보기 R6. 서버에 받은 문자로 있는 문자가 업체 목록에 보낸 문자로 적혀 오면, 다 맞춰 본 것으로 치지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 4 }, (_, i) => item(shop, i, now - (i + 1) * 60 * MIN));
  await hookAll(shop, list);
  list[2] = { ...list[2], direction: 'MT', status: 'delivered' };
  server.outHandler = async (url) => Response.json({ data: pageOf(url) ? [] : list });
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.match(res.note, /서버에 있는 최근 문자 1건이 업체 목록에 보이지 않음/, res.note);
});

test('맞춰 보기. 서버에 있는 문자가 업체 목록에 알아보지 못한 시각으로 나오면, 알아보지 못한 문자로만 세고 "보이지 않음"으로 두 번 세지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 4 }, (_, i) => item(shop, i, now - (i + 1) * 60 * MIN));
  await hookAll(shop, list);
  list[1] = { ...list[1], dateCreated: new Date(now + DAY).toISOString() };
  server.outHandler = async (url) => Response.json({ data: pageOf(url) ? [] : list });
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.match(res.note, /알아보지 못한 문자 1건이 있음/, res.note);
  assert.doesNotMatch(res.note, /보이지 않음/);
});

/* ---------- 주문 카드의 받는 곳 문장 (주문 흐름 쪽) ---------- */

const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '' } }] });
// 가짜 AI: 손님 이름표별로 정해 둔 답을 한다
function aiBy(map) { server.ai = async (payload, thread) => map[thread.key] || answer([]); }
const cardById = (page, id) => { const p = page.split(`id="r${id}"`)[1]; return p ? p.split('</article>')[0] : ''; };
const fieldsIn = (form) => Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const rowsOf = async (shop) => (await server.rawDb.prepare('SELECT id, status, data FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ id: r.id, status: r.status, ...JSON.parse(r.data) }));
const FROM = '+821000000811';
const KEY = '01000000811';
const SEOUL = '서울시 가나구 다라로 12 301호';
const BUSAN = '부산시 마바구 사아로 7';

test('카드 A. 뺀 줄의 주소가 주소록이 채운 지난번 주소면, 다시 읽힌 같은 주문(진짜 주소)의 카드에 "받는 주소는 달라요"라고 적지 않고 그 주소가 주소록에서 온 것이라고 알린다', opts, async () => {
  const shop = await server.makeShop();
  // 지난 마감에서 이 손님에게 서울로 보낸 적이 있다 (주소록에 서울이 남는다)
  await shop.hook({ MessageId: 'v8a0', From: FROM, Body: '대하 1kg 서울 집으로' });
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' })]) });
  await shop.browser.post('/orders/read');
  const page0 = await text(await shop.browser.get('/orders'));
  await shop.browser.post('/orders/close', fieldsIn(page0.split('action="/orders/close"')[1]));
  // 오늘 새 주문: 부산 동생네로 갈치. AI가 주소를 놓쳐 주소록이 서울을 채웠다
  await shop.hook({ MessageId: 'v8a1', From: FROM, Body: '갈치 2 부산 동생네로 부산시 마바구 사아로 7' });
  aiBy({ [KEY]: answer([order({ address: '' })]) });
  await shop.browser.post('/orders/read');
  const first = (await rowsOf(shop)).find((r) => r.items === '갈치 2');
  assert.equal(first.address, SEOUL, '주소록이 지난번 주소를 채웠다');
  await shop.browser.post(`/orders/${first.id}/drop`, { st: 'today' }); // 손님이 전화로 갈치를 취소했다
  await shop.hook({ MessageId: 'v8a2', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ address: BUSAN })]) }); // 같은 (취소된) 주문을 이번에는 진짜 주소로 읽었다
  await shop.browser.post('/orders/read');
  const page = await text(await shop.browser.get('/orders'));
  const x = (await rowsOf(shop)).find((r) => r.items === '갈치 2' && r.status !== 'drop');
  const card = strip(cardById(page, x.id));
  assert.ok(card.includes('뺀 주문과 비슷함'), card);
  assert.equal(card.includes('받는 주소는 달라요'), false, card);
  assert.match(card, /주소록에서 채운 지난번 주소/, card);
  // '뺀 주문 보기' 링크에도 그 주소가 주소록에서 채운 것이라고 붙는다 (망가뜨리기에서 찾은 빈틈: 위 문장만 봐서는 링크의 글을 가리지 못했다)
  assert.ok(card.includes(`${SEOUL} (주소록에서 채운 지난번 주소)`), card);
});

test('카드 B. 같은 품목을 301호와 303호로 주문하고 303호 것을 취소로 뺀 뒤 301호 주문이 다시 읽혀 막히면, 카드가 주소가 같다고 하지 않고 조금 다르다고 알린다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'v8b1', From: FROM, Body: '갈치 2 301호 우리집 / 갈치 2 303호 옆집' });
  aiBy({ [KEY]: answer([order({ address: SEOUL }), order({ address: '서울시 가나구 다라로 12 303호' })]) });
  await shop.browser.post('/orders/read');
  await shop.browser.post('/orders/2/drop', { st: 'today' }); // 옆집 것을 전화로 취소했다
  await shop.hook({ MessageId: 'v8b2', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ address: SEOUL })]) });
  await shop.browser.post('/orders/read');
  const page = await text(await shop.browser.get('/orders'));
  const x = (await rowsOf(shop)).find((r) => r.status !== 'drop');
  const card = strip(cardById(page, x.id));
  assert.ok(card.includes('뺀 주문과 비슷함'), card);
  assert.equal(/받는 주소도 (비슷해요|같은 곳으로 보여요)/.test(card), false, card);
  assert.match(card, /조금 달라요/, card);
});

test('옛 고치기 화면. 고치기 화면을 연 사이에 다시 읽혀 그 줄이 없어지면, 저장하지 않고 "고친 내용은 저장되지 않았어요"라고 알린다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'v8c1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([order({ address: '서울시 가나구 다라로 12 310호' })]) });
  await shop.browser.post('/orders/read');
  const edit = await text(await shop.browser.get('/orders/1/edit'));
  const part = edit.split('action="/orders/1/edit"')[1].split('</form>')[0];
  const form = fieldsIn(part);
  for (const m of part.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) form[m[1]] = m[2];
  await shop.hook({ MessageId: 'v8c2', From: FROM, Body: '입금했어요' });
  await shop.browser.post('/orders/read'); // 다시 읽혀 줄 1은 버려지고 새 줄이 생긴다
  const res = await shop.browser.post('/orders/1/edit', { ...form, address: SEOUL });
  const loc = res.headers.get('location') || '';
  assert.match(loc, /n=editgone/, loc);
  const top = strip(await text(await shop.browser.get(loc.replace(/^https?:\/\/[^/]+/, ''))));
  assert.match(top, /고친 내용은 저장되지 않았어요/, top.slice(0, 300));
  assert.equal((await rowsOf(shop)).some((r) => r.status !== 'drop' && r.address === SEOUL), false, '저장하지 않는다');
});
