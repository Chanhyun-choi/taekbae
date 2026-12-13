// 다른 에이전트의 검증(12-14)에서 나온 지적 가운데 규칙(src/core) 쪽의 시험.
// 뺐다가 되살린 줄의 겹침 표시, 뺀 주문이 다시 읽혀 되살아나는 것, 손댄 줄의 손님이 보낸 새 문자,
// 화면에 없던 문자를 넘기는 것, 잠깐의 실패를 세지 않는 것, 없는 날짜와 줄바꿈과 박스 수를 지킨다.
// 서버 쪽 시험은 tests/worker/verify.test.js에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, receivePaste, askAll, applyAnswers, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, skipThread, seenThread, rereadThread, shownTag, threadsOf, pendingSplit, purge, addRow, crossMarks } from '../src/core/shop.js';
import { rowFromAI, flagsOf, exportLine, hasRed, BLOCKING, DISMISSABLE } from '../src/core/rows.js';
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
  assert.ok(first.marks.includes('maybe_same'), '되살린 줄에 겹침 표시가 다시 붙어야 한다');
  assert.equal(first.maybeOf, second.id);
  assert.equal(closeOut(shop, NOON).reason, 'maybe', '표시가 남아 있는 동안은 파일이 막힌다');
  // 사람이 다른 주문이라고 확인하면 나간다
  dismissMark(shop, first.id, 'maybe_same');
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

test('똑같이 다시 읽힌 뺀 주문은 넣지 않는다. 한 손님이 두 곳으로 보낸 주문 가운데 한 곳을 빼도 남은 곳은 걸리지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2는 서울 집으로, 갈치 3은 부산 어머니께'));
  const two = [order(), order({ recipient_name: '박순자', recipient_phone: '010-0000-0002', address: '부산시 마바구 사아로 7', items: '갈치 3' })];
  await readAll(shop, NOON, fakeAI({ [KEY]: two }).ai);
  dropRow(shop, shop.rows[0].id);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '입금했어요'));
  await readAll(shop, EVENING, fakeAI({ [KEY]: two }).ai);
  const rows = live(shop);
  assert.deepEqual(rows.map((r) => [r.items, r.status]), [['갈치 2', 'drop'], ['갈치 3', 'today']], '뺀 줄은 그대로 빠져 있고 두 벌이 되지 않는다');
  assert.equal(rows[1].marks.includes('maybe_dropped'), false, '주소가 다른 주문까지 걸면 표시가 남발된다');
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
  fresh.marks = ['maybe_dropped']; fresh.droppedOf = sent.id;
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
