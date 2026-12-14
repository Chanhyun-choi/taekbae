// 다른 에이전트의 검증(12-14)에서 나온 지적 가운데 규칙(src/core) 쪽의 시험.
// 뺐다가 되살린 줄의 겹침 표시, 뺀 주문이 다시 읽혀 되살아나는 것, 손댄 줄의 손님이 보낸 새 문자,
// 화면에 없던 문자를 넘기는 것, 잠깐의 실패를 세지 않는 것, 없는 날짜와 줄바꿈과 박스 수를 지킨다.
// 서버 쪽 시험은 tests/worker/verify.test.js에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, receivePaste, askAll, applyAnswers, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, skipThread, seenThread, rereadThread, shownTag, sigOf, threadsOf, pendingSplit, pendingThreads, purge, addRow, crossMarks, noticeOf, enteredKeys, unreadRowsOf, rowsOfAnswer } from '../src/core/shop.js';
import { rowFromAI, flagsOf, exportLine, hasRed, BLOCKING, DISMISSABLE, FAR_SHIP_DAYS } from '../src/core/rows.js';
import { extractResult } from '../src/core/read.js';
import { isRealDay, tagOf } from '../src/core/util.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
const EVENING = at('2026-12-14T17:00:00');
const DAY = 86400000;

// 가짜 AI: 손님 이름표별로 정해 둔 주문을 답한다. 값이 Error면 그 손님의 읽기는 실패한다. 함수면 불러서 답을 정한다.
function fakeAI(answers) {
  const calls = [];
  const ai = async (payload, thread) => {
    calls.push(thread.key);
    let a = answers[thread.key];
    if (typeof a === 'function') a = a(thread);
    if (a instanceof Error) throw a;
    const extra = a && !Array.isArray(a) ? a : {};
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input: { orders: Array.isArray(a) ? a : (a && a.orders) || [], summary: '', attention: extra.attention || '' } }] };
  };
  return { ai, calls };
}
const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const sms = (id, from, time, body) => ({ id, from, to: '070-0000-0001', type: 'sms', body, media: [], at: at(time) });
const KEY = '01000000001';
const live = (shop) => shop.rows.filter((r) => !r.exported);

/* ---------- 겹친 줄을 뺐다가 되살리기 ---------- */

test('겹친 두 줄 가운데 하나를 뺐다가 되살리면 겹침 표시가 다시 붙는다 (둘 다 표시 없이 나가지 않는다)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  // 같은 주문을 가족 폰으로 또 보냈다. 받는 번호가 같다.
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T10:05:00', '갈치 2 김영희 010-0000-0001 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], '01000000009': [order()] }).ai);
  const [first, second] = shop.rows;
  assert.ok(second.marks.includes('maybe_same'));
  assert.equal(closeOut(shop, NOON).reason, 'maybe');
  // 사장이 첫 줄을 뺐다. 상대가 빠졌으니 둘째 줄의 표시는 거둔다.
  dropRow(shop, first.id);
  assert.equal(second.marks.includes('maybe_same'), false);
  // 잘못 눌러서 되살렸다. 둘 다 살아 있는데 표시가 없으면 같은 주문이 두 번 나간다.
  restoreRow(shop, first.id, NOON);
  // 표시는 처음 붙어 있던 줄로 돌아온다 (빼기 전과 같은 모습이 된다). 한 짝에 표시는 하나다.
  assert.ok(second.marks.includes('maybe_same'), '겹침 표시가 다시 붙어야 한다');
  assert.equal(second.maybeOf, first.id);
  assert.equal(first.marks.includes('maybe_same'), false);
  assert.equal(closeOut(shop, NOON).reason, 'maybe', '표시가 남아 있는 동안은 파일이 막힌다');
  // 사람이 다른 주문이라고 확인하면 나간다
  dismissMark(shop, second.id, 'maybe_same');
  assert.equal(closeOut(shop, NOON).lines.length, 2);
});

test('표시가 붙은 쪽을 뺐다가 되살리면 표시는 하나만 남는다 (같은 표시가 두 번 붙지 않는다)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T10:05:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], '01000000009': [order()] }).ai);
  const second = shop.rows[1];
  assert.ok(second.marks.includes('maybe_same'));
  dropRow(shop, second.id);
  restoreRow(shop, second.id, NOON);
  assert.equal(second.marks.filter((m) => m === 'maybe_same').length, 1);
  assert.equal(closeOut(shop, NOON).reason, 'maybe');
});

test('겹친 두 줄을 다 뺐다가 하나만 되살리면 그 줄은 표시 없이 나간다 (사람이 골라서 되살린 줄이다)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T10:05:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], '01000000009': [order()] }).ai);
  const [first, second] = shop.rows;
  dropRow(shop, first.id);
  dropRow(shop, second.id);
  restoreRow(shop, first.id, NOON);
  // 남아 있는 뺀 줄과 비슷하다고 "뺀 주문과 비슷함"을 붙이지 않는다. 그 표시는 다시 읽혀서 나온 줄에만 붙인다.
  assert.deepEqual(first.marks.filter((m) => BLOCKING.includes(m)), []);
  assert.equal(closeOut(shop, NOON).lines.length, 1);
});

test('보류했다가 오늘 보내기로 돌린 줄은 상대 줄의 표시가 그대로라 다시 붙이지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T10:05:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], '01000000009': [order()] }).ai);
  const [first, second] = shop.rows;
  holdRow(shop, first.id, '');
  assert.ok(second.marks.includes('maybe_same'), '보류한 줄은 아직 받아 둔 주문이라 상대의 표시가 남는다');
  restoreRow(shop, first.id, NOON);
  assert.deepEqual([first.marks.includes('maybe_same'), second.marks.includes('maybe_same')], [false, true]);
});

test('다른 주문이라고 확인한 뒤에 보류했다가 오늘 보내기로 돌려도 다시 묻지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T10:05:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], '01000000009': [order()] }).ai);
  const [first, second] = shop.rows;
  dismissMark(shop, second.id, 'maybe_same'); // 사장이 둘은 다른 주문이라고 확인했다
  holdRow(shop, first.id, '');
  restoreRow(shop, first.id, NOON);
  // 보류는 빼기와 다르다. 보류한 동안에도 받아 둔 주문이라 상대의 표시가 거둬진 적이 없다. 다시 견주면 이미 확인한 것을 또 묻게 된다.
  assert.deepEqual([first.marks.includes('maybe_same'), second.marks.includes('maybe_same')], [false, false]);
  assert.equal(closeOut(shop, NOON).lines.length, 2);
});

test('보류한 줄도 겹침을 견줄 때 받아 둔 주문으로 친다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  holdRow(shop, shop.rows[0].id, '');
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T10:05:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ '01000000009': [order()] }).ai);
  assert.ok(shop.rows[1].marks.includes('maybe_same'));
});

test('겹친다던 상대 줄이 내보내지면 "이미 내보낸 주문일 수 있음"으로 바뀌어 다음 마감에서도 막힌다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T10:05:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], '01000000009': [order()] }).ai);
  const second = shop.rows[1];
  // 표시가 붙은 줄을 날짜 없이 보류하고 남은 줄만 내보낸다
  holdRow(shop, second.id, '');
  assert.equal(closeOut(shop, NOON).lines.length, 1);
  // 보류한 줄이 다음 마감에 다시 나온다. 상대는 이미 나갔다.
  assert.equal(second.status, 'today');
  assert.deepEqual([second.marks.includes('maybe_same'), second.marks.includes('maybe_sent')], [false, true]);
  assert.equal(closeOut(shop, EVENING).reason, 'maybe');
});

/* ---------- 뺀 주문이 다시 읽혀 되살아나는 것 ---------- */

test('사장이 뺀 주문이 글자만 조금 달리 다시 읽히면 "뺀 주문과 비슷함"이 붙어 파일을 막는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const first = shop.rows[0];
  dropRow(shop, first.id);
  // 같은 손님의 새 문자가 와서 다시 읽혔다. AI가 이번에는 품목과 주소를 조금 다르게 적었다.
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: [order({ items: '갈치 2마리', address: '서울시 가나구 다라로 12, 301호' })] }).ai);
  const fresh = live(shop).find((r) => r.status !== 'drop');
  assert.ok(fresh, '다르게 읽힌 줄은 넣는다 (새 주문일 수 있다)');
  assert.ok(fresh.marks.includes('maybe_dropped'), '뺀 주문이 표시 없이 되살아나면 안 된다');
  assert.equal(fresh.droppedOf, first.id);
  assert.ok(flagsOf(fresh).includes('maybe_dropped') && hasRed(fresh));
  assert.ok(BLOCKING.includes('maybe_dropped') && DISMISSABLE.includes('maybe_dropped'));
  assert.equal(closeOut(shop, EVENING).reason, 'maybe');
  // 새 주문이 맞다고 사람이 누르면 나간다
  assert.equal(dismissMark(shop, fresh.id, 'maybe_dropped'), true);
  assert.equal(fresh.droppedOf, 0);
  assert.deepEqual(closeOut(shop, EVENING).lines.map((l) => l[0]), ['갈치 2마리']);
});

test('같은 문자를 다시 읽어 똑같이 나온 뺀 주문은 넣지 않는다. 한 손님이 두 곳으로 보낸 주문 가운데 한 곳을 빼도 남은 곳은 걸리지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2는 서울 집으로, 갈치 3은 부산 어머니께'));
  const two = [order(), order({ recipient_name: '박순자', recipient_phone: '010-0000-0002', address: '부산시 마바구 사아로 7', items: '갈치 3' })];
  await readAll(shop, NOON, fakeAI({ [KEY]: two }).ai);
  dropRow(shop, shop.rows[0].id);
  // 새 문자 없이 같은 문자를 다시 읽었다 (사장이 '다시 읽기'를 눌렀다)
  rereadThread(shop, KEY, EVENING);
  await readAll(shop, EVENING, fakeAI({ [KEY]: two }).ai);
  const rows = live(shop);
  assert.deepEqual(rows.map((r) => [r.items, r.status]), [['갈치 2', 'drop'], ['갈치 3', 'today']], '뺀 줄은 그대로 빠져 있고 두 벌이 되지 않는다');
  assert.equal(rows[1].marks.includes('maybe_dropped'), false, '주소가 다른 주문까지 걸면 표시가 남발된다');
  assert.equal(closeOut(shop, EVENING).lines.length, 1);
});

test('뺀 뒤에 손님의 새 문자가 와서 똑같이 다시 읽힌 주문은 "뺀 주문과 비슷함"을 달고 다시 나온다. 말없이 사라지지 않는다', async () => {
  // 사장이 주문을 뺐는데 손님이 "그냥 보내주세요"라고 다시 보냈다. AI는 문자를 통째로 다시 읽어 똑같은 주문을 적는다.
  // 넣지 않으면 새 줄도 표시도 없이 새 문자가 정리 끝이 되어 주문이 빠진다.
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2는 서울 집으로, 갈치 3은 부산 어머니께'));
  const two = [order(), order({ recipient_name: '박순자', recipient_phone: '010-0000-0002', address: '부산시 마바구 사아로 7', items: '갈치 3' })];
  await readAll(shop, NOON, fakeAI({ [KEY]: two }).ai);
  const first = shop.rows[0];
  dropRow(shop, first.id);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '서울 것도 그냥 보내주세요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: two }).ai);
  const rows = live(shop);
  assert.deepEqual(rows.map((r) => [r.items, r.status]), [['갈치 2', 'drop'], ['갈치 2', 'today'], ['갈치 3', 'today']]);
  const back = rows[1];
  assert.deepEqual([back.marks.includes('maybe_dropped'), back.droppedOf], [true, first.id], '뺀 주문과 비슷하다는 표시가 붙어 사람이 고른다');
  assert.equal(rows[2].marks.includes('maybe_dropped'), false, '주소가 다른 주문까지 걸면 표시가 남발된다');
  assert.equal(closeOut(shop, EVENING).reason, 'maybe', '사람이 고르기 전에는 나가지 않는다');
  // 갈래 1: 다시 보내 달라는 문자였다. '새 주문이에요'를 누르면 나간다.
  const a = JSON.parse(JSON.stringify(shop));
  dismissMark(a, back.id, 'maybe_dropped');
  assert.equal(closeOut(a, EVENING).lines.length, 2);
  // 갈래 2: 인사였다. 다시 빼면 나가지 않는다. 그 뒤 같은 문자를 또 읽어도 다시 나오지 않는다.
  dropRow(shop, back.id);
  rereadThread(shop, KEY, EVENING);
  await readAll(shop, EVENING, fakeAI({ [KEY]: two }).ai);
  assert.deepEqual(live(shop).filter((r) => r.status !== 'drop').map((r) => r.items), ['갈치 3']);
  assert.equal(closeOut(shop, EVENING).lines.length, 1);
});

test('AI가 "뺀 주문과 비슷함"을 직접 적어 내도 받지 않는다. 뺀 줄을 되살리면 그 표시는 겹침 표시로 바뀐다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ flags: ['maybe_dropped', 'maybe_same'] })] }).ai);
  assert.deepEqual(shop.rows[0].marks, []);
  const first = shop.rows[0];
  dropRow(shop, first.id);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '갈치 2마리 맞아요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }).ai);
  const fresh = live(shop).find((r) => r.status !== 'drop');
  assert.ok(fresh.marks.includes('maybe_dropped'));
  // 뺀 줄을 되살리면 둘 다 살아 있다. '뺀 주문과 비슷함'은 '이미 받아 둔 주문일 수 있음'으로 바뀌고, 한쪽에만 붙는다.
  restoreRow(shop, first.id, EVENING);
  assert.deepEqual([fresh.marks.includes('maybe_dropped'), fresh.marks.includes('maybe_same'), fresh.maybeOf], [false, true, first.id]);
  assert.equal(first.marks.includes('maybe_same'), false);
  assert.equal(closeOut(shop, EVENING).reason, 'maybe');
});

test('주소를 고친 뒤에 뺀 주문이 처음 읽힌 주소로 다시 읽혀도 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const first = shop.rows[0];
  // 사장이 주소를 다른 곳으로 고쳤다가, 취소 전화를 받고 뺐다
  editRow(shop, first.id, { address: '부산시 마바구 사아로 7' }, NOON);
  dropRow(shop, first.id);
  // 새 문자가 와서 다시 읽혔다. AI는 문자에 적힌 처음 주소로, 품목만 조금 달리 적었다.
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }).ai);
  const fresh = live(shop).find((r) => r.status !== 'drop');
  assert.ok(fresh && fresh.marks.includes('maybe_dropped'), '뺀 줄의 고친 주소와만 견주면 뺀 주문이 표시 없이 되살아난다');
  assert.equal(closeOut(shop, EVENING).reason, 'maybe');
});

test('"뺀 주문과 비슷함"이 가리키던 줄이 이미 내보내졌으면 표시를 거두지 않고 "이미 내보낸 주문일 수 있음"으로 바꾼다', () => {
  // 평소 흐름에서는 되살리는 순간 표시가 먼저 바뀐다. 그래도 어떤 길로든 이 모양이 되면 표시가 말없이 사라지지 않아야 한다.
  const shop = newShop();
  const sent = addRow(shop, { items: '갈치 2', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' }, NOON);
  const fresh = addRow(shop, { items: '전복 1', name: '박철수', phone: '010-0000-0002', address: '부산시 마바구 사아로 7' }, NOON);
  sent.exported = true; sent.exportedOn = '2026-12-14';
  fresh.marks = ['maybe_dropped']; fresh.pairs = [[sent.id, 'd']];
  crossMarks(shop);
  assert.deepEqual([fresh.marks, fresh.droppedOf], [['maybe_sent'], 0]);
});

test('마감이 끝난 뒤의 뺀 줄과는 견주지 않는다 (다음 날의 새 주문이 어제 뺀 줄 때문에 걸리지 않는다)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('B1', '010-0000-0002', '2026-12-14T10:01:00', '전복 1'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], '01000000002': [order({ recipient_name: '박철수', recipient_phone: '010-0000-0002', address: '부산시 마바구 사아로 7', items: '전복 1' })] }).ai);
  dropRow(shop, shop.rows[0].id);
  assert.equal(closeOut(shop, NOON).lines.length, 1);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-15T10:00:00', '오늘은 진짜 주문해요 갈치 2'));
  await readAll(shop, NOON + DAY, fakeAI({ [KEY]: [order()] }).ai);
  const fresh = live(shop).find((r) => r.status === 'today');
  assert.deepEqual(fresh.marks.filter((m) => BLOCKING.includes(m)), []);
});

/* ---------- 손댄 줄의 손님이 보낸 새 문자 ---------- */

test('사람이 손댄 줄의 손님이 새 문자를 보내면 그 줄에 "이 손님의 새 문자 있음"이 붙는다 (취소일 수 있다)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const row = shop.rows[0];
  editRow(shop, row.id, { address: '서울시 가나구 다라로 12 302호' }, NOON);
  // 같은 문자를 다시 읽기만 한 것으로는 붙지 않는다
  shop.reads[KEY].failed = '다시 읽을 차례예요.';
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  assert.equal(row.marks.includes('new_msg'), false);
  // 손님이 취소 문자를 보냈다. AI는 주문이 없다고 읽었다.
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '죄송한데 주문 취소할게요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: { orders: [], attention: '주문을 취소한다고 해요' } }).ai);
  assert.deepEqual(live(shop).map((r) => r.id), [row.id], '사람이 손댄 줄은 말없이 지우지 않는다');
  assert.ok(row.marks.includes('new_msg'), '손댄 줄이 취소 문자 뒤에도 아무 표시 없이 남으면 안 된다');
  // 사람이 봤다고 누른 뒤에는 같은 문자로 다시 붙지 않는다
  dismissMark(shop, row.id, 'new_msg');
  shop.reads[KEY].failed = '다시 읽을 차례예요.';
  await readAll(shop, EVENING, fakeAI({ [KEY]: [] }).ai);
  assert.equal(row.marks.includes('new_msg'), false);
});

test('문자로 온 주문은 어제와 오늘 내보낸 것과만 견준다 (사흘 전과 같은 주문을 또 한 단골은 걸리지 않는다)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-11T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, at('2026-12-11T12:00:00'), fakeAI({ [KEY]: [order()] }).ai);
  assert.equal(closeOut(shop, at('2026-12-11T17:00:00')).lines.length, 1);
  // 사흘 뒤에 같은 주문을 또 했다. 붙여 넣은 글이 아니라 문자다.
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T10:00:00', '저번이랑 똑같이 갈치 2 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const fresh = live(shop)[0];
  assert.deepEqual(fresh.marks.filter((m) => BLOCKING.includes(m)), [], '단골의 되풀이 주문마다 표시가 붙으면 표시를 안 보게 된다');
  assert.equal(closeOut(shop, EVENING).lines.length, 1);
});

/* ---------- 넘기기와 봤어요: 화면에 보인 문자에만 ---------- */

test('넘기기는 화면이 보여 준 문자에만 한다. 그사이 새 문자가 왔으면 넘기지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '사진 보냈어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const shown = shownTag(shop, threadsOf(shop)[0]); // 화면이 단추에 실어 둔 값
  // 화면을 연 뒤에 주문 문자가 왔다
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '대하 2키로 주문이요'));
  assert.equal(skipThread(shop, KEY, EVENING, shown), 'changed');
  assert.equal(skipThread(shop, KEY, EVENING, ''), 'changed', '이름표 없이 보낸 요청도 넘기지 않는다');
  assert.equal(pendingSplit(shop).unread.length, 1, '새 문자는 아직 읽을 문자로 남아 있다');
  assert.equal(closeOut(shop, EVENING).reason, 'unread');
  // 새 문자까지 보인 화면에서 누르면 넘어간다
  assert.equal(skipThread(shop, KEY, EVENING, shownTag(shop, threadsOf(shop)[0])), true);
  assert.equal(pendingSplit(shop).unread.length, 0);
});

test('봤어요도 화면이 보여 준 알림에만 한다. 새 문자가 왔거나 알림이 바뀌었으면 거두지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '어제 꽃게가 녹아서 왔어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: '받은 꽃게가 녹았다고 해요' } }).ai);
  const shown = shownTag(shop, threadsOf(shop)[0]);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '환불해 주세요'));
  assert.equal(seenThread(shop, KEY, shown), 'changed', '안 읽은 새 문자가 있는데 옛 알림을 봤다고 적으면 안 된다');
  await readAll(shop, EVENING, fakeAI({ [KEY]: { orders: [], attention: '환불을 바란다고 해요' } }).ai);
  assert.equal(seenThread(shop, KEY, shown), 'changed', '새로 읽힌 알림은 사람이 아직 보지 않았다');
  assert.equal(shop.reads[KEY].attention, '환불을 바란다고 해요');
  assert.equal(seenThread(shop, KEY, shownTag(shop, threadsOf(shop)[0])), true);
  assert.equal(shop.reads[KEY].attention, '');
});

test('봤어요: 새 문자가 없어도 다시 읽혀서 알림이 바뀌었으면 옛 화면의 단추로는 거두지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '어제 보낸 거 주소 바꿔 주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: '주소를 바꿔 달라고 해요' } }).ai);
  const shown = shownTag(shop, threadsOf(shop)[0]); // 폰에 열려 있는 화면의 단추에 실린 값
  // PC에서 "다시 읽기"를 눌렀고, 이번에는 알림이 다르게 적혔다. 문자는 그대로다.
  assert.equal(rereadThread(shop, KEY, EVENING), true);
  await readAll(shop, EVENING, fakeAI({ [KEY]: { orders: [], attention: '어제 주문의 주소를 바꾸고 하나를 취소해 달라고 해요' } }).ai);
  assert.equal(seenThread(shop, KEY, shown), 'changed', '폰 화면에 보인 것은 옛 알림이다');
  assert.equal(shop.reads[KEY].attention, '어제 주문의 주소를 바꾸고 하나를 취소해 달라고 해요');
  assert.equal(seenThread(shop, KEY, shownTag(shop, threadsOf(shop)[0])), true);
});

/* ---------- 읽기: 순서, 잠깐의 실패, 같은 답 두 번 ---------- */

test('한 번도 못 읽은 손님을 먼저 묻는다 (계속 실패하는 손님 때문에 새 문자가 한도 밖으로 밀리지 않는다)', async () => {
  const shop = newShop();
  receive(shop, sms('F1', '010-0000-0009', '2026-12-14T09:00:00', '읽히지 않는 문자'));
  await readAll(shop, NOON, fakeAI({ '01000000009': new Error('거절') }).ai);
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  const { ai, calls } = fakeAI({ [KEY]: [order()], '01000000009': new Error('거절') });
  await askAll(shop, NOON, ai, { limit: 1 });
  assert.deepEqual(calls, [KEY]);
});

test('문자의 잘못이 아닌 실패(연결 끊김, 요청 밀림)는 실패 횟수로 세지 않는다. 거절은 센다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  const fail = (code) => Object.assign(new Error('실패'), { code });
  for (const code of ['network', 'retry', 'network']) await readAll(shop, NOON, fakeAI({ [KEY]: fail(code) }).ai);
  assert.ok(shop.reads[KEY].failed);
  assert.equal(shop.reads[KEY].tries || 0, 0);
  for (const code of ['refusal', 'parse', 'api', '']) await readAll(shop, NOON, fakeAI({ [KEY]: fail(code) }).ai);
  assert.equal(shop.reads[KEY].tries, 4);
  // 새 문자가 오면 다시 0부터 센다
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '전복도요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: fail('refusal') }).ai);
  assert.equal(shop.reads[KEY].tries, 1);
});

test('같은 문자에 대한 답이 두 번 와도 한 번만 반영한다 (사람이 본 줄이 말없이 바뀌지 않는다)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  // 예약 실행과 화면이 같은 문자를 따로 물었다. 답이 조금 다르다.
  const one = await askAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const two = await askAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }).ai);
  assert.equal(applyAnswers(shop, one, NOON).read, 1);
  const again = applyAnswers(shop, two, NOON);
  assert.deepEqual([again.read, again.stale], [0, 1]);
  assert.deepEqual(shop.rows.map((r) => r.items), ['갈치 2']);
});

/* ---------- 붙여 넣은 글: 며칠 전에 보낸 주문이 같이 들어 있을 때 ---------- */

test('붙여 넣은 글에서 나온 줄은 며칠 전에 내보낸 주문과도 견준다. 문자는 어제와 오늘 것만 견준다', async () => {
  const shop = newShop();
  const past = order({ recipient_name: '이순자', recipient_phone: '010-0000-0302', address: '대전시 가나구 다라로 9' });
  const first = receivePaste(shop, '이순자: 갈치 2박스 대전시 가나구 다라로 9 010-0000-0302', NOON);
  await readAll(shop, NOON, fakeAI({ [first.key]: [past] }).ai);
  assert.equal(closeOut(shop, NOON).lines.length, 1);
  // 사흘 뒤 대화방을 통째로 복사해 붙였다. 지난 주문 글이 앞에 같이 들어 있다.
  const later = NOON + 3 * DAY;
  const second = receivePaste(shop, '이순자: 갈치 2박스 대전시 가나구 다라로 9 010-0000-0302\n이순자: 전복 1키로 추가요', later);
  await readAll(shop, later, fakeAI({ [second.key]: [past, order({ ...past, items: '전복 1' })] }).ai);
  const rows = live(shop);
  assert.deepEqual(rows.map((r) => [r.items, r.marks.includes('maybe_sent')]), [['갈치 2', true], ['전복 1', false]]);
  assert.equal(closeOut(shop, later).reason, 'maybe');
  // 서버는 그제보다 앞서 내보낸 줄을 간추려 따로 넘긴다(sentOld). 그것과도 견준다.
  const server = newShop();
  server.sentOld = [{ items: '갈치 2', phone: '010-0000-0302', address: '대전시 가나구 다라로 9' }];
  const p = receivePaste(server, '이순자: 갈치 2박스', later);
  await readAll(server, later, fakeAI({ [p.key]: [past] }).ai);
  assert.ok(server.rows[0].marks.includes('maybe_sent'));
  // 손님 문자로 온 주문은 넓게 견주지 않는다 (단골이 며칠 뒤 같은 것을 또 시키는 것은 흔하다)
  receive(server, sms('A1', '010-0000-0302', '2026-12-17T10:00:00', '갈치 2 또 보내 주세요'));
  await readAll(server, later, fakeAI({ '01000000302': [past] }).ai);
  assert.equal(server.rows[1].marks.includes('maybe_sent'), false);
  // 보관 기간이 지나 지워진 줄과는 견주지 않는다
  purge(shop, NOON + 30 * DAY);
  assert.equal(shop.rows.filter((r) => r.exported).length, 0);
});

test('붙여 넣은 글이나 캡처를 보면서 손으로 넣은 줄도 며칠 전에 내보낸 주문과 견준다. 문자를 보면서 넣은 줄은 어제와 오늘 것만', async () => {
  const shop = newShop();
  const past = order({ recipient_name: '이순자', recipient_phone: '010-0000-0302', address: '대전시 가나구 다라로 9' });
  const first = receivePaste(shop, '이순자: 갈치 2박스 대전시 가나구 다라로 9 010-0000-0302', NOON);
  await readAll(shop, NOON, fakeAI({ [first.key]: [past] }).ai);
  assert.equal(closeOut(shop, NOON).lines.length, 1);
  // 나흘 뒤 같은 주문이 든 글을 AI가 읽지 못해서, 사장이 글을 보면서 그대로 적는다
  const later = NOON + 4 * DAY;
  const fields = { items: '갈치 2', name: '이순자', phone: '010-0000-0302', address: '대전시 가나구 다라로 9', boxes: 1 };
  const second = receivePaste(shop, '이순자: 갈치 2박스 대전시 가나구 다라로 9 010-0000-0302 (대화방 통째로)', later);
  await readAll(shop, later, fakeAI({ [second.key]: new Error('시험용 오류') }).ai);
  const typed = addRow(shop, { ...fields, threadKey: second.key }, later);
  assert.ok(typed.marks.includes('maybe_sent'), '붙여 넣은 글을 보면서 넣은 줄');
  assert.equal(closeOut(shop, later).ok, false);
  // 서버가 간추려 넘긴 옛 줄(sentOld)과도 견준다
  const server = newShop();
  server.sentOld = [{ items: '갈치 2', phone: '010-0000-0302', address: '대전시 가나구 다라로 9' }];
  const p = receivePaste(server, '이순자: 갈치 2박스', later);
  assert.ok(addRow(server, { ...fields, threadKey: p.key }, later).marks.includes('maybe_sent'), '서버가 넘긴 옛 줄');
  // 손님 문자를 보면서 넣은 줄과, 아무것도 보지 않고 넣은 줄은 넓게 견주지 않는다 (단골이 며칠 뒤 같은 것을 또 시키는 것은 흔하다)
  receive(server, sms('A1', '010-0000-0302', '2026-12-18T10:00:00', '갈치 2 또 보내 주세요'));
  assert.equal(addRow(server, { ...fields, items: '갈치 2 ', threadKey: '01000000302' }, later).marks.includes('maybe_sent'), false, '문자를 보면서 넣은 줄');
  const plain = newShop();
  plain.sentOld = server.sentOld;
  assert.equal(addRow(plain, fields, later).marks.includes('maybe_sent'), false, '보지 않고 넣은 줄');
});

/* ---------- AI가 적어 낸 값 다듬기 ---------- */

test('달력에 없는 날짜는 출고일로 쓰지 않고 표시를 붙인다', () => {
  assert.deepEqual(['2026-12-14', '2027-02-28', '2028-02-29'].map(isRealDay), [true, true, true]);
  assert.deepEqual(['2027-02-30', '2027-02-29', '2026-13-45', '2026-00-10', '2026-12-32', '내일', '', '2026-1-5'].map(isRealDay), [false, false, false, false, false, false, false, false]);
  const thread = { key: KEY, phone: '010-0000-0001', msgs: [] };
  for (const bad of ['2027-02-30', '2026-13-45']) {
    const row = rowFromAI(thread, order({ ship_date: bad }), '2026-12-14');
    assert.equal(row.shipDate, '', `${bad}은 없는 날짜다`);
    assert.equal(row.status, 'today');
    assert.ok(row.marks.includes('check_date') && !row.marks.includes('ship_date'));
  }
  // 있는 날짜는 그대로 받는다
  const ok = rowFromAI(thread, order({ ship_date: '2026-12-18' }), '2026-12-14');
  assert.deepEqual([ok.shipDate, ok.status, ok.marks.includes('check_date')], ['2026-12-18', 'hold', false]);
});

test('품목과 이름의 줄바꿈은 한 칸으로 줄이고, 박스 수는 99까지만 받는다', () => {
  const thread = { key: KEY, phone: '010-0000-0001', msgs: [] };
  const row = rowFromAI(thread, order({ items: '갈치 2\n대하 1', recipient_name: '김영희\n(어머니)', box_count: 5000 }), '2026-12-14');
  assert.deepEqual([row.items, row.name, row.boxes], ['갈치 2 대하 1', '김영희 (어머니)', 99]);
  // 사람이 고친 값에 줄바꿈이 남아 있어도 파일의 칸에는 한 줄로 나간다
  assert.deepEqual(exportLine({ items: '갈치 2\n대하 1', name: '김영희\n님', phone: '01000000001', address: '서울시  가나구\n다라로 12', boxes: 2 }),
    ['갈치 2 대하 1', '김영희 님', '010-0000-0001', '서울시 가나구 다라로 12', 2]);
  const shop = newShop();
  shop.rows.push({ ...row, id: 1 });
  editRow(shop, 1, { boxes: 500 }, NOON);
  assert.equal(shop.rows[0].boxes, 99);
  // 손으로 넣는 줄도 같다
  assert.equal(addRow(shop, { items: '대하 1', name: '박철수', phone: '010-0000-0002', address: '부산시 마바구 사아로 7', boxes: 5000 }, NOON).boxes, 99);
  assert.equal(addRow(shop, { items: '대하 1', name: '박철수', phone: '010-0000-0003', address: '대전시 자차구 카타로 3', boxes: 0 }, NOON).boxes, 1);
});

test('이름표는 글이 한 글자만 달라도 달라진다', () => {
  assert.equal(tagOf('a1,a2'), tagOf('a1,a2'));
  assert.notEqual(tagOf('a1,a2'), tagOf('a1,a3'));
  assert.notEqual(tagOf('a1|취소'), tagOf('a1|'));
});

/* ---------- 두 번째 검증(12-14)에서 나온 지적: 넘긴 문자, 손으로 넣은 줄, 이어 가는 알림 ---------- */

const threadOf = (shop, key = KEY) => threadsOf(shop).find((t) => t.key === key);

test('읽어 둔 주문이 있는 손님의 새 문자를 AI가 읽지 않고 넘기면, 그 줄에 "새 문자 확인 필요"가 붙어 마감을 막는다', async () => {
  // 새 문자가 "취소할게요"인데 AI가 읽지 못했거나 아직 읽지 않았다. 사장이 '주문이 없는 문자예요'로 넘긴다.
  // AI가 읽었다면 예전 줄은 새로 읽혀 바뀌었을 것이다. 넘기면 그대로 남으므로 사람이 확인하기 전에는 내보내지 않는다.
  for (const failFirst of [true, false]) {
    for (const strictMarks of [true, false]) {
      const shop = newShop({ strictMarks });
      receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
      await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
      receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '죄송한데 주문 취소할게요'));
      if (failFirst) await readAll(shop, EVENING, fakeAI({ [KEY]: new Error('거절') }).ai);
      assert.equal(skipThread(shop, KEY, EVENING, shownTag(shop, threadOf(shop))), true);
      const row = shop.rows[0];
      assert.deepEqual(row.marks, ['new_unread']);
      assert.equal(hasRed(row), true);
      assert.deepEqual(unreadRowsOf(shop, KEY).map((r) => r.id), [row.id]);
      assert.equal(closeOut(shop, EVENING).reason, 'maybe', '가게 설정과 상관없이 막는다');
      // 갈래 1: 취소였다. 빼면 나가지 않는다.
      const a = JSON.parse(JSON.stringify(shop));
      dropRow(a, row.id);
      assert.deepEqual(closeOut(a, EVENING).lines, []);
      // 갈래 2: 그대로 보낼 주문이다. 표시를 눌러 확인하면 나간다.
      assert.equal(dismissMark(shop, row.id, 'new_unread'), true);
      assert.deepEqual(closeOut(shop, EVENING).lines.map((l) => l[0]), ['갈치 2']);
    }
  }
});

test('넘길 때 사람이 손댄 줄, 맡아 둔 줄, 손으로 넣은 줄에는 AI가 읽었을 때처럼 노란 "새 문자 있음"이 붙는다', async () => {
  // 맡아 둔 주문: 14일에 읽혀 16일에 나갈 줄. 15일에 온 새 문자를 넘긴다.
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 16일에 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ ship_date: '2026-12-16' })] }).ai);
  closeOut(shop, EVENING);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-15T10:00:00', '죄송한데 주문 취소할게요'));
  skipThread(shop, KEY, NOON + DAY, shownTag(shop, threadOf(shop)));
  assert.deepEqual(shop.rows[0].marks.filter((m) => m === 'new_msg' || m === 'new_unread'), ['new_msg']);
  // 사람이 고친 줄: 같은 날 새 문자를 넘긴다
  const shop2 = newShop();
  receive(shop2, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(shop2, NOON, fakeAI({ [KEY]: [order()] }).ai);
  editRow(shop2, shop2.rows[0].id, { name: '김영자' }, NOON);
  receive(shop2, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '감사합니다'));
  skipThread(shop2, KEY, EVENING, shownTag(shop2, threadOf(shop2)));
  assert.deepEqual(shop2.rows[0].marks, ['new_msg']);
  assert.equal(closeOut(shop2, EVENING).ok, true, '노란 표시는 마감을 막지 않는다');
  // 지금 문자를 다 보고 손으로 넣은 줄에는 붙지 않는다 ('다 넣었어요'를 누른 평소의 길)
  const shop3 = newShop();
  receive(shop3, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  addRow(shop3, { threadKey: KEY, items: '갈치 2', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' }, NOON);
  skipThread(shop3, KEY, NOON, shownTag(shop3, threadOf(shop3)));
  assert.deepEqual(shop3.rows[0].marks, []);
  // 넘긴 뒤에 같은 것을 또 넘겨도(이미 읽힌 손님) 아무 일도 없다
  assert.equal(skipThread(shop3, KEY, NOON), false);
});

test('넘긴 줄은 그 문자까지 본 줄로 적는다. 확인한 뒤에 같은 문자를 또 넘겨도 표시가 다시 붙지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '감사합니다'));
  assert.equal(skipThread(shop, KEY, EVENING, shownTag(shop, threadOf(shop))), true);
  const row = shop.rows[0];
  assert.equal(row.seenSig, 'A1,A2', '줄에 어느 문자까지 봤는지 적는다 (화면의 단추가 이 값을 싣는다)');
  assert.equal(dismissMark(shop, row.id, 'new_unread'), true);
  // 사장이 '다시 읽기'를 눌렀는데 AI가 또 읽지 못해서 다시 넘긴다. 문자는 그대로다.
  rereadThread(shop, KEY, EVENING);
  await readAll(shop, EVENING, fakeAI({ [KEY]: new Error('거절') }).ai);
  assert.equal(skipThread(shop, KEY, EVENING, shownTag(shop, threadOf(shop))), true);
  assert.deepEqual(row.marks, [], '이미 확인한 문자라 표시가 다시 붙지 않는다');
  assert.equal(closeOut(shop, EVENING).ok, true);
});

test('뺀 줄이 보관 기간이 지나 지워져도 "뺀 주문과 비슷함"은 사람이 누를 때까지 남는다', async () => {
  const shop = newShop({ strictMarks: false, keepDays: 7 });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 28일에 보내주세요 김영희 서울시 가나구 다라로 12 301호'));
  receive(shop, sms('B1', '010-0000-0002', '2026-12-14T10:00:00', '전복 1'));
  const other = order({ recipient_name: '박철수', recipient_phone: '010-0000-0002', address: '부산시 마바구 사아로 7', items: '전복 1' });
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ ship_date: '2026-12-28' })], '01000000002': [other] }).ai);
  dropRow(shop, shop.rows.find((r) => r.custKey === KEY).id); // 전화로 취소를 받았다
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: [order({ ship_date: '2026-12-28', items: '갈치 2마리' })] }).ai);
  const again = shop.rows.find((r) => r.items === '갈치 2마리');
  assert.ok(again.marks.includes('maybe_dropped'));
  assert.equal(closeOut(shop, EVENING).ok, true); // 14일 마감: 28일 줄은 맡아 둔 주문으로 남는다
  purge(shop, NOON + 8 * DAY); // 뺀 줄이 지워진다
  assert.equal(shop.rows.some((r) => r.status === 'drop'), false);
  const d28 = at('2026-12-28T12:00:00');
  assert.equal(closeOut(shop, d28).reason, 'raised');
  assert.ok(again.marks.includes('maybe_dropped'), '표시가 사람 손 없이 사라지면 안 된다');
  assert.equal(closeOut(shop, d28).reason, 'maybe');
  dismissMark(shop, again.id, 'maybe_dropped');
  assert.deepEqual(closeOut(shop, d28).lines.map((l) => l[0]), ['갈치 2마리']);
});

test('뺀 주문이 출고일만 다르게 다시 읽혀도 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  dropRow(shop, shop.rows[0].id);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요 내일 보내주세요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: [order({ ship_date: '2026-12-15' })] }).ai);
  const again = shop.rows.find((r) => r.status !== 'drop');
  assert.ok(again.marks.includes('maybe_dropped'));
  closeOut(shop, EVENING);
  assert.equal(closeOut(shop, NOON + DAY).reason, 'raised');
  assert.equal(closeOut(shop, NOON + DAY).reason, 'maybe', '다음 날에도 사람이 고르기 전에는 나가지 않는다');
});

test('손으로 넣어 둔 손님의 새 문자를 AI가 통째로 다시 읽으면, 품목 글자가 달라도 "이미 받아 둔 주문일 수 있음"이 붙는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '칼치 2 김영희 서울시 가나구 다라로 12 301호'));
  const hand = addRow(shop, { threadKey: KEY, items: '칼치 2', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, threadOf(shop)));
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요. 전복도 1키로 같이요'));
  // AI는 품목을 다르게 적는다 (칼치와 대하처럼, 글자로 견줘서는 같은 주문인지 알 수 없다)
  await readAll(shop, EVENING, fakeAI({ [KEY]: [order({ items: '은갈치(대) 2' }), order({ items: '전복 1' })] }).ai);
  const fresh = shop.rows.filter((r) => r.source === 'ai');
  assert.deepEqual(fresh.map((r) => [r.marks.includes('maybe_same'), r.maybeOf]), [[true, hand.id], [true, hand.id]], '새로 읽힌 줄은 모두 사람이 고른다');
  assert.ok(hand.marks.includes('new_msg'), '손으로 넣은 줄에는 새 문자가 왔다고 알린다');
  assert.equal(closeOut(shop, EVENING).reason, 'maybe');
  // 사장이 고른다: 같은 주문은 빼고, 새 주문은 '다른 주문이에요'
  dropRow(shop, fresh[0].id);
  dismissMark(shop, fresh[1].id, 'maybe_same');
  assert.deepEqual(closeOut(shop, EVENING).lines.map((l) => l[0]).sort(), ['전복 1', '칼치 2']);
});

test('손으로 넣은 줄이 지난 문자(이미 정리된 문자)를 보고 넣은 것이면, 새 문자에서 읽힌 줄을 겹친다고 보지 않는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '칼치 2 20일에 보내주세요'));
  addRow(shop, { threadKey: KEY, items: '칼치 2', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', shipDate: '2026-12-20' }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, threadOf(shop)));
  closeOut(shop, EVENING); // 문자가 정리 끝이 된다. 손으로 넣은 줄은 맡아 둔 주문으로 남는다.
  receive(shop, sms('A2', '010-0000-0001', '2026-12-15T10:00:00', '전복 1키로 오늘 보내주세요'));
  await readAll(shop, NOON + DAY, fakeAI({ [KEY]: [order({ items: '전복 1' })] }).ai);
  const fresh = shop.rows.find((r) => r.source === 'ai');
  assert.equal(fresh.marks.includes('maybe_same'), false);
  assert.ok(shop.rows.find((r) => r.source === 'manual').marks.includes('new_msg'));
});

test('넣는 화면을 연 뒤에 온 문자는 "보고 넣은 문자"로 적지 않는다. 그 손님은 AI가 다시 읽는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  const shownSig = 'A1'; // 넣는 화면이 보여 준 문자
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T10:05:00', '아 죄송해요 취소할게요'));
  const r = addRow(shop, { threadKey: KEY, seen: shownSig, items: '갈치 2', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' }, NOON);
  assert.equal(r.seenSig, 'A1');
  assert.equal(enteredKeys(shop).has(KEY), false, '넣어 둔 손님으로 치지 않는다. 여러 손님을 읽을 때 건너뛰지 않는다');
  // AI가 읽는다 (취소라 주문이 없다고 읽었다). 손으로 넣은 줄에 새 문자가 왔다고 알린다.
  await readAll(shop, EVENING, fakeAI({ [KEY]: { orders: [], attention: '취소 요청' } }).ai);
  assert.ok(r.marks.includes('new_msg'));
  // 화면이 보여 준 문자가 지금 문자 그대로면 전처럼 다 본 것으로 적는다. 화면에 없던 이름표는 받지 않는다.
  const shop2 = newShop();
  receive(shop2, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  assert.equal(addRow(shop2, { threadKey: KEY, seen: 'A1', items: '갈치 2' }, NOON).seenSig, 'A1');
  assert.ok(enteredKeys(shop2).has(KEY));
  assert.equal(addRow(shop2, { threadKey: KEY, seen: 'A1,Z9,A1', items: '대하 1' }, NOON).seenSig, 'A1');
  assert.equal(addRow(shop2, { threadKey: KEY, seen: 'Z9', items: '전복 1' }, NOON).seenSig, '');
});

test('읽지 못하던 문자를 보면서 적는 사이에 AI가 읽어 냈으면, 손으로 넣는 줄에 "이미 받아 둔 주문일 수 있음"이 붙는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '칼치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('잠깐 멈춤') }).ai);
  // 사장이 넣는 화면을 열었다(읽지 못한 문자로 보인다). 그사이 예약 실행이 다시 읽어 냈다. 품목은 다르게 적혔다.
  await readAll(shop, NOON + 60000, fakeAI({ [KEY]: [order({ items: '은갈치(대) 2' })] }).ai);
  const hand = addRow(shop, { threadKey: KEY, seen: 'A1', wasOpen: true, items: '칼치 2', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' }, NOON + 120000);
  assert.deepEqual([hand.marks.includes('maybe_same'), hand.maybeOf], [true, shop.rows[0].id]);
  assert.equal(closeOut(shop, EVENING).reason, 'maybe');
  // 넣는 화면이 '이미 읽힌 문자'로 보여 준 것이면(사장이 줄을 보고 일부러 하나 더 넣는 것이면) 붙이지 않는다
  const again = addRow(shop, { threadKey: KEY, seen: 'A1', items: '전복 1', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' }, NOON + 180000);
  assert.deepEqual(again.marks, []);
});

test('손으로 넣은 줄도 어제나 오늘 내보낸 주문과 겹치면 "이미 내보낸 주문일 수 있음"이 붙는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  assert.equal(closeOut(shop, NOON).ok, true);
  // 같은 날 오후에 같은 주문을 전화로 또 받아 손으로 넣는다
  const again = addRow(shop, { items: '갈치 2', name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' }, EVENING);
  assert.deepEqual(again.marks, ['maybe_sent']);
  assert.equal(closeOut(shop, EVENING).reason, 'maybe');
});

test('"봤어요"를 누르지 않은 알림은 파일을 만들고 그 손님의 새 문자가 와서 읽힌 뒤에도 남는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '지난번 갈치가 상했어요. 환불해 주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: '환불 요청' } }).ai);
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '환불 요청', past: '' });
  assert.equal(closeOut(shop, EVENING).ok, true);
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '', past: '환불 요청' }, '파일을 만든 뒤에는 지난 문자의 알림으로 남는다');
  // 다음 날 그 손님의 새 문자가 왔다. 아직 읽지 않았을 때도 알림이 보인다.
  receive(shop, sms('A2', '010-0000-0001', '2026-12-15T10:00:00', '전복 1키로 주문할게요'));
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '', past: '환불 요청' });
  const before = shownTag(shop, threadOf(shop));
  // 읽다가 실패해도, 읽혀도 남는다
  await readAll(shop, NOON + DAY, fakeAI({ [KEY]: new Error('잠깐 멈춤') }).ai);
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '', past: '환불 요청' });
  await readAll(shop, NOON + DAY + 60000, fakeAI({ [KEY]: { orders: [order({ items: '전복 1' })], attention: '입금 계좌를 물어봄' } }).ai);
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '입금 계좌를 물어봄', past: '환불 요청' });
  assert.equal(shop.reads[KEY].carry, '환불 요청');
  // 이름표에도 들어간다: 알림이 바뀌기 전의 화면에서 누른 '봤어요'는 받지 않는다
  assert.equal(seenThread(shop, KEY, before), 'changed');
  // 같은 문자를 다시 읽으면 새 알림이 옛 알림을 대신하고(같은 문자에 대한 것이다), 이어 온 알림은 그대로다
  rereadThread(shop, KEY, NOON + DAY + 120000);
  await readAll(shop, NOON + DAY + 180000, fakeAI({ [KEY]: { orders: [order({ items: '전복 1' })], attention: '' } }).ai);
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '', past: '환불 요청' });
  // '봤어요'를 누르면 둘 다 거둔다
  assert.equal(seenThread(shop, KEY, shownTag(shop, threadOf(shop))), true);
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '', past: '' });
  assert.equal('carry' in shop.reads[KEY], false);
  assert.equal(seenThread(shop, KEY), false, '거둘 알림이 없으면 아무 일도 없다');
});

test('새 문자를 넘겨도 지난 문자의 알림은 남는다. 읽지 못하고 있을 때도 "봤어요"로 거둘 수 있다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '환불해 주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: '환불 요청' } }).ai);
  closeOut(shop, EVENING);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-15T10:00:00', '네 알겠습니다'));
  await readAll(shop, NOON + DAY, fakeAI({ [KEY]: new Error('거절') }).ai);
  skipThread(shop, KEY, NOON + DAY, shownTag(shop, threadOf(shop)));
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '', past: '환불 요청' });
  receive(shop, sms('A3', '010-0000-0001', '2026-12-15T11:00:00', '계좌 보내요'));
  await readAll(shop, NOON + DAY + 60000, fakeAI({ [KEY]: new Error('거절') }).ai);
  assert.equal(seenThread(shop, KEY, shownTag(shop, threadOf(shop))), true);
  assert.deepEqual(noticeOf(shop, threadOf(shop)), { now: '', past: '' });
  assert.ok(shop.reads[KEY].failed, '읽지 못했다는 기록은 그대로다');
});

test('AI가 적은 출고일이 두 달도 넘게 먼 날이면 "출고일 확인 필요"가 붙는다', () => {
  const thread = { key: KEY, phone: '010-0000-0001', msgs: [] };
  const far = rowFromAI(thread, order({ ship_date: '2027-12-16' }), '2026-12-14');
  assert.ok(far.marks.includes('check_date'));
  assert.equal(far.status, 'hold');
  // 두 달 안의 평일은 그대로 둔다 (2027-02-12는 금요일)
  assert.equal(FAR_SHIP_DAYS, 60);
  assert.equal(rowFromAI(thread, order({ ship_date: '2027-02-12' }), '2026-12-14').marks.includes('check_date'), false);
  assert.equal(rowFromAI(thread, order({ ship_date: '2027-02-15' }), '2026-12-14').marks.includes('check_date'), true);
});

test('AI의 답이 길이 한도에서 잘렸으면 받은 데까지만 쓰지 않고 읽지 못한 것으로 친다', async () => {
  const cut = { stop_reason: 'max_tokens', content: [{ type: 'tool_use', name: 'record_orders', input: { orders: [order()], summary: '', attention: '' } }] };
  assert.throws(() => extractResult(cut), (e) => e.code === 'long');
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  const res = await readAll(shop, NOON, async () => cut);
  assert.deepEqual([res.read, res.failed, shop.rows.length], [0, 1, 0]);
  assert.equal(closeOut(shop, EVENING).reason, 'failed');
});

test('출고일을 지워 오늘 보내면 "출고일 지정" 표시도 거둔다. 날짜를 다른 날로 바꾸면 남는다', async () => {
  const shop = newShop({ strictMarks: false });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 16일에 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ ship_date: '2026-12-16' })] }).ai);
  const row = shop.rows[0];
  assert.ok(row.marks.includes('ship_date'));
  editRow(shop, row.id, { shipDate: '2026-12-17' }, NOON);
  assert.ok(row.marks.includes('ship_date'));
  editRow(shop, row.id, { shipDate: '' }, NOON);
  assert.deepEqual([row.marks.includes('ship_date'), row.status], [false, 'today']);
});


/* ==========================================================================
   세 번째 검증(12-14, 두 번째 검증을 반영한 수정을 다른 에이전트가 다시 본 것)에서 나온 지적
   - 겹친다던 짝(손으로 넣은 줄과 AI가 읽은 줄)이 한쪽을 뺐다 되살린 뒤에 둘 다 표시 없이 나가지 않는다
   - '뺀 주문과 비슷함'이 뺀 줄을 되살렸다 다시 빼도 돌아온다
   - 손으로 넣었다가 뺀 주문을 AI가 다른 글자로 다시 읽어 내도 표시가 붙는다
   - 넣는 화면에 없던 새 문자가 이미 읽혔어도 넣은 줄에 표시가 붙는다
   - '봤어요'를 누르지 않은 알림이 읽기 실패와 넘기기를 거쳐도 남는다
   ========================================================================== */

const T3 = (shop) => threadsOf(shop).find((t) => t.key === KEY);
const FULL3 = { name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' };
const itemsOut = (res) => (res.lines || []).map((l) => l[0]);

// 읽지 못한 문자를 보고 손으로 넣고 끝낸 손님에게서 새 문자가 와서, AI가 품목을 다른 글자로 읽어 낸 모습
async function handThenAI(handAddress) {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3, address: handAddress, seen: 'A1', wasOpen: true }, NOON);
  assert.equal(skipThread(shop, KEY, NOON, shownTag(shop, T3(shop))), true);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }).ai);
  const read = shop.rows.find((r) => r.source === 'ai');
  assert.deepEqual([read.marks.includes('maybe_same'), read.maybeOf], [true, hand.id]);
  return { shop, hand, read };
}

for (const [name, address] of [['주소 글자가 같을 때', FULL3.address], ['주소를 조금 다르게 적었을 때', '서울시 가나구 다라로 12, 301호']]) {
  test(`손으로 넣은 줄을 뺐다가 되살리면 AI가 읽은 줄과의 겹침 표시가 돌아온다: ${name}`, async () => {
    const { shop, hand, read } = await handThenAI(address);
    dropRow(shop, hand.id); // 상대가 빠졌으니 AI 줄의 표시는 거둬진다
    assert.equal(read.marks.includes('maybe_same'), false);
    restoreRow(shop, hand.id, NOON); // 잘못 눌러서 되살렸다. 품목 글자가 달라서 다시 견줘서는 안 걸리는 짝이다
    assert.deepEqual([read.marks.includes('maybe_same'), read.maybeOf], [true, hand.id], '표시가 돌아와야 한다');
    assert.equal(read.marks.filter((m) => m === 'maybe_same').length, 1);
    const res = closeOut(shop, NOON);
    assert.equal(res.reason, 'maybe', `같은 주문이 두 번 나갔다: ${JSON.stringify(itemsOut(res))}`);
  });
}

test('손으로 넣은 줄을 뺀 채로 두면 AI가 읽은 줄은 표시 없이 나간다 (겹친 둘 가운데 하나를 고른 것이다)', async () => {
  const { shop, hand } = await handThenAI(FULL3.address);
  dropRow(shop, hand.id);
  assert.deepEqual(itemsOut(closeOut(shop, NOON)), ['대하 1kg']);
});

test('적는 사이에 AI가 읽어 낸 줄을 뺐다가 되살려도 손으로 넣은 줄의 겹침 표시가 돌아온다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const seen = sigOf(T3(shop)); // 넣는 화면을 열었다
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }).ai); // 그사이 AI가 읽어 냈다
  const read = shop.rows[0];
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3, address: '서울시 가나구 다라로 12, 301호', seen, wasOpen: true }, NOON);
  assert.deepEqual([hand.marks, hand.maybeOf], [['maybe_same'], read.id]);
  dropRow(shop, read.id);
  assert.deepEqual(hand.marks, []);
  restoreRow(shop, read.id, NOON);
  assert.deepEqual([hand.marks, hand.maybeOf], [['maybe_same'], read.id]);
  assert.equal(closeOut(shop, NOON).reason, 'maybe');
});

test('사람이 다른 주문이라고 확인한 짝은 한쪽을 뺐다 되살려도 표시가 돌아오지 않는다', async () => {
  const { shop, hand, read } = await handThenAI('서울시 가나구 다라로 12, 301호');
  assert.equal(dismissMark(shop, read.id, 'maybe_same'), true); // "다른 주문이에요"
  assert.equal(read.maybeOf, 0);
  dropRow(shop, hand.id);
  restoreRow(shop, hand.id, NOON);
  assert.equal(read.marks.includes('maybe_same'), false);
  dismissMark(shop, hand.id, 'new_msg');
  assert.deepEqual(itemsOut(closeOut(shop, NOON)), ['새우 1', '대하 1kg']);
});

test('겹친다던 줄이 뺀 채로 지워지면 짝도 잊는다 (지워진 줄을 가리킨 채 남지 않는다)', async () => {
  const { shop, hand, read } = await handThenAI(FULL3.address);
  dropRow(shop, hand.id);
  assert.deepEqual(read.pairs.map((p) => p[0]), [hand.id], '뺀 동안에는 짝을 기억한다');
  shop.rows = shop.rows.filter((r) => r !== hand); // 보관 기간이 지나 지워졌다
  crossMarks(shop);
  assert.deepEqual([read.maybeOf, read.marks.includes('maybe_same'), read.pairs], [0, false, []]);
});

// 뺀 줄이 있는 손님의 새 문자가 와서 다시 읽힌 줄에 '뺀 주문과 비슷함'이 붙은 모습
async function droppedThenAgain() {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const first = shop.rows[0];
  dropRow(shop, first.id); // 손님이 전화로 취소했다
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const again = shop.rows.find((r) => r.id !== first.id);
  assert.deepEqual(again.marks.filter((m) => BLOCKING.includes(m)), ['maybe_dropped']);
  return { shop, first, again };
}

test('뺀 줄을 되살렸다가 다시 빼면, 다시 읽혀 나온 줄의 "뺀 주문과 비슷함"이 돌아온다', async () => {
  const { shop, first, again } = await droppedThenAgain();
  restoreRow(shop, first.id, NOON); // 잘못 눌렀다
  assert.deepEqual(again.marks.filter((m) => BLOCKING.includes(m)), ['maybe_same']);
  dropRow(shop, first.id);          // 바로 되돌렸다. 처음(뺀 줄과 '뺀 주문과 비슷함')과 같아야 한다
  assert.deepEqual([again.marks.filter((m) => BLOCKING.includes(m)), again.droppedOf, again.maybeOf], [['maybe_dropped'], first.id, 0]);
  const res = closeOut(shop, NOON);
  assert.equal(res.reason, 'maybe', `사람이 확인한 적 없는 줄이 나갔다: ${JSON.stringify(itemsOut(res))}`);
  // 한 번 더 오가도 같다
  restoreRow(shop, first.id, NOON);
  assert.deepEqual(again.marks.filter((m) => BLOCKING.includes(m)), ['maybe_same']);
  dropRow(shop, first.id);
  assert.deepEqual(again.marks.filter((m) => BLOCKING.includes(m)), ['maybe_dropped']);
  // 사람이 "새 주문이에요"를 누르면 나간다
  assert.equal(dismissMark(shop, again.id, 'maybe_dropped'), true);
  assert.deepEqual(itemsOut(closeOut(shop, NOON)), ['갈치 2']);
});

test('뺀 줄을 되살린 뒤 사람이 다른 주문이라고 확인했으면, 그 줄을 다시 빼도 표시가 돌아오지 않는다', async () => {
  const { shop, first, again } = await droppedThenAgain();
  restoreRow(shop, first.id, NOON);
  assert.equal(dismissMark(shop, again.id, 'maybe_same'), true);
  assert.deepEqual([again.maybeOf, again.droppedOf], [0, 0]);
  dropRow(shop, first.id);
  assert.deepEqual(again.marks.filter((m) => BLOCKING.includes(m)), []);
  assert.deepEqual(itemsOut(closeOut(shop, NOON)), ['갈치 2']);
});

test('손으로 넣었다가 뺀 주문을 AI가 다른 글자로 다시 읽어 내면 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3, seen: 'A1', wasOpen: true }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, T3(shop)));
  dropRow(shop, hand.id); // 손님이 전화로 취소했다
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }).ai);
  const read = shop.rows.find((r) => r.source === 'ai');
  assert.deepEqual([read.marks.includes('maybe_dropped'), read.droppedOf], [true, hand.id]);
  const res = closeOut(shop, NOON);
  assert.equal(res.reason, 'maybe', `뺀 주문이 표시 없이 나갔다: ${JSON.stringify(itemsOut(res))}`);
  // 손님이 다시 보내 달라고 한 것이면 사람이 눌러서 내보낸다
  dismissMark(shop, read.id, 'maybe_dropped');
  assert.deepEqual(itemsOut(closeOut(shop, NOON)), ['대하 1kg']);
});

// 12-14 네 번째 검증 뒤에 바꿨다: 전에는 살아 있는 손 줄하고만 짝지었다. 그래서 두 곳 가운데 한 곳을 뺀 손님의
// 다시 읽힌 줄이 남은 곳을 가리켜, '다른 주문이에요'를 누르면 취소된 주문이 나갔다. 이제는 주소로 가리지 못하면 둘 다와 짝짓는다.
test('손으로 넣은 줄이 살아 있는 것과 뺀 것이 같이 있고 주소로 가리지 못하면 둘 다와 짝짓는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const wrong = addRow(shop, { threadKey: KEY, items: '새우 10', ...FULL3, seen: 'A1', wasOpen: true }, NOON);
  dropRow(shop, wrong.id); // 잘못 적어서 뺐다
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3, seen: 'A1', wasOpen: true }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, T3(shop)));
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }).ai);
  const read = shop.rows.find((r) => r.source === 'ai');
  assert.deepEqual([read.marks.filter((m) => BLOCKING.includes(m)).sort(), read.maybeOf, read.droppedOf], [['maybe_dropped', 'maybe_same'], hand.id, wrong.id]);
  // AI가 읽은 줄을 빼면 끝난다. 손 줄을 빼고 AI 줄을 남기면 '뺀 주문과 비슷함'을 한 번 더 확인해야 나간다.
  const s1 = structuredClone(shop);
  dropRow(s1, read.id); dismissMark(s1, hand.id, 'new_msg');
  assert.deepEqual(closeOut(s1, NOON).lines.map((l) => l[0]), ['새우 1']);
  dropRow(shop, hand.id);
  assert.deepEqual(read.marks.filter((m) => BLOCKING.includes(m)), ['maybe_dropped']);
});

test('지난 마감에서 손으로 넣었다가 뺀 줄과는 견주지 않는다 (그 손님의 새 주문에 표시가 붙지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3, seen: 'A1', wasOpen: true }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, T3(shop)));
  dropRow(shop, hand.id);
  assert.equal(closeOut(shop, NOON).ok, true); // 문자가 정리됐다
  receive(shop, sms('A2', '010-0000-0001', '2026-12-15T10:00:00', '병어 3 보내주세요'));
  await readAll(shop, NOON + DAY, fakeAI({ [KEY]: [order({ items: '병어 3' })] }).ai);
  const read = shop.rows.find((r) => r.source === 'ai');
  assert.deepEqual(read.marks.filter((m) => BLOCKING.includes(m)), []);
});

test('넣는 화면을 연 뒤에 온 문자가 이미 읽혔으면, 넣은 줄에 바로 "이 손님의 새 문자 있음"이 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [] } }).ai); // 주문이 없다고 읽혔다. 사장이 보고 직접 넣으려 한다
  const seen = sigOf(T3(shop)); // 넣는 화면을 열었다 (A1만 보인다)
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '죄송해요 취소할게요'));
  await readAll(shop, NOON + 1000, fakeAI({ [KEY]: { orders: [], attention: '취소한다고 해요' } }).ai); // 예약 실행이 먼저 읽었다
  assert.equal(pendingThreads(shop).some((t) => t.key === KEY), false, '그 손님은 이미 읽힌 손님이라 다시 읽히지 않는다');
  const hand = addRow(shop, { threadKey: KEY, items: '대하 1', ...FULL3, seen, wasOpen: false }, NOON + 2000);
  // 나중에 표시를 붙여 줄 읽기가 없으므로 지금 붙인다
  assert.deepEqual([hand.marks, hand.seenSig], [['new_msg'], 'A1,A2']);
});

test('넣는 화면에 보인 문자 그대로면 표시가 붙지 않는다. 새 문자가 아직 안 읽혔으면 읽힐 때 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [] } }).ai);
  const seen = sigOf(T3(shop));
  const one = addRow(shop, { threadKey: KEY, items: '대하 1', ...FULL3, seen, wasOpen: false }, NOON);
  assert.deepEqual([one.marks, one.seenSig], [[], 'A1']);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '하나 더요'));
  const two = addRow(shop, { threadKey: KEY, items: '병어 2', ...FULL3, address: '부산시 마바구 사아로 7', seen, wasOpen: false }, NOON); // 아직 안 읽힌 새 문자
  assert.deepEqual([two.marks, two.seenSig], [[], 'A1'], '곧 읽힐 손님이라 지금은 붙이지 않는다');
  await readAll(shop, NOON + 1000, fakeAI({ [KEY]: { orders: [] } }).ai);
  assert.ok(one.marks.includes('new_msg') && two.marks.includes('new_msg'), '읽히면서 붙는다');
});

test('같은 마감 안에서 "봤어요"를 누르지 않은 알림은 새 문자의 읽기가 실패해도, 그 문자를 넘겨도 남는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '어제 받은 갈치가 상했어요 환불해 주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: '환불 요청' } }).ai);
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '환불 요청', past: '' });
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '네'));
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '', past: '' }, '새 문자가 아직 안 읽힌 동안에는 보이지 않는다 (곧 다시 읽혀 새 알림으로 바뀐다)');
  await readAll(shop, NOON + 1000, fakeAI({ [KEY]: new Error('거절') }).ai);
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '', past: '환불 요청' }, '읽지 못한 동안에도 보인다');
  await readAll(shop, NOON + 2000, fakeAI({ [KEY]: new Error('거절') }).ai); // 실패가 이어져도 같다
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '', past: '환불 요청' });
  assert.equal(skipThread(shop, KEY, NOON + 3000, shownTag(shop, T3(shop))), true);
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '', past: '환불 요청' }, '넘긴 뒤에도 남는다');
  assert.equal(shop.reads[KEY].carry, '환불 요청');
  // '봤어요'를 누르면 사라진다
  assert.equal(seenThread(shop, KEY, shownTag(shop, T3(shop))), true);
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '', past: '' });
});

test('읽기가 실패했다가 다시 읽히면 알림은 새로 읽은 것 하나만 남는다 (두 번 보이지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '환불해 주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: '환불 요청' } }).ai);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '전화 주세요'));
  await readAll(shop, NOON + 1000, fakeAI({ [KEY]: new Error('거절') }).ai);
  await readAll(shop, NOON + 2000, fakeAI({ [KEY]: { orders: [], attention: '환불을 바라고 전화를 기다려요' } }).ai);
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '환불을 바라고 전화를 기다려요', past: '' });
  // '다시 읽기'를 눌러 다시 읽을 차례가 된 동안에도 먼젓번 알림이 보이고, 읽히면 새것으로 바뀐다
  rereadThread(shop, KEY, NOON + 3000);
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '', past: '환불을 바라고 전화를 기다려요' });
  await readAll(shop, NOON + 4000, fakeAI({ [KEY]: { orders: [] } }).ai);
  assert.deepEqual(noticeOf(shop, T3(shop)), { now: '', past: '' }, '다시 읽은 결과에 알림이 없으면 없는 것이다');
});

test('이어 온 알림이 길면 알림마다 첫머리를 남기고 긴 알림의 뒤를 덜어 내 줄임표를 붙인다. 글자가 반으로 갈리지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  // 알림 하나는 받을 때 280자에서 잘리므로(read.js의 ATTENTION_MAX), 마감 세 번에 걸친 알림 셋이 이어져 600자를 넘게 한다.
  // 앞의 둘은 그림 글자로만 채워서, 어디서 덜어 내도 그림 글자의 한가운데가 갈릴 수 있게 한다.
  const says = ['😀'.repeat(270), '😀'.repeat(270), `${'가'.repeat(260)}😀끝까지 봐 주세요`];
  for (const [i, attention] of says.entries()) {
    receive(shop, sms(`A${i + 1}`, '010-0000-0001', `2026-12-1${4 + i}T10:00:00`, '환불해 주세요'));
    await readAll(shop, NOON + i * DAY, fakeAI({ [KEY]: { orders: [], attention } }).ai);
    assert.equal(closeOut(shop, NOON + i * DAY).ok, true);
  }
  receive(shop, sms('A4', '010-0000-0001', '2026-12-17T10:00:00', '네'));
  await readAll(shop, NOON + 3 * DAY, fakeAI({ [KEY]: { orders: [] } }).ai);
  const past = noticeOf(shop, T3(shop)).past;
  // 12-14 다섯 번째 검증 뒤: 이어 둔 글의 앞쪽을 통째로 덜어 내면 가장 오래된 알림의 첫머리(무엇에 대한 알림인지)가 사라진다.
  // 알림 셋이 모두 남고, 넘친 만큼 가장 긴 알림의 뒤가 덜어진다. 이어 둔 글은 600자 안이다.
  const notes = past.split(' / ');
  assert.equal(notes.length, 3, past.slice(0, 40));
  assert.ok(notes[0].startsWith('😀') && notes[0].endsWith('…'), notes[0].slice(-5));
  assert.ok(notes[2].endsWith('😀끝까지 봐 주세요'), notes[2].slice(-20));
  assert.ok(Array.from(shop.reads[KEY].carry).length <= 600);
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(past), false, '짝 잃은 글자가 없다');
  // 짧은 알림은 그대로다
  const small = newShop();
  receive(small, sms('B1', '010-0000-0001', '2026-12-14T10:00:00', '환불해 주세요'));
  await readAll(small, NOON, fakeAI({ [KEY]: { orders: [], attention: '환불 요청' } }).ai);
  closeOut(small, NOON);
  receive(small, sms('B2', '010-0000-0001', '2026-12-15T10:00:00', '네'));
  await readAll(small, NOON + DAY, fakeAI({ [KEY]: { orders: [] } }).ai);
  assert.equal(noticeOf(small, T3(small)).past, '환불 요청');
});

test('모델이 다룰 수 있는 양에 걸려 잘린 답도 읽지 못한 것으로 친다', () => {
  const data = { stop_reason: 'model_context_window_exceeded', content: [{ type: 'tool_use', name: 'record_orders', input: { orders: [order()], summary: '', attention: '' } }] };
  assert.throws(() => extractResult(data), (e) => e.code === 'long');
});

/* ---------- 일부러 망가뜨려 봤을 때 있던 시험이 잡지 못한 자리 ---------- */

test('뺀 줄은 넘기기가 건드리지 않는다: 넘긴 뒤 다시 읽혀도 "보내 달라"는 주문이 표시를 달고 들어온다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  dropRow(shop, shop.rows[0].id);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T11:00:00', '아니에요 그냥 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  skipThread(shop, KEY, NOON, shownTag(shop, T3(shop))); // 사장이 잘못 넘겼다
  assert.deepEqual([shop.rows[0].seenSig, shop.rows[0].marks], ['A1', []], '뺀 줄에는 본 문자도 표시도 바뀌지 않는다');
  rereadThread(shop, KEY, NOON); // 다시 읽혔다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }).ai);
  const again = shop.rows.find((r) => r.status !== 'drop');
  assert.ok(again && again.marks.includes('maybe_dropped'), '뺀 줄이 A2까지 본 것으로 적히면 같은 주문으로 쳐서 새 줄이 들어오지 않는다 (주문이 빠진다)');
});

test('손으로 넣은 줄이 둘이고 AI가 읽은 줄도 둘이면 하나씩 짝지어진다 (한 줄에 몰리지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '새우 1 서울로, 병어 2 부산으로'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const m1 = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3, seen: 'A1', wasOpen: true }, NOON);
  const m2 = addRow(shop, { threadKey: KEY, items: '병어 2', ...FULL3, address: '부산시 마바구 사아로 7', seen: 'A1', wasOpen: true }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, T3(shop)));
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1' }), order({ items: '덕자 2', address: '부산시 마바구 사아로 7' })] }).ai);
  const read = shop.rows.filter((r) => r.source === 'ai');
  assert.deepEqual(read.map((r) => r.maybeOf), [m1.id, m2.id]);
  // 둘째 손 줄을 빼면 둘째 AI 줄의 표시만 거둬진다
  dropRow(shop, m2.id);
  assert.deepEqual(read.map((r) => r.marks.includes('maybe_same')), [true, false]);
});

test('손으로 넣었다가 뺀 줄이 둘이고 AI가 읽은 줄도 둘이면 하나씩 짝지어진다 (한 줄에 몰리지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '새우 1 서울로, 병어 2 부산으로'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }).ai);
  const m1 = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3, seen: 'A1', wasOpen: true }, NOON);
  const m2 = addRow(shop, { threadKey: KEY, items: '병어 2', ...FULL3, address: '부산시 마바구 사아로 7', seen: 'A1', wasOpen: true }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, T3(shop)));
  dropRow(shop, m1.id); // 손님이 전화로 둘 다 취소했다
  dropRow(shop, m2.id);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1' }), order({ items: '덕자 2', address: '부산시 마바구 사아로 7' })] }).ai);
  const read = shop.rows.filter((r) => r.source === 'ai');
  assert.deepEqual(read.map((r) => [r.marks.includes('maybe_dropped'), r.droppedOf]), [[true, m1.id], [true, m2.id]]);
  // 둘째 뺀 줄을 되살리면 둘째 AI 줄만 '이미 받아 둔 주문일 수 있음'으로 바뀐다
  restoreRow(shop, m2.id, NOON);
  assert.deepEqual(read.map((r) => r.marks.filter((m) => BLOCKING.includes(m))), [['maybe_dropped'], ['maybe_same']]);
});

test('지난(정리된) 문자를 보고 손으로 넣었다가 뺀 줄과는 견주지 않는다 (새 문자의 다른 주문에 표시가 붙지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '저번에 말한 그거 하나 더요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [] }).ai);
  assert.equal(closeOut(shop, EVENING).ok, true); // 문자가 정리됐다
  // 다음 날 사장이 지난 문자를 보고 주문을 넣었다가, 아니다 싶어 뺐다 (이 줄은 마감 전 문자를 하나도 보지 않았다)
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL3 }, NOON + DAY);
  assert.equal(hand.seenSig, '');
  dropRow(shop, hand.id);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-15T13:00:00', '병어 3 보내주세요'));
  await readAll(shop, NOON + DAY, fakeAI({ [KEY]: [order({ items: '병어 3' })] }).ai);
  const read = shop.rows.find((r) => r.source === 'ai');
  assert.deepEqual([read.marks.filter((m) => BLOCKING.includes(m)), read.droppedOf], [[], 0]);
});

/* ---------- 세 번째 검증(캡처 쪽): 한 번의 읽기에서 같은 주문이 두 줄로 읽혔을 때 ---------- */

const SHOT_KEY = 'sverify3shot';
const shot = (id, time, pages = 2) => ({ id, from: SHOT_KEY, to: '', type: 'shot', body: '', media: Array.from({ length: pages }, () => ({ url: '' })), at: at(time) });
const blocking = (r) => r.marks.filter((m) => BLOCKING.includes(m));

test('겹치게 나눠 올린 캡처에서 같은 주문이 두 줄로 읽히면 둘째 줄에 막는 표시가 붙는다 (두 번 나가지 않는다)', async () => {
  const shop = newShop();
  receive(shop, shot('shot-1', '2026-12-14T10:00:00'));
  // 겹친 자리의 말풍선을 두 번 읽었다. 둘째는 품목을 조금 달리 적었다. 셋째는 다른 손님의 주문이다.
  const kakao = { recipient_phone: '010-0000-0021', nickname: '영희네' };
  await readAll(shop, NOON, fakeAI({ [SHOT_KEY]: [order(kakao), order({ ...kakao, items: '갈치 2박스' }), order({ recipient_name: '박철수', recipient_phone: '010-0000-0022', address: '부산시 마바구 사아로 7', items: '갈치 2' })] }).ai);
  const [first, second, other] = shop.rows;
  assert.deepEqual([blocking(first), blocking(second), blocking(other)], [[], ['maybe_same'], []]);
  assert.equal(second.maybeOf, first.id, '앞 줄을 짝으로 적어 둔다');
  assert.equal(closeOut(shop, NOON).reason, 'maybe', '표시가 남아 있으면 파일이 막힌다');
  // 앞 줄을 빼면 표시가 거둬지고, 되살리면 돌아온다
  dropRow(shop, first.id);
  assert.deepEqual(blocking(second), []);
  restoreRow(shop, first.id, NOON);
  assert.deepEqual(blocking(second), ['maybe_same']);
  // 둘째 줄을 빼면 한 번만 나간다
  dropRow(shop, second.id);
  assert.equal(closeOut(shop, NOON).lines.length, 2);
});

test('손님이 같은 문자를 두 번 보내 두 줄로 읽혀도 막는 표시가 붙고, 따로 보낼 주문이면 눌러서 내보낸다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T10:03:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }).ai);
  assert.deepEqual(shop.rows.map(blocking), [[], ['maybe_same']]);
  assert.equal(closeOut(shop, NOON).reason, 'maybe');
  dismissMark(shop, shop.rows[1].id, 'maybe_same');
  assert.equal(closeOut(shop, NOON).lines.length, 2);
});

test('같은 읽기의 두 줄이어도 받는 주소나 품목이나 출고일이 다르면 표시를 붙이지 않는다', async () => {
  const twoRows = async (a, b) => {
    const shop = newShop();
    receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '주문이요'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order(a), order(b)] }).ai);
    return shop.rows.map(blocking);
  };
  const none = [[], []];
  // 한 손님이 두 곳으로 같은 물건을 보낸다 (흔하다)
  assert.deepEqual(await twoRows({}, { recipient_name: '박철수', address: '부산시 마바구 사아로 7' }), none);
  // 같은 집이지만 호수가 다르다
  assert.deepEqual(await twoRows({}, { address: '서울시 가나구 다라로 12 302호' }), none);
  // 같은 곳으로 다른 물건
  assert.deepEqual(await twoRows({}, { items: '고등어 1' }), none);
  // 같은 곳으로 같은 물건을 다른 날에 (두 날짜가 다 적혀 있다)
  assert.deepEqual(await twoRows({ ship_date: '2026-12-16' }, { ship_date: '2026-12-18' }), none);
  // 한쪽만 날짜가 적혀 있으면 같은 말을 한쪽에서만 날짜로 읽은 것일 수 있다. 막는다 (12-14 네 번째 검증 뒤에 바꿈)
  assert.deepEqual(await twoRows({}, { ship_date: '2026-12-18' }), [[], ['maybe_same']]);
  // 견줘 볼 것: 주소의 빈칸과 '동', '호' 글자만 다른 것은 같은 곳이다
  assert.deepEqual(await twoRows({}, { address: '서울시 가나구  다라로 12, 301' }), [[], ['maybe_same']]);
});

test('주소가 없는 두 줄은 받는 사람 이름이 같을 때만 같은 주문으로 본다 (보낸 번호로 채운 번호만 같아서는 걸리지 않는다)', async () => {
  const twoRows = async (a, b) => {
    const shop = newShop();
    receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 두 군데요 주소는 다시 보낼게요'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '', recipient_phone: '', ...a }), order({ address: '', recipient_phone: '', ...b })] }).ai);
    return shop.rows.map(blocking);
  };
  assert.deepEqual(await twoRows({}, {}), [[], ['maybe_same']], '이름까지 같다');
  assert.deepEqual(await twoRows({ recipient_name: '' }, { recipient_name: '' }), [[], []], '이름이 없다 (두 곳으로 보낼 주문일 수 있다)');
  assert.deepEqual(await twoRows({}, { recipient_name: '박철수' }), [[], []], '이름이 다르다');
  assert.deepEqual(await twoRows({ recipient_phone: '010-0000-0031' }, { recipient_phone: '010-0000-0032' }), [[], []], '이름은 같아도 받는 번호가 다르다');
  // 한쪽에만 주소가 있으면 같은 곳인지 알 수 없다. 걸지 않는다 (빈 줄은 빈칸 때문에 어차피 막힌다)
  assert.deepEqual(await twoRows({ address: '서울시 가나구 다라로 12 301호' }, {}), [[], []]);
});

// 12-14 네 번째 검증 뒤에 바꿨다: 전에는 다른 겹침 표시가 이미 붙은 줄은 건드리지 않았다. 그래서 두 줄 다 '이미 내보낸 주문'만 달고,
// 단골이라 둘 다 '새 주문이에요'를 누르면 같은 주문이 두 번 나갔다. 이제는 그런 줄도 서로 짝으로 적는다.
test('같은 읽기의 세 줄이 모두 같으면 뒤의 두 줄에 표시가 붙고, 다른 겹침 표시가 붙은 줄끼리도 서로 짝으로 적는다', async () => {
  const shop = newShop();
  receive(shop, shot('shot-1', '2026-12-14T10:00:00', 3));
  await readAll(shop, NOON, fakeAI({ [SHOT_KEY]: [order(), order(), order()] }).ai);
  assert.deepEqual(shop.rows.map((r) => [blocking(r), r.maybeOf]), [[[], 0], [['maybe_same'], shop.rows[0].id], [['maybe_same'], shop.rows[0].id]]);
  // 어제 내보낸 주문과 같은 줄 둘: 둘 다 '이미 내보낸 주문'이 붙고, 뒤 줄에는 앞 줄과 같은 주문일 수 있다는 표시도 붙는다
  const next = newShop();
  receive(next, sms('B1', '010-0000-0001', '2026-12-13T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(next, NOON - DAY, fakeAI({ [KEY]: [order()] }).ai);
  assert.equal(closeOut(next, NOON - DAY).ok, true);
  receive(next, shot('shot-2', '2026-12-14T10:00:00'));
  await readAll(next, NOON, fakeAI({ [SHOT_KEY]: [order(), order()] }).ai);
  assert.deepEqual(live(next).map(blocking), [['maybe_sent'], ['maybe_sent', 'maybe_same']]);
  // 단골이라 둘 다 '새 주문이에요'를 눌러도, 둘이 같은 주문인지는 따로 남아 파일을 막는다
  for (const r of live(next)) dismissMark(next, r.id, 'maybe_sent');
  assert.equal(closeOut(next, NOON).reason, 'maybe');
});

test('채점에 쓰는 줄에도 같은 표시가 붙는다 (진짜 AI가 겹친 자리를 두 번 읽으면 막히는지 잴 수 있게)', () => {
  const shop = newShop();
  receive(shop, shot('shot-1', '2026-12-14T10:00:00'));
  const thread = threadsOf(shop).find((t) => t.key === SHOT_KEY);
  const rows = rowsOfAnswer(shop, thread, { orders: [order(), order(), order({ address: '부산시 마바구 사아로 7' })] }, NOON);
  assert.deepEqual(rows.map(blocking), [[], ['maybe_same'], []]);
  assert.equal(shop.rows.length, 0, '가게 자료는 건드리지 않는다');
});
