// 두 번째 검증(12-14, 주문 흐름을 고친 뒤 다른 에이전트가 다시 본 것)에서 나온 지적의 서버(화면과 요청) 쪽 시험.
// 지킬 것:
//   읽어 둔 주문이 있는 손님의 새 문자를 AI가 읽지 않고 넘기면, 그 주문이 표시 없이 나가지 않는다
//   뺀 주문의 손님이 다시 보내 달라고 했을 때 주문이 말없이 빠지지 않는다
//   손으로 넣은 주문과 AI가 읽은 주문이 표시 없이 둘 다 나가지 않는다
//   '봤어요'를 누르지 않은 알림이 그 손님의 새 문자 때문에 사라지지 않는다
//   화면을 연 뒤에 온 문자를 본 것으로 치지 않는다 (넣는 화면, 줄의 '새 문자' 표시, 빈칸 저장)
// AI는 가짜가 답한다. 진짜 AI에는 닿지 않는다. 규칙 쪽 시험은 tests/verify.test.js의 아래쪽에 있다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { tick, purge } from '../../src/worker/jobs.js';
import { readPending } from '../../src/worker/reader.js';
import { dayOf, addDays } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

/* ---------- 시험 도구 ---------- */

const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
// 손님 이름표별로 답을 정해 둔다. 값이 Error면 그 손님의 읽기는 실패한다.
function aiBy(map) {
  server.aiCalls.length = 0;
  server.ai = async (payload, thread) => {
    const a = typeof map === 'function' ? map(thread) : map[thread.key];
    if (a instanceof Error) throw a;
    return a || answer([]);
  };
}
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const cardOf = (page, text) => cards(page).find((c) => c.includes(text)) || '';
const section = (page, id) => (page.split(`id="${id}"`)[1] || '').split(/<section|<details class="fold"/)[0];
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
// 폼 하나에 실린 값들 (숨긴 칸 포함)
const fieldsIn = (form) => Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
// 줄 카드의 표시 확인 단추에 실린 값
const markFields = (card, mark) => {
  const form = card.split('<form ').find((f) => f.includes('/ok"') && f.includes(`name="mark" value="${mark}"`));
  return form ? fieldsIn(form) : null;
};
const text = async (res) => res.text();
const loc = (res) => res.headers.get('Location');
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ ...r, data: JSON.parse(r.data) }));
const exportsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM exports WHERE shop_id = ? ORDER BY close_no').bind(shop.id).all()).results;
const linesOf = async (shop) => (await exportsOf(shop)).map((e) => JSON.parse(e.lines || '[]').map((l) => l[0]));
const readsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM reads WHERE shop_id = ? ORDER BY thread_key').bind(shop.id).all()).results;
// 시험이 끝나면 시계를 되돌린다
async function withClock(fn) {
  const real = Date.now;
  try { await fn((ms) => { const was = Date.now; Date.now = () => was() + ms; }); } finally { Date.now = real; }
}
const DAY = 86400000;

async function shopWith(messages, answers) {
  const shop = await server.makeShop();
  for (const m of messages) await shop.hook(m);
  aiBy(answers);
  assert.equal((await shop.browser.post('/orders/read')).status, 303);
  shop.page = async () => text(await shop.browser.get('/orders'));
  shop.close = async () => shop.browser.post('/orders/close', closeForm(await shop.page()));
  return shop;
}
const A = { MessageId: 'wa1', From: '+821000000101', Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' };
const B = { MessageId: 'wb1', From: '+821000000102', Body: '전복 1키로 박철수 부산시 마바구 사아로 7' };
const Q = { MessageId: 'wq1', From: '+821000000103', Body: '어제 받은 꽃게가 녹아서 왔어요 전화 주세요' };
const keyA = '01000000101', keyB = '01000000102', keyQ = '01000000103';
const orderB = order({ recipient_name: '박철수', address: '부산시 마바구 사아로 7', items: '전복 1' });
const full = { name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12 301호' };

/* ---------- 넘긴 문자와 예전 주문 ---------- */

test('읽어 둔 주문이 있는 손님의 취소 문자를 읽지 못해 넘기면, 그 주문에 "새 문자 확인 필요"가 붙어 파일이 막힌다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  await shop.hook({ MessageId: 'wa2', From: A.From, Body: '죄송한데 주문 취소할게요' });
  aiBy({ [keyA]: new Error('거절') });
  await shop.browser.post('/orders/read');
  // 넘기면 예전 줄로 보낸다. "주문이 없다고 읽은 문자에서 다시 볼 수 있어요"라고 하지 않는다 (거기에는 없다).
  const res = await shop.pressThread('skip', keyA);
  assert.equal(loc(res), '/orders?n=skippedrow#r1');
  let page = await text(await shop.browser.get('/orders?n=skippedrow'));
  assert.ok(page.includes('이 손님에게는 먼저 읽어 둔 주문이 있어요') && page.includes('이대로 보내요'));
  assert.ok((await orderRows(shop))[0].data.marks.includes('new_unread'));
  // 그 줄은 확인할 주문에 있고, 손님 문자가 펼쳐져 취소 문자가 바로 보인다
  const card = cardOf(section(page, 'fix'), 'id="r1"') || cardOf(page, '새 문자 확인 필요');
  assert.ok(card.includes('새 문자 확인 필요') && card.includes('AI가 읽지 않고 넘긴 문자예요'));
  assert.ok(card.includes('<details class="src" open>') && card.includes('주문 취소할게요'));
  assert.equal(page.includes('name="seen"'), false, '사람이 확인하기 전에는 파일을 만들 수 없다');
  assert.equal(loc(await shop.browser.post('/orders/close', { at: '0', seen: 'x' })), '/orders?b=changed');
  assert.equal((await exportsOf(shop)).length, 0);
  // 취소가 맞으면 뺀다. 그대로 보낼 주문이면 '이대로 보내요'를 누른다.
  const ok = markFields(card, 'new_unread');
  assert.ok(ok && ok.sig, '표시 단추에 이 줄이 본 문자의 이름표가 실린다');
  assert.equal(loc(await shop.browser.post('/orders/1/ok', ok)), '/orders?c=1#close');
  assert.match(loc(await shop.close()), /^\/orders\/done\//);
  assert.deepEqual(await linesOf(shop), [['갈치 2']]);
});

test('아직 안 읽은 새 문자를 "주문이 없는 문자예요"로 넘겨도 같다. 맡아 둔 주문에는 노란 "새 문자 있음"이 붙는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  await shop.hook({ MessageId: 'wa2', From: A.From, Body: '죄송한데 주문 취소할게요' });
  const first = strip(section(await shop.page(), 'first'));
  assert.ok(first.includes('안 읽은 문자 직접 보기') && first.includes('주문이 없는 문자예요'));
  assert.equal(loc(await shop.pressThread('skip', keyA)), '/orders?n=skippedrow#r1');
  assert.equal((await shop.page()).includes('name="seen"'), false);
  await shop.browser.post('/orders/1/drop');
  assert.deepEqual((await orderRows(shop)).map((r) => r.status), ['drop']);

  // 맡아 둔 주문: 다음 날 온 취소 문자를 읽지 못해 넘긴다
  await withClock(async (forward) => {
    const ship = addDays(dayOf(Date.now()), 2);
    const held = await shopWith([A, B], { [keyA]: answer([order({ ship_date: ship })]), [keyB]: answer([orderB]) });
    assert.match(loc(await held.close()), /^\/orders\/done\//);
    forward(DAY);
    await held.hook({ MessageId: 'wa2', From: A.From, Body: '죄송한데 주문 취소할게요' });
    aiBy({ [keyA]: new Error('거절') });
    await held.browser.post('/orders/read');
    // 맡아 둔 줄뿐이라 이 문자는 '주문이 없다고 읽은 문자'에 남는다. 알림 글이 맞다.
    assert.equal(loc(await held.pressThread('skip', keyA)), '/orders?n=skipped');
    const row = (await orderRows(held)).find((r) => r.data.name === '김영희');
    assert.ok(row.data.marks.includes('new_msg') && !row.data.marks.includes('new_unread'));
    const page = await held.page();
    assert.ok(cardOf(page, '김영희').includes('이 손님의 새 문자 있음'));
    // 맡아 둔 주문이어도 손님 문자가 펼쳐져 있어 새 문자가 바로 보인다
    assert.ok(cardOf(page, '김영희').includes('<details class="src" open>') && cardOf(page, '김영희').includes('주문 취소할게요'));
    assert.ok(section(page, 'noorder').includes('주문 취소할게요'));
  });
});

test('읽어 둔 주문을 바꿔 달라는 문자를 보면서 손으로 넣고 "저장하고 끝내기"를 누르면, 옛 주문을 확인하게 한다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  await shop.hook({ MessageId: 'wa2', From: A.From, Body: '갈치 말고 고등어 3으로 바꿔 주세요' });
  aiBy({ [keyA]: new Error('거절') });
  await shop.browser.post('/orders/read');
  const form = await text(await shop.browser.get(`/orders/new?from=${keyA}`));
  const hidden = fieldsIn(form.split('action="/orders/new"')[1]);
  assert.equal(hidden.sig, 'wa1,wa2', '넣는 화면이 보여 준 문자의 이름표가 실린다');
  const res = await shop.browser.post('/orders/new', { ...hidden, finish: 'done', items: '고등어 3', ...full });
  assert.equal(loc(res), '/orders?n=addeddonerow#r1');
  const page = await text(await shop.browser.get('/orders?n=addeddonerow'));
  assert.ok(page.includes('방금 넣은 주문과 겹치지 않는지'));
  const rows = await orderRows(shop);
  assert.deepEqual(rows.map((r) => [r.data.items, r.data.marks.includes('new_unread')]), [['갈치 2', true], ['고등어 3', false]]);
  assert.equal(page.includes('name="seen"'), false);
  // 바뀐 주문이므로 옛 줄을 뺀다
  await shop.browser.post('/orders/1/drop');
  assert.match(loc(await shop.close()), /^\/orders\/done\//);
  assert.deepEqual(await linesOf(shop), [['고등어 3']]);
});

/* ---------- 뺀 주문 ---------- */

test('뺀 주문의 손님이 "그냥 보내주세요"라고 다시 보내면, 똑같이 읽혀도 "뺀 주문과 비슷함"으로 다시 나와 사람이 고른다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  const idA = (await orderRows(shop)).find((r) => r.data.name === '김영희').id;
  await shop.browser.post(`/orders/${idA}/drop`);
  await shop.hook({ MessageId: 'wa2', From: A.From, Body: '아까 전화로 취소한다고 했는데 그냥 보내주세요' });
  aiBy({ [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  await shop.browser.post('/orders/read');
  const rows = await orderRows(shop);
  assert.equal(rows.length, 3, '새 줄이 생긴다 (뺀 줄은 그대로 있다)');
  const back = rows.find((r) => r.data.name === '김영희' && r.status !== 'drop');
  assert.deepEqual([back.data.marks.includes('maybe_dropped'), back.data.droppedOf], [true, idA]);
  let page = await shop.page();
  // 새 문자가 접힌 칸 밖에서 바로 보인다: 확인할 주문의 카드에 손님 문자가 펼쳐져 있다
  const card = cardOf(section(page, 'fix'), '뺀 주문과 비슷함');
  assert.ok(card.includes('<details class="src" open>') && card.includes('그냥 보내주세요'));
  assert.ok(card.includes('새 주문이에요') && card.includes('손님이 다시 보내 달라고 했으면'));
  assert.equal(page.includes('name="seen"'), false, '사람이 고르기 전에는 파일을 만들 수 없다');
  await shop.browser.post(`/orders/${back.id}/ok`, { mark: 'maybe_dropped' });
  assert.match(loc(await shop.close()), /^\/orders\/done\//);
  assert.deepEqual((await linesOf(shop))[0].sort(), ['갈치 2', '전복 1'], '보내 달라던 주문이 빠지지 않는다');
});

test('"뺀 주문과 비슷함"이 붙은 맡아 둔 주문은, 뺀 줄이 보관 기간 뒤 지워져도 출고일에 표시 없이 나가지 않는다', opts, async () => {
  await withClock(async (forward) => {
    const ship = addDays(dayOf(Date.now()), 10);
    const shop = await shopWith([A, B], { [keyA]: answer([order({ ship_date: ship })]), [keyB]: answer([orderB]) });
    const idA = (await orderRows(shop)).find((r) => r.data.name === '김영희').id;
    await shop.browser.post(`/orders/${idA}/drop`);
    await shop.hook({ MessageId: 'wa2', From: A.From, Body: '입금했어요' });
    aiBy({ [keyA]: answer([order({ ship_date: ship, items: '갈치 2마리' })]) });
    await shop.browser.post('/orders/read');
    assert.ok((await orderRows(shop)).find((r) => r.data.items === '갈치 2마리').data.marks.includes('maybe_dropped'));
    assert.match(loc(await shop.close()), /^\/orders\/done\//); // 맡아 둔 줄의 표시는 오늘 마감을 막지 않는다
    forward(8 * DAY + 3600000);
    await purge(server.env, Date.now()); // 뺀 줄이 keep_days(7일) 뒤 지워진다
    assert.equal((await orderRows(shop)).some((r) => r.id === idA), false);
    forward(2 * DAY); // 출고일
    await shop.page(); // 올라온 것을 한 번 본다
    const page = await shop.page();
    const row = (await orderRows(shop)).find((r) => r.data.items === '갈치 2마리');
    assert.ok(row.data.marks.includes('maybe_dropped'), '표시는 사람이 누를 때까지 남는다');
    assert.ok(section(page, 'fix').includes('갈치 2마리'), '확인할 주문에 있다');
    assert.equal(page.includes('name="seen"'), false);
    // 뺀 줄이 없어도 카드가 깨지지 않고 까닭이 보인다
    assert.ok(cardOf(page, '갈치 2마리').includes('빼 둔 주문과 손님, 품목이 비슷해요'));
  });
});

/* ---------- 손으로 넣은 주문과 AI가 읽은 주문 ---------- */

test('손으로 넣고 끝낸 손님이 새 문자를 보내 AI가 통째로 다시 읽으면, 품목 글자가 달라도 겹침 표시가 붙어 파일이 막힌다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ ...A, Body: '새우 2키로 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({});
  const form = await text(await shop.browser.get(`/orders/new?from=${keyA}`));
  const hidden = fieldsIn(form.split('action="/orders/new"')[1]);
  assert.equal(loc(await shop.browser.post('/orders/new', { ...hidden, finish: 'done', items: '대하 2', ...full })), '/orders?n=addeddone#r1');
  await shop.hook({ MessageId: 'wa2', From: A.From, Body: '입금했어요' });
  aiBy({ [keyA]: answer([order({ items: '새우 2' })]) });
  await tick(server.env, Date.now() + 10 * 60000);
  const rows = await orderRows(shop);
  assert.deepEqual(rows.map((r) => [r.data.items, r.data.source]), [['대하 2', 'manual'], ['새우 2', 'ai']]);
  assert.deepEqual([rows[1].data.marks.includes('maybe_same'), rows[1].data.maybeOf], [true, 1]);
  assert.ok(rows[0].data.marks.includes('new_msg'));
  const page = await text(await shop.browser.get('/orders'));
  const card = cardOf(page, '새우 2');
  assert.ok(card.includes('이미 받아 둔 주문일 수 있음') && card.includes('손으로 넣어 둔 주문이 있어요') && card.includes('비슷한 주문 보기: 대하 2'));
  assert.equal(page.includes('name="seen"'), false);
  // 같은 주문이라 AI가 읽은 쪽을 뺀다
  await shop.browser.post('/orders/2/drop');
  const again = await text(await shop.browser.get('/orders'));
  assert.match(loc(await shop.browser.post('/orders/close', closeForm(again))), /^\/orders\/done\//);
  assert.deepEqual(await linesOf(shop), [['대하 2']]);
});

test('읽지 못하던 문자를 보면서 적는 사이에 AI가 읽어 냈으면, 손으로 넣은 줄에 겹침 표시가 붙는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: new Error('잠깐 멈춤') });
  const form = await text(await shop.browser.get(`/orders/new?from=${keyA}`));
  const hidden = fieldsIn(form.split('action="/orders/new"')[1]);
  assert.ok(hidden.tag, '읽지 못한 문자로 보여 준 화면이다');
  // 그사이 예약 실행이 다시 읽어 냈다. 품목은 다르게 적혔다.
  aiBy({ [keyA]: answer([order({ items: '은갈치 2' })]) });
  await readPending(server.env, shop.id, Date.now(), {});
  const res = await shop.browser.post('/orders/new', { ...hidden, finish: 'done', items: '칼치 2', ...full });
  // 넣은 줄에 빨간 겹침 표시가 붙었다고 알린다 (12-14 네 번째 검증 뒤)
  assert.equal(loc(res), '/orders?n=addedtwin#r2');
  const rows = await orderRows(shop);
  assert.deepEqual(rows.map((r) => [r.data.items, r.data.marks.includes('maybe_same'), r.data.maybeOf || 0]), [['은갈치 2', false, 0], ['칼치 2', true, 1]]);
  const page = await shop.page();
  assert.ok(cardOf(page, '칼치 2').includes('이 주문을 적는 사이에 AI가 같은 문자를 읽어 주문을 만들어 두었어요'));
  assert.equal(page.includes('name="seen"'), false);
});

/* ---------- 화면을 연 뒤에 온 문자 ---------- */

test('넣는 화면을 연 뒤에 온 문자는 본 것으로 치지 않는다. 새 문자가 왔다고 알리고, 그 손님은 AI가 읽는다', opts, async () => {
  const shop = await shopWith([B], { [keyB]: answer([]) }); // 주문이 없다고 읽힌 문자를 보면서 넣는다
  const form = await text(await shop.browser.get(`/orders/new?from=${keyB}`));
  const hidden = fieldsIn(form.split('action="/orders/new"')[1]);
  assert.deepEqual([hidden.key, hidden.sig], [keyB, 'wb1']);
  await shop.hook({ MessageId: 'wb2', From: B.From, Body: '아 죄송해요 취소할게요' });
  aiBy({ [keyB]: answer([], { attention: '취소한다고 해요' }) });
  const res = await shop.browser.post('/orders/new', { ...hidden, items: '전복 1', name: '박철수', phone: '010-0000-0102', address: '부산시 마바구 사아로 7' });
  assert.equal(loc(res), `/orders?n=addednew#t${keyB}`);
  assert.ok((await text(await shop.browser.get('/orders?n=addednew'))).includes('그사이 이 손님의 새 문자가 와서'));
  assert.equal((await orderRows(shop))[0].data.seenSig, 'wb1', '화면이 보여 준 문자까지만 본 것으로 적는다');
  // '지금 읽기'가 이 손님을 건너뛰지 않는다. 읽힌 뒤에는 줄에 새 문자 표시가 붙고 취소 알림이 뜬다.
  await shop.browser.post('/orders/read');
  assert.deepEqual(server.aiCalls.map((c) => c.key), [keyB]);
  const row = (await orderRows(shop))[0];
  assert.ok(row.data.marks.includes('new_msg'));
  const page = await shop.page();
  assert.ok(section(page, 'first').includes('취소한다고 해요'));
});

test('줄의 "새 문자 있음 - 봤어요"는 화면이 보여 준 문자까지만 본 것으로 친다', opts, async () => {
  await withClock(async (forward) => {
    const ship = addDays(dayOf(Date.now()), 3);
    const shop = await shopWith([A, B], { [keyA]: answer([order({ ship_date: ship })]), [keyB]: answer([orderB]) });
    await shop.close();
    forward(DAY);
    await shop.hook({ MessageId: 'wa2', From: A.From, Body: '입금했어요' });
    aiBy({ [keyA]: answer([]) });
    await shop.browser.post('/orders/read');
    const old = markFields(cardOf(await shop.page(), '갈치 2'), 'new_msg'); // 사장이 연 화면의 단추
    assert.deepEqual(Object.keys(old), ['mark', 'st', 'sig']);
    // 그사이 취소 문자가 오고 예약 실행이 읽었다 (AI가 알림 없이 주문 없음으로 읽은 경우)
    await shop.hook({ MessageId: 'wa3', From: A.From, Body: '죄송해요 취소할게요' });
    aiBy({ [keyA]: answer([]) });
    await tick(server.env, Date.now() + 10 * 60000);
    const id = (await orderRows(shop)).find((r) => r.data.name === '김영희').id;
    assert.equal(loc(await shop.browser.post(`/orders/${id}/ok`, old)), `/orders?n=newmsg#r${id}`);
    assert.ok((await orderRows(shop)).find((r) => r.id === id).data.marks.includes('new_msg'), '보지 않은 취소 문자의 표시는 남는다');
    // 다시 연 화면의 단추로는 지워진다
    const now = markFields(cardOf(await shop.page(), '갈치 2'), 'new_msg');
    assert.notEqual(now.sig, old.sig);
    await shop.browser.post(`/orders/${id}/ok`, now);
    assert.equal((await orderRows(shop)).find((r) => r.id === id).data.marks.includes('new_msg'), false);
  });
});

test('"새 문자 확인 필요 - 이대로 보내요"도 화면이 보여 준 문자까지만 본 것으로 친다 (그사이 다른 기기에서 새 문자를 넘겼을 때)', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  await shop.hook({ MessageId: 'wa2', From: A.From, Body: '입금했어요' });
  assert.equal(loc(await shop.pressThread('skip', keyA)), '/orders?n=skippedrow#r1');
  const old = markFields(cardOf(await shop.page(), '갈치 2'), 'new_unread'); // 사장이 연 화면의 단추
  // 그사이 취소 문자가 오고, 다른 기기에서 그 문자를 넘겼다
  await shop.hook({ MessageId: 'wa3', From: A.From, Body: '죄송해요 취소할게요' });
  assert.equal(loc(await shop.pressThread('skip', keyA)), '/orders?n=skippedrow#r1');
  assert.equal(loc(await shop.browser.post('/orders/1/ok', old)), '/orders?n=newmsg#r1');
  assert.ok((await orderRows(shop))[0].data.marks.includes('new_unread'), '보지 않은 취소 문자의 표시는 남는다');
  // 다시 연 화면의 단추로는 지워진다
  const now = markFields(cardOf(await shop.page(), '갈치 2'), 'new_unread');
  assert.notEqual(now.sig, old.sig);
  assert.equal(loc(await shop.browser.post('/orders/1/ok', now)), '/orders?c=1#close');
});

test('"빈칸 저장"은 비어 있는 칸에 적은 것만 받는다. 다른 기기에서 채운 칸을 덮어쓰지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order({ recipient_name: '', address: '' })]) });
  // 다른 기기에서 주소를 채웠다
  await shop.browser.post('/orders/1/edit', { only: 'blank', address: '서울시 가나구 다라로 12 301호' });
  // 옛 화면: 이름만 적고 주소 칸은 빈 채로 저장한다
  assert.equal(loc(await shop.browser.post('/orders/1/edit', { only: 'blank', name: '김영희', address: '' })), '/orders?n=saved&c=1#close');
  let row = (await orderRows(shop))[0].data;
  assert.deepEqual([row.name, row.address], ['김영희', '서울시 가나구 다라로 12 301호']);
  // 옛 화면에서 이미 채워진 칸에 다른 값을 적어 보내도 바꾸지 않는다. 고치려면 '고치기'로 간다.
  assert.equal(loc(await shop.browser.post('/orders/1/edit', { only: 'blank', address: '부산시 마바구 사아로 7' })), '/orders?n=nofill#r1');
  row = (await orderRows(shop))[0].data;
  assert.equal(row.address, '서울시 가나구 다라로 12 301호');
  // 아무것도 적지 않고 누르면 "저장했어요"라고 하지 않는다
  const blank = await shopWith([A], { [keyA]: answer([order({ recipient_name: '', address: '' })]) });
  assert.equal(loc(await blank.browser.post('/orders/1/edit', { only: 'blank', name: '', address: '' })), '/orders?n=nofill#r1');
  assert.ok((await text(await blank.browser.get('/orders?n=nofill'))).includes('아무것도 바꾸지 않았어요'));
  assert.equal((await orderRows(blank))[0].data.touched, false, '손댄 줄로 치지 않는다');
});

/* ---------- 이어 가는 알림 ---------- */

test('"봤어요"를 누르지 않은 알림은 파일을 만들고 그 손님의 새 문자가 와도, 읽힌 뒤에도 남는다', opts, async () => {
  const shop = await shopWith([A, Q], { [keyA]: answer([order()]), [keyQ]: answer([], { attention: '받은 꽃게가 녹았다고 해요' }) });
  assert.match(loc(await shop.close()), /^\/orders\/done\//);
  assert.ok((await shop.page()).includes('꼭 봐 주세요: 받은 꽃게가 녹았다고 해요'));
  // 그 손님의 새 문자가 왔다. 아직 읽지 않았어도 알림이 보인다. 카드는 하나뿐이다.
  await shop.hook({ MessageId: 'wq2', From: Q.From, Body: '대하 1 주문할게요 최민수 대구시 자차구 카타로 3' });
  let page = await shop.page();
  assert.ok(page.includes('지난 문자에서 꼭 봐 주세요: 받은 꽃게가 녹았다고 해요'), '새 문자가 와도 알림이 사라지지 않는다');
  assert.equal(page.split(`id="t${keyQ}"`).length - 1, 1);
  assert.ok(cardOf(page, '지난 문자에서 꼭 봐 주세요').includes('꽃게가 녹아서 왔어요'), '지난 문자도 같이 보인다');
  // 읽힌 뒤에도 남는다 (옛 문자는 [이전]이라 AI가 다시 알리지 않는다)
  aiBy({ [keyQ]: answer([order({ recipient_name: '최민수', address: '대구시 자차구 카타로 3', items: '대하 1' })]) });
  await shop.browser.post('/orders/read');
  page = await shop.page();
  const card = cardOf(section(page, 'first'), '지난 문자에서 꼭 봐 주세요');
  assert.ok(card.includes('받은 꽃게가 녹았다고 해요') && card.includes('봤어요') && card.includes('꽃게가 녹아서 왔어요'));
  assert.equal(page.split(`id="t${keyQ}"`).length - 1, 1);
  assert.equal((await readsOf(shop)).find((r) => r.thread_key === keyQ).carry, '받은 꽃게가 녹았다고 해요');
  assert.ok(page.includes('사장님이 봐야 할 문자 1건'));
  // 파일을 한 번 더 만들어도 남는다
  assert.match(loc(await shop.close()), /^\/orders\/done\//);
  assert.ok((await shop.page()).includes('받은 꽃게가 녹았다고 해요'));
  // '봤어요'를 누르면 거둔다
  assert.match(loc(await shop.pressThread('seen', keyQ)), /^\/orders\?n=seen/);
  assert.equal((await shop.page()).includes('받은 꽃게가 녹았다고 해요'), false);
  const rd = (await readsOf(shop)).find((r) => r.thread_key === keyQ);
  assert.deepEqual([rd.attention, rd.carry], ['', '']);
});

/* ---------- 쓰기 편함 ---------- */

test('"저장하고 하나 더 넣기" 뒤의 폼에는 더 넣지 않고 끝내는 "다 넣었어요" 단추가 있다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: new Error('거절') });
  const form = await text(await shop.browser.get(`/orders/new?from=${keyA}`));
  assert.equal(form.includes('action="/orders/thread/skip"'), false, '넣은 주문이 없을 때는 끝내는 단추가 없다');
  const hidden = fieldsIn(form.split('action="/orders/new"')[1]);
  // 읽기 번호를 이어 준다 (12-14 다섯 번째 검증)
  assert.equal(loc(await shop.browser.post('/orders/new', { ...hidden, finish: 'more', items: '갈치 2', ...full })), `/orders/new?from=${keyA}&at=${hidden.readat}`);
  const form2 = await text(await shop.browser.get(`/orders/new?from=${keyA}`));
  assert.ok(form2.includes('이 문자에서 넣은 주문이 1건 있어요') && form2.includes('더 넣을 주문이 없으면'));
  const skip = fieldsIn(form2.split('action="/orders/thread/skip"')[1]);
  assert.deepEqual(Object.keys(skip), ['key', 'tag']);
  assert.equal(loc(await shop.browser.post('/orders/thread/skip', skip)), '/orders?n=skippedhas&c=t');
  assert.equal(section(await shop.page(), 'first').includes(A.Body), false, '문자가 끝났다');
  assert.match(loc(await shop.close()), /^\/orders\/done\//);
  assert.deepEqual(await linesOf(shop), [['갈치 2']]);
});

test('"오늘 보내기"로 출고일을 지우면 "출고일 지정" 표시도 사라진다', opts, async () => {
  const ship = addDays(dayOf(Date.now()), 3);
  const shop = await shopWith([A], { [keyA]: answer([order({ ship_date: ship, ship_note: '목요일 도착' })]) });
  assert.ok(strip(cardOf(await shop.page(), 'id="r1"')).includes('출고일 지정'));
  await shop.browser.post('/orders/1/today');
  const row = (await orderRows(shop))[0];
  assert.deepEqual([row.data.shipDate, row.data.marks.includes('ship_date'), row.status], ['', false, 'today']);
  assert.equal(strip(cardOf(await shop.page(), 'id="r1"')).includes('출고일 지정'), false);
});

test('파일 만들기를 두 번 누른 것으로 보는 것은 바로 앞 화면에서 온 요청뿐이다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  const first = closeForm(await shop.page());
  assert.equal(loc(await shop.browser.post('/orders/close', first)), '/orders/done/1?new=1');
  // 같은 화면의 단추를 또 눌렀다: 방금 만든 결과로 간다
  assert.equal(loc(await shop.browser.post('/orders/close', first)), '/orders/done/1');
  await shop.hook(B);
  aiBy({ [keyB]: answer([orderB]) });
  await shop.browser.post('/orders/read');
  assert.equal(loc(await shop.close()), '/orders/done/2?new=1');
  // 두 번 전의 화면에서 온 요청은 두 번 누른 것이 아니다. 결과 화면으로 보내지 않고 다시 보게 한다.
  assert.equal(loc(await shop.browser.post('/orders/close', first)), '/orders?b=changed');
  assert.equal((await exportsOf(shop)).length, 2);
});

test('AI의 답이 길이 한도에서 잘리면 주문을 만들지 않고 읽지 못한 문자로 남긴다', opts, async () => {
  const cut = { stop_reason: 'max_tokens', content: [{ type: 'tool_use', input: { orders: [order()], summary: '', attention: '' } }] };
  const shop = await shopWith([A], { [keyA]: cut });
  assert.equal((await orderRows(shop)).length, 0);
  const page = await shop.page();
  assert.ok(section(page, 'first').includes('주문이 너무 많아서 AI가 끝까지 읽지 못했어요'));
  assert.equal(page.includes('name="seen"'), false);
});
