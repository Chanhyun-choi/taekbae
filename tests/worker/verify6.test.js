// 12-14 여섯 번째 검증(다섯 번째 검증을 반영한 수정을 다른 에이전트 둘이 본 것)에서 찾은 것의 재현 시험 (서버 쪽).
// 맞춰 보기(업체의 받은 문자 목록과 견주기)가 빠진 문자가 있는데 "빠진 문자 없음"이라고 적던 길과, 주문 카드의 안내 글이다.
// 지어낸 손님과 가짜 AI, 가짜 업체만 쓴다. 진짜 AI와 통신 업체에는 닿지 않는다.
// 고치기 전에는 실패했다. 제목은 고친 뒤의 기대다. 규칙 쪽 재현은 tests/verify6.test.js에 있다.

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
// 업체 목록의 문자 한 건 (문서의 모양. 번호는 지어낸 것)
const item = (shop, i, at, over = {}) => ({ messageId: `s6-${i}`, status: 'received', type: 'sms', subject: '', to: '07000000001', from: `0100000${String(2000 + (i % 7000))}`,
  body: `목록의 문자 ${i}`, numMedia: 0, mediaUrl: [], direction: 'inbound', accountId: shop.accountId, dateCreated: new Date(at).toISOString(), ...over });
// 가짜 업체: 목록을 쪽으로 나눠 준다. total은 meta.total에 실을 값('len'이면 전체 건수), pageOf는 업체가 쪽 번호를 세는 방식이다.
function serve(list, { total = 'len', pageOf = (p) => p } = {}) {
  server.outHandler = async (url) => {
    const u = new URL(url);
    const page = pageOf(Number(u.searchParams.get('page'))), size = Number(u.searchParams.get('pageSize'));
    return Response.json({ data: list.slice(page * size, (page + 1) * size), meta: { page, pageSize: size, total: total === 'len' ? list.length : total } });
  };
}
// 문자함 맨 위의 알림 (없으면 빈 글자)
const banner = async (shop) => { const top = (await text(await shop.browser.get('/'))).split('<nav class="days">')[0]; const m = /<p class="notice">([\s\S]*?)<\/p>/.exec(top); return m ? strip(m[1]) : ''; };

/* ---------- 맞춰 보기 ---------- */

test('맞춰 보기 1. 업체 목록의 받은 쪽 칸이 inbound가 아닌 다른 말(incoming, MO, received)이어도 빠진 문자를 채운다', opts, async () => {
  for (const d of ['incoming', 'MO', 'received', 'Inbound ']) {
    const shop = await server.makeShop();
    const now = Date.now();
    serve(Array.from({ length: 3 }, (_, i) => item(shop, i, now - i * MIN, { direction: d })));
    const res = await reconcile(server.env, await shopRow(shop), now);
    assert.equal(res.added, 3, `${d}: ${res.note}`);
    assert.match(res.note, /^빠진 문자 3건을 채움/, d);
  }
});

test('맞춰 보기 2. 받은 쪽인지 알 수 없는 말이 오면 쌓지 않고 "빠진 문자 없음"이라고도 적지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  serve([item(shop, 1, now - MIN, { direction: 'xyz' }), item(shop, 2, now - 2 * MIN, { direction: 'outbound' })]);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 0);
  assert.match(res.note, /알아보지 못한 문자 1건/, res.note);
  assert.doesNotMatch(res.note, /빠진 문자 없음/);
  assert.match(await banner(shop), /알아보지 못한 문자가 있어요/);
});

test('맞춰 보기 3. 업체가 알려 준 전체 건수가 비었거나 0이거나 한 쪽의 건수로 와도 끝까지 넘겨 본다', opts, async () => {
  for (const total of [null, '', 0, 100, '100']) {
    const shop = await server.makeShop();
    const now = Date.now();
    serve(Array.from({ length: 250 }, (_, i) => item(shop, i, now - i * 10 * MIN)), { total });
    const res = await reconcile(server.env, await shopRow(shop), now);
    assert.equal(res.added, 250, `${JSON.stringify(total)}: ${res.note}`);
  }
});

test('맞춰 보기 4. 업체가 쪽 번호를 무시해서 같은 문자만 다시 나오면 끝까지 보지 못했다고 적고 알린다. 쪽을 1부터 세면 한 번 더 넘겨 끝까지 본다', opts, async () => {
  // 쪽 번호를 무시하는 업체: 늘 첫 쪽만 준다
  {
    const shop = await server.makeShop();
    const now = Date.now();
    serve(Array.from({ length: 250 }, (_, i) => item(shop, i, now - i * 10 * MIN)), { pageOf: () => 0 });
    const res = await reconcile(server.env, await shopRow(shop), now);
    assert.equal(res.added, 100);
    assert.match(res.note, /쪽을 넘겨 보지 못해/, res.note);
    assert.doesNotMatch(res.note, /빠진 문자 없음/);
    assert.match(await banner(shop), /끝까지 넘겨 보지 못했어요/);
  }
  // 쪽을 1부터 세는 업체: 0쪽과 1쪽이 같은 첫 쪽이다. 한 번은 넘겨 보고(12-14 여덟 번째 검증) 끝까지 채운다
  {
    const shop = await server.makeShop();
    const now = Date.now();
    serve(Array.from({ length: 250 }, (_, i) => item(shop, i, now - i * 10 * MIN)), { pageOf: (p) => Math.max(0, p - 1) });
    const res = await reconcile(server.env, await shopRow(shop), now);
    assert.equal(res.added, 250, res.note);
    assert.doesNotMatch(res.note, /쪽을 넘겨 보지 못해/, res.note);
  }
});

test('맞춰 보기 5. 쪼개진 조각의 시각이 1초 거꾸로 적혀 와도 최신 것부터 오는 목록으로 보고, 오래된 문자에서 끝낸다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 1000 }, (_, i) => item(shop, i, i < 200 ? now - i * 20 * MIN : now - 4 * DAY - i * 10 * MIN));
  list[11].dateCreated = new Date(Date.parse(list[10].dateCreated) + 1000).toISOString();
  serve(list);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 200);
  assert.doesNotMatch(res.note, /끝까지 보지 못함/, res.note);
  assert.doesNotMatch(await banner(shop), /빠진 문자가 있을 수 있어요/);
});

test('맞춰 보기 6. 시각이 마이크로초(16자리 숫자)로 오면 밀리초로 바꿔 쌓고, 한참 뒤의 시각은 알아보지 못한 문자로 센다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  serve([item(shop, 1, 0, { dateCreated: (now - MIN) * 1000 }), item(shop, 2, now + DAY)]);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 1, res.note);
  const at = (await shop.stored())[0].at;
  assert.ok(Math.abs(at - (now - MIN)) < 2000, `쌓인 시각 ${at}`);
  assert.match(res.note, /알아보지 못한 문자 1건/);
});

test('맞춰 보기 7. 까닭이 여럿이면 문자함 맨 위 알림이 모두 말한다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  // 업체가 쪽 번호를 무시하고(같은 쪽만 나옴), 그 쪽에 알아보지 못한 문자가 하나 있다
  const list = Array.from({ length: 100 }, (_, i) => item(shop, i, now - i * 10 * MIN));
  list[5].direction = 'xyz';
  serve(list, { pageOf: () => 0 });
  await reconcile(server.env, await shopRow(shop), now);
  const top = await banner(shop);
  assert.match(top, /끝까지 넘겨 보지 못했어요/, top);
  assert.match(top, /알아보지 못한 문자가 있어요/, top);
  assert.match(top, /빠진 문자가 있을 수 있어요/);
});

/* ---------- 주문 카드의 안내 글 ---------- */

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
const FROM = '+821000000611';
const KEY = '01000000611';
const full = { name: '김영희', phone: '010-0000-0611', address: '서울시 가나구 다라로 12 301호' };

test('카드 1. 손으로 넣었다 뺀 주문과 짝지어진 새 줄은, 품목이 다르면 그렇다고 말하고 다른 주문이면 남기라고 한다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'k6a1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: new Error('거절') });
  await shop.browser.post('/orders/read');
  const hidden = fieldsIn((await text(await shop.browser.get(`/orders/new?from=${KEY}`))).split('action="/orders/new"')[1]);
  await shop.browser.post('/orders/new', { ...hidden, finish: 'done', items: '갈치 2', ...full });
  await shop.browser.post('/orders/1/drop'); // 손님이 전화로 취소했다
  await shop.hook({ MessageId: 'k6a2', From: FROM, Body: '고등어 3도 보내주세요' });
  aiBy({ [KEY]: answer([order(), order({ items: '고등어 3' })]) });
  await shop.browser.post('/orders/read');
  const page = await text(await shop.browser.get('/orders'));
  const other = cardOf(page, '<p class="items">고등어 3 ');
  assert.ok(other.includes('품목이 달라요') && other.includes('다른 주문이거나, 같은 주문이 두 줄로 읽혀서 하나를 뺀 것이면 &#39;새 주문이에요&#39;를 눌러 남겨 주세요'), other);
  const same = cardOf(page, '<p class="items">갈치 2 ');
  assert.ok(same.includes('같은 주문이고 취소라서 뺀 것이면 이 줄도 빼 주세요'), same);
  assert.equal(same.includes('품목이 달라요'), false);
});

test('카드 2. 옛 화면의 단추가 막혔을 때 무엇이 바뀌었을 수 있는지 알린다', opts, async () => {
  const shop = await server.makeShop();
  const moved = strip(await text(await shop.browser.get('/orders?n=moved')));
  assert.ok(moved.includes('그사이 다른 기기에서 이 주문을 바꿨어요(고치기, 빼기, 되살리기, 보류, 오늘 보내기 같은 것)'), moved.slice(0, 300));
  const again = strip(await text(await shop.browser.get('/orders?n=readagain')));
  assert.ok(again.includes('그사이 이 손님의 문자를 다시 읽어 보았어요'), again.slice(0, 300));
});

// 일부러 망가뜨리기를 가르다 찾았다 (12-14). 줄의 단추(보류, 빼기, 되살리기, 오늘 보내기)에만 화면의 줄 상태가 실려서,
// 다른 기기에서 뺀 줄을 옛 화면의 '빈칸 저장'이나 고치기 화면에서 고칠 수 있었다. "저장했어요"가 나와 사장은 그 주문이 나갈 줄로 알았다.
test('카드 3. 다른 기기에서 뺀 줄은 옛 화면의 "빈칸 저장"과 고치기 화면으로 고치지 않고 다시 보게 알린다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'k6c1', From: FROM, Body: '갈치 2 김영희 주소는 나중에 보낼게요' });
  aiBy({ [KEY]: answer([order({ address: '' })]) });
  await shop.browser.post('/orders/read');
  const card = (await text(await shop.browser.get('/orders'))).split('id="r1"')[1].split('</article>')[0];
  const fill = fieldsIn(card.split('class="form fillin">')[1]);
  assert.deepEqual(fill, { only: 'blank', st: 'today' });
  const edit = fieldsIn((await text(await shop.browser.get('/orders/1/edit'))).split('action="/orders/1/edit"')[1]);
  assert.equal(edit.st, 'today');
  await shop.browser.post('/orders/1/drop', { st: 'today' }); // 폰에서: 손님이 전화로 취소했다
  // PC의 옛 화면에서 빈칸을 채우거나 고치기 화면에서 저장했다
  for (const [path, form] of [['/orders/1/edit', { ...fill, address: full.address }], ['/orders/1/edit', { ...edit, items: '갈치 2', address: full.address }]]) {
    const res = await shop.browser.post(path, form);
    assert.match(res.headers.get('location') || '', /n=moved/);
  }
  let row = (await server.rawDb.prepare('SELECT status, data FROM orders WHERE shop_id = ? AND id = 1').bind(shop.id).first());
  assert.deepEqual([row.status, JSON.parse(row.data).address], ['drop', '']);
  // 되살린 뒤의 화면에서는 저장된다
  await shop.browser.post('/orders/1/restore', { st: 'drop' });
  const res = await shop.browser.post('/orders/1/edit', { ...fill, address: full.address });
  assert.doesNotMatch(res.headers.get('location') || '', /n=moved/);
  row = (await server.rawDb.prepare('SELECT status, data FROM orders WHERE shop_id = ? AND id = 1').bind(shop.id).first());
  assert.equal(JSON.parse(row.data).address, full.address);
});
