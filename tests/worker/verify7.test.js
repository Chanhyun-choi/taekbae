// 12-14 일곱 번째 검증(여섯 번째 검증을 반영한 수정을 다른 에이전트 둘이 본 것)에서 찾은 것의 재현 시험 (서버 쪽).
// 맞춰 보기(업체의 받은 문자 목록과 견주기)가 업체 목록이 문서와 조금 다를 때 빠진 문자를 못 채우고 "빠진 문자 없음"이라고 적던 길,
// 옛 화면의 단추가 다른 기기에서 바꾼 줄을 건드리던 길, 그리고 주문 카드의 안내 글이다.
// 지어낸 손님과 가짜 AI, 가짜 업체만 쓴다. 진짜 AI와 통신 업체에는 닿지 않는다.
// 고치기 전에는 실패했다. 제목은 고친 뒤의 기대다. 규칙 쪽 재현은 tests/verify7.test.js에 있다.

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
const item = (shop, i, at, over = {}) => ({ messageId: `s7-${i}`, status: 'received', type: 'sms', subject: '', to: '07000000001', from: `0100000${String(2000 + (i % 7000))}`,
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

test('맞춰 보기 1. 업체가 한 쪽을 50건으로 줄이고 전체 건수에 그 쪽의 건수를 적어도, 둘째 쪽의 빠진 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 70 }, (_, i) => item(shop, i, now - (i + 1) * 15 * MIN));
  server.outHandler = async (url) => { const p = Number(new URL(url).searchParams.get('page')); const data = list.slice(p * 50, (p + 1) * 50); return Response.json({ data, meta: { page: p, pageSize: 50, total: data.length } }); };
  await fillsOne(shop, list, list[60].messageId, now);
});

test('맞춰 보기 2. 전체 건수에 쪽 수(2)가 적혀 와도, 둘째 쪽의 빠진 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 150 }, (_, i) => item(shop, i, now - (i + 1) * 8 * MIN));
  server.outHandler = async (url) => { const p = Number(new URL(url).searchParams.get('page')); return Response.json({ data: list.slice(p * 100, (p + 1) * 100), meta: { page: p, pageSize: 100, total: 2 } }); };
  await fillsOne(shop, list, list[120].messageId, now);
});

test('맞춰 보기 3. 업체가 쪽을 1부터 세서 0쪽이 비어 있어도, 1쪽을 보고 빠진 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 30 }, (_, i) => item(shop, i, now - (i + 1) * 30 * MIN));
  server.outHandler = async (url) => { const p = Number(new URL(url).searchParams.get('page')); return Response.json({ data: p >= 1 ? list.slice((p - 1) * 100, p * 100) : [], meta: { page: p, pageSize: 100, total: list.length } }); };
  await fillsOne(shop, list, list[5].messageId, now);
});

test('맞춰 보기 4. 업체가 오래된 것부터 주고 앞쪽이 몇 분 안에 몰려 온 옛 문자로 차 있어도, 뒤쪽의 최근 빠진 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const burst = Array.from({ length: 120 }, (_, i) => item(shop, 1000 + i, now - 5 * DAY + i * 3000)); // 5일 전 6분 동안 120건
  const recent = Array.from({ length: 10 }, (_, i) => item(shop, i, now - (10 - i) * 60 * MIN));
  const list = [...burst, ...recent];
  server.outHandler = async (url) => { const p = Number(new URL(url).searchParams.get('page')); return Response.json({ data: list.slice(p * 100, (p + 1) * 100), meta: { page: p, pageSize: 100, total: list.length } }); };
  await fillsOne(shop, recent, recent[3].messageId, now);
});

test('맞춰 보기 5. 상태가 received인 문자는 받은 쪽 칸이 MT로 와도 받은 문자로 보고 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 5 }, (_, i) => item(shop, i, now - (i + 1) * 60 * MIN, { direction: 'MT' }));
  server.outHandler = async () => Response.json({ data: list, meta: { total: list.length } });
  await fillsOne(shop, list, list[2].messageId, now);
});

test('맞춰 보기 6. MT로 적힌 문자는 상태 칸을 같이 본다: 상태가 없으면 쌓지 않되 "빠진 문자 없음"이라고 적지 않고 맨 위에 알린다, 다른 상태면 보낸 문자다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 4 }, (_, i) => item(shop, i, now - (i + 1) * 60 * MIN));
  list[1] = { ...list[1], direction: 'MT' };
  delete list[1].status;
  list[2] = { ...list[2], direction: 'MT', status: 'delivered' };
  await hookAll(shop, [list[0], list[3]]);
  server.outHandler = async (url) => Response.json({ data: Number(new URL(url).searchParams.get('page')) ? [] : list });
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 0, res.note);
  assert.doesNotMatch(res.note, /빠진 문자 없음/, res.note);
  assert.match(res.note, /알아보지 못한 문자 1건이 있음/);
  assert.match(await banner(shop), /알아보지 못한 문자가 있어요/);
});

test('맞춰 보기 7. 시각이 0으로 온 문자는 말없이 건너뛰지 않고 알아보지 못한 문자로 센다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 4 }, (_, i) => item(shop, i, now - (i + 1) * 60 * MIN));
  list[1] = { ...list[1], dateCreated: 0 };
  list[2] = { ...list[2], dateCreated: '0' };
  await hookAll(shop, [list[0], list[3]]);
  server.outHandler = async (url) => Response.json({ data: Number(new URL(url).searchParams.get('page')) ? [] : list, meta: { total: list.length } });
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.match(res.note, /알아보지 못한 문자 2건이 있음/, res.note);
  assert.doesNotMatch(res.note, /쪽을 넘겨 보지 못해/);
});

// (여덟 번째 검증 뒤: 쪽을 무시하는 업체가 늘 전부를 주는지, 한 쪽만 주는지는 가릴 수 없다. 업체가 알려 준 전체 건수가 한 쪽보다 많고 그만큼 봤을 때만 다 본 것이다.
//  전에는 쪽이 다 차지 않았으면 다 본 것으로 쳐서, 쪽 크기를 말없이 50으로 줄이고 쪽을 무시하는 업체에서 50건만 보고 "빠진 문자 없음"이라고 적었다)
test('맞춰 보기 8. 업체가 쪽을 무시하고 같은 목록만 주면, 끝까지 넘겨 보지 못했다고 적는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 37 }, (_, i) => item(shop, i, now - (i + 1) * 30 * MIN));
  await hookAll(shop, list);
  server.outHandler = async () => Response.json({ data: list });
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.match(res.note, /쪽을 넘겨 보지 못해/, res.note);
  assert.doesNotMatch(res.note, /빠진 문자 없음/);
  // 다 찬 쪽(100건)만 되풀이되면 그 뒤를 못 본 것이다
  const shop2 = await server.makeShop();
  const big = Array.from({ length: 100 }, (_, i) => item(shop2, i, now - (i + 1) * 20 * MIN));
  server.outHandler = async () => Response.json({ data: big });
  const res2 = await reconcile(server.env, await shopRow(shop2), now);
  assert.match(res2.note, /쪽을 넘겨 보지 못해/, res2.note);
});

test('맞춰 보기 9. 서버에 있는 최근 문자가 업체 목록에 없으면 다 보지 못한 것으로 적고 맨 위에 알린다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 10 }, (_, i) => item(shop, i, now - (i + 1) * 60 * MIN));
  await hookAll(shop, list);
  const shown = list.filter((m, i) => i !== 4); // 업체 목록이 한 건을 빠뜨렸다 (쪽의 모양이 문서와 달라서 못 본 것과 같다)
  server.outHandler = async (url) => Response.json({ data: Number(new URL(url).searchParams.get('page')) ? [] : shown, meta: { total: shown.length } });
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.doesNotMatch(res.note, /빠진 문자 없음/, res.note);
  assert.match(res.note, /서버에 있는 최근 문자 1건이 업체 목록에 보이지 않음/);
  assert.match(await banner(shop), /다 보지 못한 것 같아요/);
});

test('맞춰 보기 10. 빠진 문자를 쌓지 못했다는 결과는 문자함 맨 위에도 알린다', opts, async () => {
  const shop = await server.makeShop();
  await server.rawDb.prepare('UPDATE shops SET last_sync_at = ?, last_sync_note = ? WHERE id = ?')
    .bind(Date.now(), '빠진 문자 2건을 채움 (최근 3일: 업체 목록 5건, 서버 5건), 1건은 쌓지 못함', shop.id).run();
  assert.match(await banner(shop), /쌓지 못한 것이 있어요/);
});

test('맞춰 보기 11. 쪽 한도(5쪽)까지 다 찬 쪽만 나오고 전체 건수에 한 쪽의 건수(100)가 적혀 오면, 다 본 것으로 치지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 600 }, (_, i) => item(shop, i, now - (i + 1) * 5 * MIN)); // 최근 3일 안에 600건
  server.outHandler = async (url) => { const p = Number(new URL(url).searchParams.get('page')); return Response.json({ data: list.slice(p * 100, (p + 1) * 100), meta: { page: p, pageSize: 100, total: 100 } }); };
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.match(res.note, /최근 3일을 끝까지 보지 못함/, res.note);
});

/* ---------- 옛 화면의 단추 ---------- */

const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '' } }] });
function aiBy(map) {
  server.ai = async (payload, thread) => {
    const a = map[thread.key];
    if (a instanceof Error) throw a;
    return a || answer([]);
  };
}
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const cardOf = (page, word) => strip(cards(page).find((c) => c.includes(word)) || '');
const fieldsIn = (form) => Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const FROM = '+821000000711';
const KEY = '01000000711';
const rowOf = async (shop, id) => JSON.parse((await server.rawDb.prepare('SELECT data FROM orders WHERE shop_id = ? AND id = ?').bind(shop.id, id).first()).data);
const okForm = (page, id, mark) => {
  const card = page.split(`id="r${id}"`)[1].split('</article>')[0];
  const f = card.split(`action="/orders/${id}/ok"`).slice(1).find((x) => x.includes(`value="${mark}"`));
  return f ? fieldsIn(f) : null;
};

test('옛 화면 1. 다른 기기에서 뺀 줄에 옛 화면의 "다른 주문이에요"를 누르면 하지 않고 다시 보게 한다 (되살려도 겹침 표시가 남는다)', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'v7a1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([order(), order()]) }); // 같은 주문을 두 줄로 읽었다
  await shop.browser.post('/orders/read');
  const form = okForm(await text(await shop.browser.get('/orders')), 2, 'maybe_same'); // PC가 연 화면
  assert.equal(form.st, 'today');
  await shop.browser.post('/orders/2/drop', { st: 'today' }); // 폰: 겹쳐서 뺐다
  const res = await shop.browser.post('/orders/2/ok', form); // PC 옛 화면의 '다른 주문이에요'
  assert.match(res.headers.get('location'), /n=moved/);
  await shop.browser.post('/orders/2/restore', { st: 'drop' });
  const page = await text(await shop.browser.get('/orders'));
  assert.ok(cardOf(page, 'id="r2"').includes('이미 받아 둔 주문일 수 있음'), '같은 주문이 표시 없이 두 번 나간다');
});

test('옛 화면 2. 고치기 화면을 연 사이에 다른 기기에서 주소를 고쳤으면, 옛 화면의 저장이 그 주소를 덮어쓰지 않는다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'v7a2', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([order({ address: '서울시 가나구 다라로 12 310호' })]) }); // AI가 호수를 잘못 읽었다
  await shop.browser.post('/orders/read');
  const page = await text(await shop.browser.get('/orders/1/edit')); // PC가 고치기 화면을 열었다
  const part = page.split('action="/orders/1/edit"')[1].split('</form>')[0];
  const form = fieldsIn(part);
  for (const m of part.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) form[m[1]] = m[2];
  assert.ok(form.fp, '고치기 화면은 보여 준 칸의 이름표를 싣는다');
  await shop.browser.post('/orders/1/edit', { st: 'today', address: '서울시 가나구 다라로 12 301호' }); // 폰: 통화하고 바로잡았다
  const res = await shop.browser.post('/orders/1/edit', { ...form, name: '김영희님' }); // PC: 이름만 고쳐 저장
  assert.match(res.headers.get('location'), /n=moved/);
  const row = await rowOf(shop, 1);
  assert.equal(row.address, '서울시 가나구 다라로 12 301호');
  assert.equal(row.name, '김영희');
  const moved = strip(await text(await shop.browser.get('/orders?n=moved')));
  assert.ok(moved.includes('고치던 내용은 저장되지 않았어요'), moved.slice(0, 300));
  // 이름표가 맞으면 그대로 저장된다
  const fresh = fieldsIn((await text(await shop.browser.get('/orders/1/edit'))).split('action="/orders/1/edit"')[1]);
  const ok = await shop.browser.post('/orders/1/edit', { ...form, fp: fresh.fp, address: '서울시 가나구 다라로 12 301호', name: '김영희님' });
  assert.doesNotMatch(ok.headers.get('location'), /n=moved/);
  assert.equal((await rowOf(shop, 1)).name, '김영희님');
});

/* ---------- 주문 카드의 안내 글 ---------- */

test('카드 1. 뺀 주문과 비슷하다는 줄은, 한쪽 주소가 비었으면 "주소가 비슷해요"라고 하지 않고 같은 주문인지 먼저 보라고 한다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'v7c1', From: FROM, Body: '갈치 2 서울 집으로 / 갈치 2 부산 동생네' });
  aiBy({ [KEY]: answer([order(), order({ address: '' })]) });
  await shop.browser.post('/orders/read');
  await shop.browser.post('/orders/2/drop', { st: 'today' }); // 손님이 전화로 부산 것을 취소했다
  await shop.hook({ MessageId: 'v7c2', From: FROM, Body: '입금했어요' });
  await shop.browser.post('/orders/read');
  const page = await text(await shop.browser.get('/orders'));
  const card = cardOf(page, '뺀 주문과 비슷함');
  assert.ok(card, page.slice(0, 300));
  assert.ok(card.includes('한쪽 주소가 비어 있어서 같은 곳으로 가는 주문인지는 몰라요'), card);
  assert.ok(card.includes('같은 주문인지 먼저 봐 주세요') && card.includes('같은 주문이고 취소라서 뺀 것이면 이 줄도 빼 주세요'), card);
  assert.equal(card.includes('주소가 비슷해요'), false);
  assert.ok(card.includes('뺀 주문 보기: 갈치 2 · 김영희 · 주소 없음'), card);
});
