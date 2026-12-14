// 네 번째 검증(12-14, 세 번째 검증을 반영한 수정을 다른 에이전트가 다시 본 것)에서 나온 지적의 규칙(src/core) 쪽 시험.
// 지킬 것:
//   같은 주문일 수 있는 줄이 셋 넘게 얽혀도, 한 줄을 빼거나 다시 읽혀 바뀌어도 남은 줄끼리의 겹침을 잊지 않는다 (짝을 여럿 적는다)
//   같은 읽기의 두 줄은 다른 겹침 표시(이미 내보낸 주문, 뺀 주문과 비슷함)가 붙어 있어도 서로 짝으로 적는다
//   손으로 넣은 줄 가운데 뺀 줄이 있으면, 다시 읽힌 줄은 주소가 비슷한 손 줄과 짝짓는다 (취소된 주문이 나가지 않게)
//   뺐다 되살렸다 다시 빼는 사이에 다시 읽혀도 '뺀 주문과 비슷함'이 돌아온다
//   넣는 화면을 연 뒤에 AI가 같은 문자를 읽어 만든 줄과 손으로 넣는 줄을 견준다 (내보낸 뒤여도)
//   같은 읽기의 두 줄은 주소 앞뒤가 잘렸거나, 시·도 이름 표기만 다르거나, 한쪽만 출고일이 있어도 같은 곳으로 본다
//   사람이 '다른 주문이에요'로 확인한 짝은 다시 묻지 않는다
//   같은 알림이 두 칸에 두 번 보이지 않고, 긴 알림의 첫머리가 이어 두다가 덜어지지 않는다
// 서버(화면과 요청) 쪽 시험은 tests/worker/verify4.test.js에 있다. 지어낸 손님과 가짜 AI만 쓴다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, skipThread, rereadThread, shownTag, sigOf, threadsOf, addRow, noticeOf, crossMarks, purge, rowsOfAnswer } from '../src/core/shop.js';
import { BLOCKING } from '../src/core/rows.js';
import { sameSpot, maybeTwice } from '../src/core/dedupe.js';
import { extractResult, ATTENTION_MAX } from '../src/core/read.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
const DAY = 86400000;
// 가짜 AI: 손님 이름표별로 정해 둔 주문을 답한다. 값이 Error면 그 손님의 읽기는 실패한다.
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
const SHOT = 'sverify4shot';
const shot = (id, time, pages = 2) => ({ id, from: SHOT, to: '', type: 'shot', body: '', media: Array.from({ length: pages }, () => ({ url: '' })), at: at(time) });
const FULL = { name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호' };
const T = (shop, k = KEY) => threadsOf(shop).find((t) => t.key === k);
const show = (shop) => shop.rows.map((r) => `#${r.id} ${r.source} ${r.status}${r.exported ? ' 내보냄' : ''} [${r.items}] 표시=${r.marks.join(',') || '없음'} 짝=${JSON.stringify(r.pairs)}`).join(' / ');
// 지금 마감하면 무엇이 나가는지 (자료는 건드리지 않는다). 출고일이 되어 방금 올라온 줄은 한 번 보고 다시 누른 것으로 친다.
const closeTwice = (s, now) => { const r = closeOut(s, now); return r.reason === 'raised' ? closeOut(s, now) : r; };
const wouldSend = (shop, now = NOON) => { const r = closeTwice(structuredClone(shop), now); return r.ok ? r.lines.map((l) => l[0]) : `막힘(${r.reason})`; };
const blocked = (shop, now) => typeof wouldSend(shop, now) === 'string';
const blockingOf = (r) => r.marks.filter((m) => BLOCKING.includes(m)).sort();

/* ---------- 1. 한 줄이 여러 줄의 짝일 때 ---------- */

test('같은 읽기의 세 줄(같은 주문)에서 앞 줄을 빼도 남은 두 줄은 서로 짝으로 남아 파일을 막는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, shot('shot-1', '2026-12-14T10:00:00', 3)); // 겹치게 나눠 올린 긴 캡처 석 장
  await readAll(shop, NOON, fakeAI({ [SHOT]: [order(), order(), order()] }));
  assert.deepEqual(shop.rows.map((r) => [blockingOf(r), r.maybeOf]), [[[], 0], [['maybe_same'], 1], [['maybe_same'], 1]]);
  assert.deepEqual(shop.rows[2].pairs.map((p) => p[0]), [1, 2], '뒤 줄은 앞의 두 줄을 모두 짝으로 적는다');
  dropRow(shop, 1); // '비슷한 주문 보기'로 간 앞 줄을 뺐다
  assert.ok(blocked(shop), show(shop));
  assert.equal(shop.rows[2].maybeOf, 2, '셋째 줄은 이제 둘째 줄을 가리킨다');
  dropRow(shop, 3);
  assert.deepEqual(wouldSend(shop), ['갈치 2'], '하나만 남기면 하나만 나간다');
});

test('고친 줄이 있는 손님이 다시 읽혀 같은 주문 두 줄이 더 나왔을 때, 고친 줄을 빼도 두 줄은 서로 막는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  editRow(shop, 1, { name: '김영희님' }, NOON);
  receive(shop, sms('A2', '2026-12-14T10:30:00', '갈치 2마리 김영희 서울시 가나구 다라로 12 301호')); // 같은 주문을 또 보냈다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' }), order({ items: '갈치 2마리' })] }));
  dropRow(shop, 1);
  assert.ok(blocked(shop), show(shop));
});

test('같은 읽기의 세 줄에서 뒤 두 줄의 다른 표시만 확인한 뒤 새 문자로 다시 읽혀도, 두 줄의 겹침은 남는다', async () => {
  const shop = newShop({ strictMarks: true });
  for (const id of ['A1', 'A2', 'A3']) receive(shop, sms(id, `2026-12-14T10:0${id[1]}:00`, '갈치2 김영희 서울시 가나구 다라로 12 301호')); // 같은 문자를 세 번 보냈다
  const three = order({ flags: ['check_items'] });
  await readAll(shop, NOON, fakeAI({ [KEY]: [three, three, three] }));
  dismissMark(shop, 2, 'check_items'); // "품목 맞아요" (겹침 표시는 그대로 둠)
  dismissMark(shop, 3, 'check_items');
  receive(shop, sms('A4', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [three] })); // 손대지 않은 첫 줄은 지워지고, 새로 읽은 한 줄은 둘째 줄이 가져간다
  assert.ok(blocked(shop), show(shop));
  assert.deepEqual(blockingOf(shop.rows.find((r) => r.id === 3)), ['maybe_same', 'new_msg'].filter((m) => BLOCKING.includes(m)));
});

test('뺀 줄 둘을 모두 되살린 뒤 손님의 새 문자가 와도 겹침 표시가 사라지지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  const again = fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1);
  receive(shop, sms('A2', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, again);
  dropRow(shop, 2);
  receive(shop, sms('A3', '2026-12-14T11:10:00', '그냥 보내주세요'));
  await readAll(shop, NOON, again);
  restoreRow(shop, 2, NOON);
  restoreRow(shop, 1, NOON);
  assert.ok(blocked(shop));
  receive(shop, sms('A4', '2026-12-14T11:20:00', '감사합니다'));
  await readAll(shop, NOON, again); // 사람은 아무것도 누르지 않았다
  assert.ok(blocked(shop), show(shop));
});

/* ---------- 2. 같은 읽기의 두 줄에 다른 겹침 표시가 붙어 있을 때 ---------- */

test('어제 내보낸 단골 주문을 오늘 두 번 보냈을 때: 두 줄에 "새 주문이에요"를 눌러도 둘이 같은 주문인지는 남는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('B1', '2026-12-13T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON - DAY, fakeAI({ [KEY]: [order()] }));
  assert.ok(closeOut(shop, NOON - DAY).ok);
  receive(shop, sms('B2', '2026-12-14T10:00:00', '오늘도 갈치 2 보내주세요'));
  receive(shop, sms('B3', '2026-12-14T10:03:00', '오늘도 갈치 2 보내주세요')); // 두 번 보냈다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  const today = shop.rows.filter((r) => !r.exported);
  assert.deepEqual(today.map(blockingOf), [['maybe_sent'], ['maybe_same', 'maybe_sent']]);
  for (const r of today) dismissMark(shop, r.id, 'maybe_sent'); // 이틀 연속 주문하는 단골이다
  assert.ok(blocked(shop), show(shop));
  dismissMark(shop, today[1].id, 'maybe_same'); // 따로 보낼 두 주문이라고 확인했다
  assert.equal(wouldSend(shop).length, 2);
});

test('두 번 읽힌 줄 가운데 뒤 줄을 뺀 뒤 새 문자로 다시 읽히면, 새 두 줄은 "뺀 주문과 비슷함"에 더해 서로도 짝이다', async () => {
  const shop = newShop({ strictMarks: true });
  const twice = fakeAI({ [KEY]: [order(), order()] });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  receive(shop, sms('A2', '2026-12-14T10:01:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, twice);
  dropRow(shop, 2); // 두 번 읽힌 것이라 뒤 줄을 뺐다
  receive(shop, sms('A3', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, twice);
  const fresh = shop.rows.filter((r) => r.status !== 'drop' && r.id !== 1);
  // 첫 줄(#1)은 손대지 않아 새 줄로 바뀌었다. 새 두 줄은 뺀 줄(#2)과 비슷하고, 서로도 같은 주문일 수 있다.
  for (const r of fresh) dismissMark(shop, r.id, 'maybe_dropped');
  assert.ok(blocked(shop), show(shop));
});

/* ---------- 3. 손 줄 둘 가운데 하나만 뺐을 때 ---------- */

async function twoHandsOneDropped() {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '새우 1 서울로, 병어 2 부산으로'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const h1 = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen: 'A1', wasOpen: true }, NOON);
  const h2 = addRow(shop, { threadKey: KEY, items: '병어 2', ...FULL, address: '부산시 마바구 사아로 7', seen: 'A1', wasOpen: true }, NOON);
  assert.equal(skipThread(shop, KEY, NOON, shownTag(shop, T(shop))), true); // 다 넣었어요
  dropRow(shop, h2.id); // 손님이 전화로 부산 것을 취소했다
  receive(shop, sms('A2', '2026-12-14T11:30:00', '입금했어요'));
  // AI는 손님 말 그대로 대하와 덕자로 읽었다 (사장은 새우, 병어로 적었다)
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1' }), order({ items: '덕자 2', address: '부산시 마바구 사아로 7' })] }));
  const seoul = shop.rows.find((r) => r.source === 'ai' && r.address.startsWith('서울'));
  const busan = shop.rows.find((r) => r.source === 'ai' && r.address.startsWith('부산'));
  return { shop, h1, h2, seoul, busan };
}

test('손 줄 둘 가운데 부산 것을 뺐으면, 다시 읽힌 부산 줄은 뺀 손 줄과 짝지어 "뺀 주문과 비슷함"이 붙는다', async () => {
  const { shop, h1, h2, seoul, busan } = await twoHandsOneDropped();
  assert.deepEqual([blockingOf(busan), busan.droppedOf, busan.maybeOf], [['maybe_dropped'], h2.id, 0], show(shop));
  assert.deepEqual([blockingOf(seoul), seoul.maybeOf], [['maybe_same'], h1.id], '서울 줄은 서울 손 줄과 짝이다');
});

test('그 부산 줄은 서울 손 줄을 빼거나 서울 줄의 표시를 지워도 취소된 주문으로 나가지 않는다', async () => {
  for (const how of ['다른 주문이에요', '서울 손 줄 빼기']) {
    const { shop, seoul, busan, h1 } = await twoHandsOneDropped();
    if (how === '다른 주문이에요') assert.equal(dismissMark(shop, busan.id, 'maybe_same'), false, '부산 줄에는 서울 손 줄과의 짝이 없다');
    dropRow(shop, h1.id); // 서울은 AI가 읽은 줄을 남긴다
    dismissMark(shop, seoul.id, 'new_msg');
    const out = wouldSend(shop);
    assert.ok(typeof out === 'string' || !out.includes('덕자 2'), `${how}: ${JSON.stringify(out)} · ${show(shop)}`);
  }
});

/* ---------- 4. 되살렸다 다시 빼는 사이에 다시 읽힘 ---------- */

for (const how of ['새 문자', '다시 읽기']) {
  test(`뺀 줄을 잘못 되살렸다가 다시 빼는 사이에 다시 읽혀도(${how}) "뺀 주문과 비슷함"이 돌아온다`, async () => {
    const shop = newShop({ strictMarks: true });
    const again = fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] });
    receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
    dropRow(shop, 1); // 전화로 취소
    receive(shop, sms('A2', '2026-12-14T11:00:00', '입금했어요'));
    await readAll(shop, NOON, again);
    restoreRow(shop, 1, NOON); // 잘못 눌렀다
    assert.equal(shop.rows[0].reborn, true);
    if (how === '새 문자') receive(shop, sms('A3', '2026-12-14T11:05:00', '감사합니다'));
    else rereadThread(shop, KEY, NOON);
    await readAll(shop, NOON, again); // 손대지 않은 AI 줄은 새 줄로 바뀐다
    const fresh = shop.rows.find((r) => r.id > 2);
    assert.deepEqual(fresh.pairs, [[1, 'd']], '되살린 줄과의 짝은 종류 d로 적힌다');
    dropRow(shop, 1); // 바로 되돌렸다
    assert.deepEqual(blockingOf(fresh), ['maybe_dropped'], show(shop));
    assert.ok(blocked(shop));
  });
}

test('손으로 넣었다 뺀 줄도 같다: 되살렸다 다시 빼는 사이에 새 문자가 읽혀도 AI 줄에 "뺀 주문과 비슷함"이 돌아온다', async () => {
  const shop = newShop({ strictMarks: true });
  const again = fakeAI({ [KEY]: [order({ items: '대하 1kg' })] });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const h = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen: 'A1', wasOpen: true }, NOON);
  skipThread(shop, KEY, NOON, shownTag(shop, T(shop)));
  dropRow(shop, h.id);
  receive(shop, sms('A2', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, again);
  restoreRow(shop, h.id, NOON);
  receive(shop, sms('A3', '2026-12-14T11:05:00', '감사합니다'));
  await readAll(shop, NOON, again);
  dropRow(shop, h.id);
  assert.ok(blocked(shop), show(shop));
});

test('그냥 겹친 두 줄 가운데 하나를 뺐다 되살렸다 다시 빼면, 남은 줄은 표시 없이 나간다 (뺀 주문을 다시 읽은 줄이 아니다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, shot('shot-1', '2026-12-14T10:00:00'));
  await readAll(shop, NOON, fakeAI({ [SHOT]: [order(), order()] }));
  dropRow(shop, 1); restoreRow(shop, 1, NOON); dropRow(shop, 1);
  assert.deepEqual(wouldSend(shop), ['갈치 2'], show(shop));
});

/* ---------- 5. 넣는 화면을 연 사이에 AI가 같은 주문을 읽음 ---------- */

test('주문이 없다고 읽힌 문자를 보며 넣는 사이에 새 문자가 와 AI가 주문을 읽으면, 손 줄이 AI 줄과 짝이 되어 파일을 막는다', async () => {
  for (const withReadAt of [true, false]) {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('A1', '2026-12-14T10:00:00', '대하 1키로 보내주세요'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [] }));       // 주소가 없어서 주문이 없다고 읽혔다
    const seen = sigOf(T(shop));                             // '주문 직접 넣기'를 열었다
    const readAt = shop.readNo;
    receive(shop, sms('A2', '2026-12-14T10:05:00', '김영희 서울시 가나구 다라로 12 301호'));
    await readAll(shop, NOON + 1, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] })); // 예약 실행이 먼저 읽었다
    const h = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen, wasOpen: false, ...(withReadAt ? { readAt } : {}) }, NOON + 2);
    assert.deepEqual(blockingOf(h), ['maybe_same'], `읽기 번호 ${withReadAt ? '있음' : '없음'}: ${show(shop)}`);
    assert.ok(h.marks.includes('new_msg'));
    assert.ok(blocked(shop, NOON + 3));
  }
});

test('넣는 화면을 연 뒤 다른 기기에서 "다시 읽기"로 주문이 읽혀도(문자는 그대로), 읽기 번호로 알아보고 짝짓는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [] }));
  const seen = sigOf(T(shop));
  const readAt = shop.readNo;
  rereadThread(shop, KEY, NOON + 1);
  await readAll(shop, NOON + 1, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }));
  const h = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen, wasOpen: false, readAt }, NOON + 2);
  assert.deepEqual(blockingOf(h), ['maybe_same'], show(shop));
  assert.ok(blocked(shop, NOON + 3));
  // 화면을 열기 전에 이미 있던 줄과는 품목 글자가 다르면 짝짓지 않는다 (사람이 그 줄을 보고 넣은 주문이다)
  const h2 = addRow(shop, { threadKey: KEY, items: '전복 3', ...FULL, address: '부산시 마바구 사아로 7', seen: sigOf(T(shop)), wasOpen: false, readAt: shop.readNo }, NOON + 3);
  assert.deepEqual(blockingOf(h2), [], show(shop));
});

test('읽지 못한 문자를 보며 넣는 화면을 연 채로 AI가 읽고 다른 기기가 파일까지 만든 뒤 저장하면, 넣은 줄에 "이미 내보낸 주문"이 붙는다', async () => {
  for (const withReadAt of [true, false]) {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('A1', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
    await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
    const seen = sigOf(T(shop));
    const readAt = shop.readNo;
    await readAll(shop, NOON + 60000, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }));
    assert.deepEqual(closeOut(shop, NOON + 120000).lines.map((l) => l[0]), ['대하 1kg']);
    const h = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen, wasOpen: true, ...(withReadAt ? { readAt } : {}) }, NOON + 180000);
    assert.deepEqual(blockingOf(h), ['maybe_sent'], `읽기 번호 ${withReadAt ? '있음' : '없음'}: ${show(shop)}`);
  }
});

/* ---------- 6. 같은 읽기 두 줄이 놓치던 것 ---------- */

for (const [name, a, b] of [
  ['한쪽 주소 끝이 잘림', { address: '서울시 가나구 다라로 12' }, {}],
  ['한쪽 주소 앞이 잘림', { address: '가나구 다라로 12 301호' }, {}],
  ['시/특별시 표기만 다름', { address: '서울특별시 가나구 다라로 12 301호' }, {}],
  ['시 글자가 없음', { address: '서울 가나구 다라로 12 301호' }, {}],
  ['한쪽만 출고일이 읽힘', { ship_date: '2026-12-16', ship_note: '16일에 보내주세요' }, {}],
]) {
  test(`겹친 자리의 같은 주문이 두 줄로 읽혔는데 ${name}: 표시 없이 둘 다 나가지 않는다`, async () => {
    const shop = newShop({ strictMarks: true });
    receive(shop, shot('shot-1', '2026-12-14T10:00:00', 2));
    await readAll(shop, NOON, fakeAI({ [SHOT]: [order(a), order(b)] }));
    // 마감 두 번(오늘과 출고일)에 걸쳐 무엇이 나가는지 본다
    const out = [];
    const s = structuredClone(shop);
    const r1 = closeOut(s, NOON);
    if (r1.ok) out.push(...r1.lines.map((l) => `${l[0]}@14`));
    const r2 = closeTwice(s, at('2026-12-16T12:00:00'));
    if (r2.ok) out.push(...r2.lines.map((l) => `${l[0]}@16`));
    assert.ok(out.length < 2, `${JSON.stringify(out)} · ${show(shop)}`);
  });
}

test('같은 곳인지 견주는 규칙: 끝자리만 다른 호수, 짧은 글자, 다른 도시는 같은 곳이 아니다', () => {
  assert.equal(sameSpot('서울시 가나구 다라로 12 301호', '서울시 가나구 다라로 12 302호'), false);
  assert.equal(sameSpot('서울시 가나구 다라로 12 301호', '부산시 가나구 다라로 12 301호'), false);
  // 짧은 쪽이 8글자가 안 되면 들어 있어도 같은 곳으로 보지 않는다 ("12"는 어느 주소에나 들어 있다)
  assert.equal(sameSpot('다라로 12', '서울시 가나구 다라로 12'), false);
  assert.equal(sameSpot('가나구 다라로 12', '서울시 가나구 다라로 12'), true);
  // 가운데만 같은 것은 잘린 것이 아니다
  assert.equal(sameSpot('가나구 다라로 12', '서울시 가나구 다라로 12 301호'), false);
  // 똑같으면 짧아도 같은 곳이다
  assert.equal(sameSpot('다라로 12', '다라로 12'), true);
  assert.equal(sameSpot('', ''), false);
  // 출고일이 둘 다 적혀 있고 다르면 다른 주문이다. 지난 날짜는 '오늘'로 친다.
  const row = (o) => ({ items: '갈치 2', name: '김영희', phone: '', address: '서울시 가나구 다라로 12 301호', shipDate: '', ...o });
  assert.equal(maybeTwice(row({ shipDate: '2026-12-16' }), row({ shipDate: '2026-12-18' }), '2026-12-14'), false);
  assert.equal(maybeTwice(row({ shipDate: '2026-12-10' }), row({}), '2026-12-14'), true);
  // 둘 다 지난 날짜면 날짜가 서로 달라도 둘 다 '오늘'이다 (AI가 지난 날짜를 적은 줄에는 따로 '출고일 확인 필요'가 붙는다)
  assert.equal(maybeTwice(row({ shipDate: '2026-12-10' }), row({ shipDate: '2026-12-12' }), '2026-12-14'), true);
});

test('채점에 쓰는 줄에도 다른 겹침 표시와 함께 같은 읽기의 짝 표시가 붙는다', async () => {
  const shop = newShop();
  receive(shop, sms('B1', '2026-12-13T10:00:00', '갈치 2'));
  await readAll(shop, NOON - DAY, fakeAI({ [KEY]: [order()] }));
  assert.ok(closeOut(shop, NOON - DAY).ok);
  receive(shop, sms('B2', '2026-12-14T10:00:00', '갈치 2'));
  const rows = rowsOfAnswer(shop, T(shop), { orders: [order(), order()] }, NOON);
  assert.deepEqual(rows.map(blockingOf), [['maybe_sent'], ['maybe_same', 'maybe_sent']]);
});

/* ---------- 7. 사람이 확인한 짝 ---------- */

test('"다른 주문이에요"로 확인한 뒤에 상대 줄을 뺐다 되살려도 다시 묻지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 같은 주소로 두 번 따로 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  assert.ok(dismissMark(shop, 2, 'maybe_same'));
  assert.ok(!blocked(shop));
  dropRow(shop, 1); restoreRow(shop, 1, NOON);
  assert.ok(!blocked(shop), show(shop));
  dropRow(shop, 2); restoreRow(shop, 2, NOON);
  assert.ok(!blocked(shop), show(shop));
});

test('"다른 주문이에요"는 화면이 보여 준 짝만 지운다. 화면에 없던 짝은 남는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, shot('shot-1', '2026-12-14T10:00:00', 3));
  await readAll(shop, NOON, fakeAI({ [SHOT]: [order(), order(), order()] }));
  dropRow(shop, 2); // 화면을 열었을 때 셋째 줄의 짝은 첫 줄 하나만 살아 있었다
  const shown = [1];
  restoreRow(shop, 2, NOON); // 다른 기기에서 둘째 줄을 되살렸다
  assert.equal(dismissMark(shop, 3, 'maybe_same', shown), true);
  assert.deepEqual([blockingOf(shop.rows[2]), shop.rows[2].maybeOf], [['maybe_same'], 2], '되살아난 둘째 줄과의 짝은 남는다');
  // 보여 준 짝이 모두 사라졌으면 아무것도 지우지 않는다
  assert.equal(dismissMark(shop, 3, 'maybe_same', [1]), false);
  assert.ok(blocked(shop));
  // 짝을 다 보여 주고 누르면 지워진다
  assert.equal(dismissMark(shop, 3, 'maybe_same'), true);
  assert.deepEqual(blockingOf(shop.rows[2]), []);
});

test('"새 주문이에요"(뺀 주문과 비슷함)는 그 짝만 지우고, 살아 있는 줄과의 짝은 남긴다', async () => {
  // 12-14 다섯 번째 검증 뒤: 겹친 두 줄 가운데 하나를 뺀 것은 취소가 아니라서 '뺀 주문과 비슷함'의 상대가 되지 않는다.
  // 그래서 취소로 뺀 줄 하나에서 시작한다.
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1); // 취소
  receive(shop, sms('A2', '2026-12-14T10:01:00', '갈치 2'));
  receive(shop, sms('A3', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  const [a, b] = shop.rows.filter((r) => r.id > 1);
  assert.deepEqual(blockingOf(b), ['maybe_dropped', 'maybe_same'], show(shop));
  dismissMark(shop, b.id, 'maybe_dropped');
  assert.deepEqual([blockingOf(b), b.maybeOf], [['maybe_same'], a.id]);
  // 뺀 줄과의 짝은 지워지지 않고 종류만 바뀐다 (뺀 줄을 되살리면 다시 막는다)
  assert.deepEqual(b.pairs.find((p) => p[0] === 1), [1, 's']);
});

/* ---------- 8. 짝과 보류, 내보냄, 보관 기간 ---------- */

test('짝이 내보내지면 "이미 내보낸 주문"으로 바뀌고 짝은 지워진다. 뺀 줄이 보관 기간 뒤 지워져도 "뺀 주문과 비슷함"은 남는다', async () => {
  const shop = newShop({ strictMarks: true, keepDays: 4 });
  receive(shop, shot('shot-1', '2026-12-14T10:00:00', 2));
  await readAll(shop, NOON, fakeAI({ [SHOT]: [order(), order()] }));
  holdRow(shop, 2, '2026-12-15');
  assert.ok(closeOut(shop, NOON).ok); // 첫 줄이 나갔다
  assert.deepEqual([blockingOf(shop.rows[1]), shop.rows[1].pairs], [['maybe_sent'], []]);
  // 뺀 줄이 지워진 뒤
  const s2 = newShop({ strictMarks: true, keepDays: 4 });
  receive(s2, sms('A1', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(s2, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(s2, 1);
  receive(s2, sms('A2', '2026-12-14T11:00:00', '26일에 보내주세요'));
  await readAll(s2, NOON, fakeAI({ [KEY]: [order({ ship_date: '2026-12-26' })] }));
  assert.ok(closeOut(s2, NOON).ok);
  purge(s2, NOON + 6 * DAY);
  crossMarks(s2);
  assert.deepEqual(blockingOf(s2.rows.find((r) => r.id === 2)), ['maybe_dropped']);
});

/* ---------- 9. 알림 ---------- */

test('넘긴 뒤 새 문자로 다시 읽혀 같은 알림이 또 나와도 두 칸에 두 번 보이지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  const X = '어제 주문을 취소하겠다고 함';
  receive(shop, sms('M1', '2026-12-14T10:00:00', '어제 주문 취소할게요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: X } }));
  receive(shop, sms('M2', '2026-12-14T10:10:00', '네'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  skipThread(shop, KEY, NOON, shownTag(shop, T(shop)));
  receive(shop, sms('M3', '2026-12-14T10:20:00', '확인 부탁드려요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: X } }));
  assert.deepEqual(noticeOf(shop, T(shop)), { now: X, past: '' });
  // 다시 읽은 알림이 다르면 이어 둔 알림은 지난 칸에 그대로 보인다 (사람이 '봤어요'를 누를 때까지)
  receive(shop, sms('M4', '2026-12-14T10:30:00', '감사합니다'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: '감사 인사' } }));
  assert.deepEqual(noticeOf(shop, T(shop)), { now: '감사 인사', past: X });
});

test('긴 알림은 받을 때 뒤쪽을 덜어 내서, 이어 둘 때 첫머리(무엇에 대한 알림인지)가 남는다', async () => {
  const long = `환불 요청: ${'가'.repeat(700)}`;
  const got = extractResult({ stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { orders: [], summary: '', attention: long } }] });
  assert.equal(Array.from(got.attention).length, ATTENTION_MAX);
  assert.ok(got.attention.startsWith('환불 요청') && got.attention.endsWith('…'));
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('X1', '2026-12-14T10:00:00', '가'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: long } }));
  closeOut(shop, NOON);
  receive(shop, sms('X2', '2026-12-14T11:00:00', '나'));
  await readAll(shop, NOON + 1, fakeAI({ [KEY]: { orders: [], attention: `교환 요청: ${'나'.repeat(700)}` } }));
  assert.ok(closeOut(shop, NOON + 2).ok);
  receive(shop, sms('X3', '2026-12-14T12:00:00', '다'));
  await readAll(shop, NOON + 3, fakeAI({ [KEY]: [] }));
  assert.ok(shop.reads[KEY].carry.includes('환불 요청') && shop.reads[KEY].carry.includes('교환 요청'), shop.reads[KEY].carry.slice(0, 20));
});

/* ---------- 9. 일부러 망가뜨려 본 뒤 더한 것 (12-14) ---------- */
// 반영한 코드를 한 줄씩 틀리게 바꿔 봤을 때 위 시험이 잡지 못한 자리들이다.

test('"새 주문이에요"는 빠진 줄과의 같은 주문 짝(s)까지 지우지 않는다: 그 줄을 되살리면 두 줄이 다시 서로 막는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1); // 취소 (겹친 줄 하나를 뺀 것은 '뺀 주문과 비슷함'의 상대가 되지 않는다. 12-14 다섯 번째 검증)
  receive(shop, sms('A2', '2026-12-14T10:01:00', '갈치 2'));
  receive(shop, sms('A3', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  const [a, b] = shop.rows.filter((r) => r.id > 1);
  dropRow(shop, a.id);                        // 두 번 읽힌 쪽을 뺐다
  assert.deepEqual(blockingOf(b), ['maybe_dropped'], show(shop));
  dismissMark(shop, b.id, 'maybe_dropped');   // 남은 줄은 새 주문이라고 확인했다
  restoreRow(shop, a.id, NOON);               // 뺀 줄을 잘못 되살렸다
  assert.ok(blockingOf(b).includes('maybe_same'), show(shop));
});

test('뺐다 되살린 줄과 나중에 되살린 줄이 짝지어지면, 앞의 줄을 다시 뺐을 때 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1);
  const h = addRow(shop, { items: '갈치 2', ...FULL }, NOON); // 뺀 줄이 있는 사이에 손으로 넣어서 짝이 없다
  dropRow(shop, h.id);
  restoreRow(shop, 1, NOON);                  // 취소했던 주문을 되살렸다 (짝지을 살아 있는 줄이 없다)
  restoreRow(shop, h.id, NOON);               // 손으로 넣은 줄도 되살렸다: 되살린 첫 줄과 짝이 된다
  assert.ok(blockingOf(h).includes('maybe_same'), show(shop));
  dropRow(shop, 1);                           // 첫 줄은 역시 취소였다
  assert.deepEqual(blockingOf(h), ['maybe_dropped'], show(shop));
});

test('새로 읽힌 줄이 받아 둔 줄 둘과 같은 주문일 수 있으면 둘 다 짝으로 적는다: 하나를 빼도 막힌다', async () => {
  const shop = newShop({ strictMarks: true });
  const x = addRow(shop, { items: '갈치 2', ...FULL }, NOON);
  const y = addRow(shop, { items: '갈치 2', ...FULL }, NOON);
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  const r = shop.rows.find((z) => z.source === 'ai');
  assert.deepEqual(r.pairs.map((p) => p[0]).sort(), [x.id, y.id].sort(), show(shop));
  dropRow(shop, x.id);
  assert.ok(blockingOf(r).includes('maybe_same'), show(shop));
  assert.ok(blocked(shop));
});

test('넣는 화면을 연 뒤에 읽혀 되살린 AI 줄과 짝지은 손 줄은, 그 AI 줄을 다시 빼면 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [] }));
  const seen = sigOf(T(shop));
  const readAt = shop.readNo;
  rereadThread(shop, KEY, NOON + 1);
  await readAll(shop, NOON + 1, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }));
  dropRow(shop, 1); restoreRow(shop, 1, NOON + 1); // 다른 기기에서 뺐다가 되살렸다
  const h = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen, wasOpen: false, readAt }, NOON + 2);
  assert.deepEqual(blockingOf(h), ['maybe_same'], show(shop));
  dropRow(shop, 1);
  assert.deepEqual(blockingOf(h), ['maybe_dropped'], show(shop));
});

test('뺐다 되살린 줄과 같은 주문을 손으로 넣으면, 그 줄을 다시 뺐을 때 "뺀 주문과 비슷함"이 붙는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1); restoreRow(shop, 1, NOON);
  const h = addRow(shop, { items: '갈치 2', ...FULL }, NOON);
  assert.deepEqual(blockingOf(h), ['maybe_same'], show(shop));
  dropRow(shop, 1);
  assert.deepEqual(blockingOf(h), ['maybe_dropped'], show(shop));
});

test('한 문자에서 두 곳으로 보내는 같은 품목 가운데 하나를 뺐다 되살려도 겹친다고 막지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T10:00:00', '갈치 2씩 서울 우리집이랑 부산 언니네로요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ recipient_name: '김영순', address: '부산시 마바구 사아로 7' })] }));
  assert.deepEqual(shop.rows.map(blockingOf), [[], []]);
  dropRow(shop, 2); restoreRow(shop, 2, NOON);
  assert.deepEqual(wouldSend(shop), ['갈치 2', '갈치 2'], show(shop));
});

test('캡처 묶음 하나에 든 두 손님의 같은 품목은, 한쪽을 고친 뒤 다시 읽혀도 같은 손님의 주문으로 보지 않는다', async () => {
  // 붙여 넣은 글과 캡처의 묶음 이름표는 손님 번호가 아니다. 같은 묶음이라는 것만으로 짝지으면 다른 손님의 주문이 막힌다.
  const shop = newShop({ strictMarks: true });
  receive(shop, shot('shot-1', '2026-12-14T10:00:00', 1));
  const other = order({ recipient_name: '박철수', recipient_phone: '010-0000-0002', address: '부산시 마바구 사아로 7' });
  const ai = fakeAI({ [SHOT]: [order(), other] });
  await readAll(shop, NOON, ai);
  editRow(shop, 1, { name: '김영희님' }, NOON); // 사람이 손댄 줄은 다시 읽어도 남는다
  rereadThread(shop, SHOT, NOON + 1);
  await readAll(shop, NOON + 1, ai);
  const park = shop.rows.find((r) => r.status !== 'drop' && r.name === '박철수');
  assert.ok(park, show(shop));
  assert.deepEqual(blockingOf(park), [], show(shop));
  assert.deepEqual(wouldSend(shop, NOON + 1), ['갈치 2', '갈치 2'], show(shop));
});
