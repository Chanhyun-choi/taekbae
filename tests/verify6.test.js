// 12-14 여섯 번째 검증(다섯 번째 검증을 반영한 주문 흐름 수정을 다른 에이전트가 본 것)에서 찾은 실패의 가장 짧은 재현 (규칙 쪽, src/core).
// 고치기 전에는 여기 시험이 실패했다. 기대값은 "같은 주문이 표시 없이 두 번 나가지 않는다,
// 주문이 사람 손 없이 사라지지 않는다, 뺀 주문이 표시 없이 나가지 않는다"이다.
// 빈 주소 자리와 '어느 새 줄인지 모르는 자리' 두 시험은 고치는 중에 무작위 누르기로 찾은 것을 줄였다.
// 지어낸 손님과 가짜 AI만 쓴다. 서버(화면과 요청) 쪽 재현은 tests/worker/verify6.test.js에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, rereadThread, threadsOf, addRow, sigOf } from '../src/core/shop.js';
import { flagsOf } from '../src/core/rows.js';
import { extractResult } from '../src/core/read.js';
import { sameSpot } from '../src/core/dedupe.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
// 가짜 AI: 손님 이름표별로 정해 둔 주문을 답한다 (tests/verify5.test.js와 같은 모양). 값이 Error면 그 손님의 읽기는 실패한다.
function fakeAI(answers) {
  return async (payload, thread) => {
    let a = answers[thread.key];
    if (typeof a === 'function') a = a(thread);
    if (a instanceof Error) throw a;
    const extra = a && !Array.isArray(a) ? a : {};
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input: { orders: Array.isArray(a) ? a : (a && a.orders) || [], summary: '', attention: extra.attention || '' } }] };
  };
}
const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const sms = (id, time, body, from = '010-0000-0001') => ({ id, from, to: '070-0000-0001', type: 'sms', body, media: [], at: at(time) });
const KEY = '01000000001';
const FULL = { name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' };
const T = (shop, k = KEY) => threadsOf(shop).find((t) => t.key === k);
const show = (shop) => shop.rows.map((r) => `#${r.id} ${r.source} ${r.status}${r.exported ? ' 내보냄' : ''} [${r.items}|${r.address}] 표시=${flagsOf(r).join(',') || '없음'} 짝=${JSON.stringify(r.pairs)}`).join(' / ');
const closeTwice = (s, now) => { const r = closeOut(s, now); return r.reason === 'raised' ? closeOut(s, now) : r; };
// 지금 마감하면 무엇이 나가는지 (자료는 건드리지 않는다)
const wouldSend = (shop, now = NOON) => { const r = closeTwice(structuredClone(shop), now); return r.ok ? r.lines.map((l) => l[0]) : `막힘(${r.reason})`; };
const blocked = (shop, now) => typeof wouldSend(shop, now) === 'string';
const live = (shop) => shop.rows.filter((r) => !r.exported && r.status !== 'drop');
const hasMark = (r, m) => flagsOf(r).includes(m);

// 같은 주문이 두 줄로 읽혀 안내대로 하나(겹친 줄)를 뺀 가게
async function twoReadsOneDropped(second = order()) {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), second] }));
  assert.ok(hasMark(shop.rows[1], 'maybe_same'), show(shop));
  dropRow(shop, 2); // '이미 받아 둔 주문일 수 있음': 같은 주문이라 한쪽을 뺐다
  assert.deepEqual(wouldSend(shop), ['갈치 2']);
  return shop;
}

/* ---------- 1. 남겨 둔 주문이 다른 글자로 다시 읽히면 뺀 줄과 견주지 않는다 ---------- */

test('1a. 같은 주문 두 줄 가운데 하나를 뺀 뒤 같은 문자를 다시 읽어 AI가 다른 글자로 읽어도, 남긴 주문이 표시 없이 한 번 나간다', async () => {
  const shop = await twoReadsOneDropped();
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }));
  assert.equal(live(shop).length, 1, show(shop));
  assert.equal(hasMark(live(shop)[0], 'maybe_dropped'), false, `안내대로 빼면 주문이 없어진다: ${show(shop)}`);
  assert.deepEqual(wouldSend(shop), ['갈치 2마리']);
});

test('1b. 새 문자가 와서 다시 읽힐 때 AI가 뺀 줄의 글자로 읽어도 남긴 주문이 한 번 나간다', async () => {
  const shop = await twoReadsOneDropped(order({ items: '갈치 2마리' }));
  receive(shop, sms('A2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }));
  assert.equal(live(shop).length, 1, show(shop));
  assert.deepEqual(wouldSend(shop), ['갈치 2마리'], show(shop));
});

test('1c. 새 문자가 와서 다시 읽힐 때 AI가 주소의 시 표기만 달리 읽어도 남긴 주문이 한 번 나간다', async () => {
  const shop = await twoReadsOneDropped();
  receive(shop, sms('A2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '서울특별시 가나구 다라로 12 301호' })] }));
  assert.equal(live(shop).length, 1, show(shop));
  assert.deepEqual(wouldSend(shop), ['갈치 2'], show(shop));
  // 뺀 줄을 잘못 되살리면 다시 막힌다 (자리를 이으면서 짝도 이어받았다)
  restoreRow(shop, 2, NOON);
  assert.ok(blocked(shop), show(shop));
});

test('1d. 주소 없이 읽혔던 줄의 자리를 주소가 있는 다른 글자의 줄(취소한 주문을 다시 읽은 것)이 이어받지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  holdRow(shop, 1, ''); // 사장이 손댄 줄
  receive(shop, sms('A2', '2026-12-14T09:30:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ address: '' })] })); // 같은 주문을 주소 없이 한 줄 더 읽었다
  assert.deepEqual(shop.rows[1].pairs, [[1, 's']], show(shop));
  dropRow(shop, 1); // 손님이 전화로 취소했다
  receive(shop, sms('A3', '2026-12-14T10:00:00', '네'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }));
  const again = live(shop);
  assert.equal(again.length, 1, show(shop));
  assert.ok(hasMark(again[0], 'maybe_dropped'), `취소한 주문이 표시 없이 나간다: ${show(shop)}`);
  assert.ok(blocked(shop));
});

test('1e. 같은 품목을 같은 곳으로 두 번 주문하고 하나를 취소했을 때, 다시 읽힌 두 줄이 모두 뺀 주문과 견줘진다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '병어 2 두 상자 같은 곳으로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2' }), order({ items: '병어 2' })] }));
  dropRow(shop, 1); // 손님이 전화로 하나를 취소했다 (남은 줄의 '같은 주문일 수 있음'은 상대가 빠져서 걷힌다)
  assert.deepEqual(wouldSend(shop), ['병어 2']);
  receive(shop, sms('A2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2마리' }), order({ items: '병어 2마리' })] }));
  const again = live(shop);
  assert.equal(again.length, 2, show(shop));
  // 어느 새 줄이 남은 주문인지 프로그램은 모른다. 한쪽만 자리를 이으면 다른 쪽을 '새 주문이에요'로 남길 때 취소한 주문이 나간다
  assert.deepEqual(again.map((r) => hasMark(r, 'maybe_dropped')), [true, true], show(shop));
  const [x, y] = again;
  dismissMark(shop, y.id, 'maybe_dropped');
  dismissMark(shop, y.id, 'maybe_same');
  assert.ok(blocked(shop), `취소한 주문이 표시 없이 나간다: ${JSON.stringify(wouldSend(shop))} / ${show(shop)}`);
  dropRow(shop, x.id); // 안내대로 취소한 쪽을 뺀다
  assert.deepEqual(wouldSend(shop), ['병어 2마리']);
});

/* ---------- 2. 넣는 화면을 연 사이에 겹쳐서 뺀 AI 줄은 '뺀 주문과 비슷함'의 상대가 아니다 ---------- */

test('2a. 넣는 사이에 같은 주문이 두 줄로 읽혀 하나가 빠졌으면, 손 줄은 그 줄과 "같은 주문일 수 있음"으로만 짝짓는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const seen = sigOf(T(shop)); const readAt = shop.readNo; // PC에서 넣는 화면을 열었다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  dropRow(shop, 2); // 다른 기기에서 겹친 줄을 뺐다
  const hand = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, seen, readAt }, NOON);
  assert.deepEqual(hand.pairs, [[1, 's'], [2, 's']], show(shop));
  dropRow(shop, 1); // 같은 주문이라 AI 줄을 뺐다
  assert.equal(hasMark(shop.rows.find((r) => r.id === hand.id), 'maybe_dropped'), false, `안내대로 빼면 주문이 없어진다: ${show(shop)}`);
  assert.deepEqual(wouldSend(shop), ['갈치 2']);
  restoreRow(shop, 2, NOON); // 뺀 줄을 잘못 되살리면 다시 막힌다
  assert.ok(blocked(shop), show(shop));
});

test('2b. 넣는 사이에 읽힌 다른 품목의 줄을 취소로 뺐으면, 손 줄은 그 줄과 "뺀 주문과 비슷함"으로 짝짓는다 (사장이 고른다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const seen = sigOf(T(shop)); const readAt = shop.readNo;
  receive(shop, sms('A2', '2026-12-14T10:00:00', '고등어 3도요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ items: '고등어 3' })] }));
  dropRow(shop, 2); // 고등어는 전화로 취소
  const hand = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, seen, readAt }, NOON);
  assert.deepEqual(hand.pairs, [[1, 's'], [2, 'd']], show(shop));
});

/* ---------- 3. 고치거나 채운 줄도 뺀 줄과 다시 견준다 ---------- */

test('3a. 같은 주문이 주소 있는 줄과 빈 줄로 읽혀 주소 있는 줄을 뺀 뒤 빈 줄을 채우면, 뺀 줄과 견줘 막는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ address: '' })] }));
  dropRow(shop, 1); // 손님이 전화로 취소했다
  editRow(shop, 2, { address: FULL.address }, NOON);
  assert.ok(hasMark(shop.rows[1], 'maybe_dropped'), `취소한 주문이 표시 없이 나간다: ${show(shop)}`);
  assert.ok(blocked(shop));
});

test('3b. 취소로 뺀 주문이 주소 없이 다시 읽혀 지난번 주소가 채워져도, 사장이 주소를 고친 뒤에도 "뺀 주문과 비슷함"으로 막힌다', async () => {
  const X = '서울시 가나구 다라로 12 302호', Y = '대전시 자차구 카타로 5';
  for (const fix of [false, true]) {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('A1', '2026-12-14T09:00:00', `갈치 2 김영희 ${X}`));
    await readAll(shop, at('2026-12-14T10:00:00'), fakeAI({ [KEY]: [order({ address: X })] }));
    assert.ok(closeTwice(shop, at('2026-12-14T17:00:00')).ok); // 주소록에 X가 남는다
    receive(shop, sms('A2', '2026-12-15T09:00:00', `대하 1kg 하나 더 ${Y}로 보내 주세요`));
    await readAll(shop, at('2026-12-15T10:00:00'), fakeAI({ [KEY]: [order({ items: '대하 1kg', address: Y })] }));
    const first = live(shop)[0];
    dropRow(shop, first.id); // 손님이 전화로 취소했다
    receive(shop, sms('A3', '2026-12-15T11:00:00', '입금했어요'));
    await readAll(shop, at('2026-12-15T12:00:00'), fakeAI({ [KEY]: [order({ items: '대하 1kg', address: '' })] }));
    const again = live(shop)[0];
    assert.equal(again.address, X, '주소록이 지난번 주소를 채웠다');
    if (fix) editRow(shop, again.id, { address: Y }, at('2026-12-15T13:00:00'));
    assert.ok(hasMark(shop.rows.find((r) => r.id === again.id), 'maybe_dropped'), `취소한 주문이 표시 없이 나간다: ${show(shop)}`);
    assert.ok(blocked(shop, at('2026-12-15T17:00:00')));
  }
});

/* ---------- 4. 알림과 주소 견주기 ---------- */

test('4a. AI가 알림 안에 줄바꿈을 넣어 와도 한 줄로 받는다 (이어 둔 알림이 두 칸으로 갈리지 않게)', () => {
  const got = extractResult({ stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { orders: [], summary: '', attention: '취소 문의\n  환불 계좌 질문' } }] });
  assert.equal(got.attention, '취소 문의 환불 계좌 질문');
});

test('4b. 도 이름이 붙은 시와 시만 적은 주소는 같은 곳이고, 같은 이름의 다른 지역은 다른 곳이다', () => {
  assert.ok(sameSpot('경기도 광주시 오포읍 신현로 12', '광주시 오포읍 신현로 12'));
  assert.ok(sameSpot('제주특별자치도 제주시 연동 123-4', '제주시 연동 123-4'));
  assert.ok(sameSpot('제주특별자치도 서귀포시 중앙로 12', '서귀포시 중앙로 12'));
  assert.equal(sameSpot('경기도 광주시 오포읍 신현로 12', '광주광역시 북구 신현로 12'), false);
  assert.equal(sameSpot('강원특별자치도 고성군 간성읍 가나로 12', '경상남도 고성군 간성읍 가나로 12'), false);
});
