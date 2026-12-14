// 12-14 일곱 번째 검증(여섯 번째 검증을 반영한 주문 흐름 수정을 다른 에이전트가 본 것)에서 찾은 실패의 가장 짧은 재현 (규칙 쪽, src/core).
// 고치기 전에는 여기 시험이 실패했다. 기대값은 "뺀 주문이 표시 없이 나가지 않는다, 남겨 둔 주문에 엉뚱한 표시가 붙지 않는다"이다.
// 셋 다 뿌리가 같다: 빈 주소(그리고 주소록이 채운 주소)를 아무 주소와도 비슷하다고 봐서, 다른 곳으로 가는 주문끼리 이어졌다.
// 지어낸 손님과 가짜 AI만 쓴다. 서버(화면과 요청) 쪽 재현은 tests/worker/verify7.test.js에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, readAll, closeOut, editRow, dropRow, dismissMark, threadsOf, addRow, sigOf } from '../src/core/shop.js';
import { flagsOf } from '../src/core/rows.js';
import { spotLike, maybeDroppedStrict } from '../src/core/dedupe.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
// 가짜 AI: 손님 이름표별로 정해 둔 주문을 답한다 (tests/verify6.test.js와 같은 모양). 값이 Error면 그 손님의 읽기는 실패한다.
function fakeAI(answers) {
  return async (payload, thread) => {
    const a = answers[thread.key];
    if (a instanceof Error) throw a;
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input: { orders: a || [], summary: '', attention: '' } }] };
  };
}
const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const sms = (id, time, body) => ({ id, from: '010-0000-0001', to: '070-0000-0001', type: 'sms', body, media: [], at: at(time) });
const KEY = '01000000001';
const SEOUL = '서울시 가나구 다라로 12 301호';
const BUSAN = '부산시 마바구 사아로 7';
const T = (shop) => threadsOf(shop).find((t) => t.key === KEY);
const show = (shop) => shop.rows.map((r) => `#${r.id} ${r.source} ${r.status} [${r.items}|${r.address}] 표시=${flagsOf(r).join(',') || '없음'} 짝=${JSON.stringify(r.pairs)}`).join(' / ');
const closeTwice = (s, now) => { const r = closeOut(s, now); return r.reason === 'raised' ? closeOut(s, now) : r; };
// 지금 마감하면 무엇이 나가는지 (자료는 건드리지 않는다)
const wouldSend = (shop) => { const r = closeTwice(structuredClone(shop), NOON); return r.ok ? r.lines.map((l) => `${l[0]}@${l[3]}`) : `막힘(${r.reason})`; };
const hasMark = (r, m) => flagsOf(r).includes(m);

/* ---------- 1. 주소록이 채운 주소는 '주소 있음'으로 치지 않는다 ---------- */

test('1. 주소 없이 읽혀 주소록이 채운 줄을 전화 취소로 뺀 뒤, 그 주문이 다른 주소로 다시 읽히면 "뺀 주문과 비슷함"으로 막힌다', async () => {
  const shop = newShop({ strictMarks: true });
  shop.book[KEY] = [{ name: '김영희', phone: '010-0000-0001', address: SEOUL, date: '2026-12-10' }];
  receive(shop, sms('A1', '2026-12-14T09:00:00', '병어 2 부산 / 병어 2 집으로'));
  // 부산 주문(P)을 한 번은 주소와 함께, 한 번은 주소 없이 읽고, 서울 주문(Q)도 주소 없이 읽었다. 주소 없는 두 줄은 주소록이 서울로 채웠다.
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN }), order({ items: '병어 2', address: '' }), order({ items: '병어 2', address: '' })] }));
  dropRow(shop, 3); // 손님이 전화로 서울 것(Q)을 취소했다
  editRow(shop, 1, { name: '김영희님' }, NOON); // 부산 줄은 손봤다
  receive(shop, sms('A2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN }), order({ items: '병어 2', address: '서울특별시 가나구 다라로 12 301호' })] }));
  const q = shop.rows.find((r) => r.status !== 'drop' && r.address.startsWith('서울특별시'));
  assert.ok(q && hasMark(q, 'maybe_dropped'), `취소한 주문이 표시 없이 나간다: ${show(shop)}`);
  assert.match(String(wouldSend(shop)), /^막힘/);
});

/* ---------- 2. 이름만 고쳐도 뺀 주문과 견주던 것 ---------- */

test('2. 주소 없이 읽힌 부산 주문을 전화 취소로 뺀 뒤 서울 주문의 이름만 고쳐도, 서울 주문에 "뺀 주문과 비슷함"이 붙지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 서울 집으로 / 갈치 2 부산 동생네'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: SEOUL }), order({ address: '' })] }));
  dropRow(shop, 2);
  assert.deepEqual(wouldSend(shop), [`갈치 2@${SEOUL}`]);
  editRow(shop, 1, { name: '김영희님' }, NOON);
  assert.equal(hasMark(shop.rows[0], 'maybe_dropped'), false, `안내대로 빼면 서울 주문이 빠진다: ${show(shop)}`);
  assert.deepEqual(wouldSend(shop), [`갈치 2@${SEOUL}`]);
  // 주소를 고치면(부산 주소로 바꿈) 뺀 줄과 다시 견준다. 빈 주소로 읽힌 뺀 줄과는 같은 곳인지 모르니 막는 쪽이다 (여덟 번째 검증 뒤.
  // 일곱 번째 검증 뒤에는 엄하게 견줘 막지 않았는데, 그러면 같은 주문의 빈 줄을 취소로 빼고 남은 줄을 고쳤을 때 취소한 주문이 나갔다)
  editRow(shop, 1, { address: BUSAN }, NOON);
  assert.ok(hasMark(shop.rows[0], 'maybe_dropped'), show(shop));
});

/* ---------- 3. 넣는 사이에 빠진 AI 줄이 빈 주소로 다른 주문과 이어져 있던 것 ---------- */

test('3. 넣는 사이에 AI가 주소 없이 읽은 줄을 다른 기기에서 취소로 뺐으면, 다른 곳으로 가는 살아 있는 주문을 거치지 않고 손 줄에 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 서울 집으로'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: SEOUL })] }));
  editRow(shop, 1, { name: '김영희님' }, NOON);
  receive(shop, sms('A2', '2026-12-14T10:00:00', '갈치 2 하나 더 부산 동생네 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const form = { threadKey: KEY, seen: sigOf(T(shop)), wasOpen: true, readAt: shop.readNo };
  // 넣는 화면을 연 사이에 예약 실행이 다시 읽었다. 부산 주문은 주소 없이 읽혔다.
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: SEOUL }), order({ address: '' })] }));
  const x = shop.rows.find((r) => r.source === 'ai' && !r.address);
  dropRow(shop, x.id); // 다른 기기: 손님이 전화로 부산 것을 취소했다
  const h = addRow(shop, { ...form, items: '갈치 2', name: '김영희', phone: '010-0000-0001', address: BUSAN }, NOON);
  const mine = shop.rows.find((r) => r.id === h.id);
  assert.ok(hasMark(mine, 'maybe_dropped'), `손 줄이 서울 주문과의 짝만 달고 있다: ${show(shop)}`);
  // 서울 주문과는 다른 주문이라고 눌러도 막힌 채로 남는다
  if (hasMark(mine, 'maybe_same')) dismissMark(shop, h.id, 'maybe_same', [1]);
  assert.match(String(wouldSend(shop)), /^막힘/);
});

/* ---------- 4. 품목을 고쳐도 뺀 줄과 다시 견준다 (망가뜨리기에서 못 잡았던 자리) ---------- */

test('4. 같은 주문이 다른 품목 글자로 두 줄 읽혀 하나를 취소로 뺀 뒤, 남은 줄의 품목을 뺀 줄과 같게 고치면 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 부산 동생네 부산시 마바구 사아로 7'));
  // 같은 주문을 한 번은 '갈치 2'로, 한 번은 '생선 2'로 읽었다 (품목이 달라 같은 읽기의 두 줄로 걸리지 않는다)
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: BUSAN }), order({ items: '생선 2', address: BUSAN })] }));
  dropRow(shop, 1); // 손님이 전화로 취소했다
  editRow(shop, 2, { items: '갈치 2' }, NOON); // 사장이 '생선'을 문자대로 '갈치'로 고쳤다
  const y = shop.rows.find((r) => r.id === 2);
  assert.ok(hasMark(y, 'maybe_dropped'), `취소한 주문이 표시 없이 나간다: ${show(shop)}`);
  assert.match(String(wouldSend(shop)), /^막힘/);
});

/* ---------- 5. 주소를 고친 줄을 겹쳐서 뺀 뒤의 다시 읽기 ---------- */
// 엄한 견주기가 처음 읽힌 주소를 보지 않게 망가뜨려도 이 흐름의 결과는 같다(뺀 줄과의 견주기가 처음 읽힌 주소를 따로 본다).
// 그 망가뜨리기는 아래 '받는 곳을 엄하게 견줄 때'의 끝 두 줄이 잡는다.

test('5. 같은 주문 두 줄 가운데 주소를 고친 줄을 겹쳐서 뺀 뒤, AI가 그 줄과 같은 글자로 다시 읽으면 남긴 줄의 자리를 잇고 "뺀 주문과 비슷함"이 붙지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 부산 동생네'));
  // 같은 주문을 두 줄로 읽었다 (같은 읽기의 두 줄로 걸린다)
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: BUSAN }), order({ address: BUSAN })] }));
  editRow(shop, 1, { address: '경남 김해시 차카로 3' }, NOON); // 사장이 한 줄의 주소를 손님에게 들은 곳으로 고쳤다
  dropRow(shop, 1); // 그리고 두 줄이 같은 주문이라 그 줄을 뺐다 (남긴 줄은 처음 읽힌 주소 그대로)
  assert.deepEqual(wouldSend(shop), [`갈치 2@${BUSAN}`]);
  receive(shop, sms('A2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: BUSAN })] }));
  const live = shop.rows.filter((r) => r.status !== 'drop');
  assert.equal(live.length, 1, `남긴 주문이 사라졌거나 두 줄이 됐다: ${show(shop)}`);
  assert.equal(hasMark(live[0], 'maybe_dropped'), false, `안내대로 빼면 주문이 빠진다: ${show(shop)}`);
  assert.deepEqual(wouldSend(shop), [`갈치 2@${BUSAN}`]);
});

/* ---------- 받는 곳 견주기 ---------- */

test('받는 곳을 엄하게 견줄 때: 둘 다 주소가 있으면 비슷한지 보고, 둘 다 없으면 같고, 한쪽만 없으면 다르다. 주소록이 채운 주소는 엄할 때만 없는 것으로 친다', () => {
  const row = (address, orig = address, marks = []) => ({ address, orig: `갈치 2|${orig}`, marks, name: '김영희', phone: '010-0000-0001', items: '갈치 2', threadKey: KEY });
  assert.equal(spotLike(row(SEOUL), row('서울특별시 가나구 다라로 12 301호')), true);
  assert.equal(spotLike(row(SEOUL), row(BUSAN)), false);
  assert.equal(spotLike(row(''), row('')), true);
  assert.equal(spotLike(row(''), row(BUSAN)), false);
  const memo = row(SEOUL, '', ['addr_from_memory']);
  assert.equal(spotLike(memo, row(SEOUL), true), false, '주소록이 채운 주소는 손님이 이번에 적은 곳이 아니다');
  assert.equal(spotLike(memo, row(SEOUL)), true, '사람이 고른 지난번 주소는 엄하지 않을 때 견준다');
  assert.equal(maybeDroppedStrict(row(''), row(BUSAN)), false);
  // 사람이 주소를 고친 줄은 처음 읽힌 주소로도 견준다 (AI가 같은 글자로 다시 읽으면 그 자리다)
  assert.equal(spotLike(row(SEOUL, BUSAN), row(BUSAN)), true);
  assert.equal(spotLike(row(SEOUL, BUSAN), row(BUSAN), true), true);
});
