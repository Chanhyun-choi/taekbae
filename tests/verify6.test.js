// 12-14 여섯 번째 검증(다섯 번째 검증을 반영한 주문 흐름 수정을 다른 에이전트가 본 것)에서 찾은 실패의 가장 짧은 재현 (규칙 쪽, src/core).
// 고치기 전에는 여기 시험이 실패했다. 기대값은 "같은 주문이 표시 없이 두 번 나가지 않는다,
// 주문이 사람 손 없이 사라지지 않는다, 뺀 주문이 표시 없이 나가지 않는다"이다.
// 빈 주소 자리와 '어느 새 줄인지 모르는 자리' 두 시험은 고치는 중에 무작위 누르기로 찾은 것을 줄였다.
// 지어낸 손님과 가짜 AI만 쓴다. 서버(화면과 요청) 쪽 재현은 tests/worker/verify6.test.js에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, rereadThread, threadsOf, addRow, sigOf, receivePaste } from '../src/core/shop.js';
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

/* ---------- 1. 남겨 둔 주문이 다른 글자로 다시 읽히면 ---------- */
// 여섯 번째 검증 뒤에는 남겨 둔 주문이 다른 글자로 다시 읽히면 그 자리를 이어받아 뺀 줄과 견주지 않았다(표시 없이 한 번 나감).
// 여덟 번째 검증에서, 그렇게 이어받으면 취소한 주문이 남은 주문의 자리를 차지해 표시 없이 나가는 길이 드러났다.
// 이제는 뺀 줄과 견줘 '뺀 주문과 비슷함'으로 막는다. 카드가 "같은 주문이 두 줄로 읽혀서 하나를 뺀 것이면 '새 주문이에요'"로 이끌고,
// 사장이 그렇게 누르면 남긴 주문이 한 번 나간다. 기대값은 "주문이 빠지거나 두 번 나가지 않는다"이다.
const keepAfterNew = (shop, item) => {
  assert.equal(live(shop).length, 1, show(shop));
  const r = live(shop)[0];
  assert.ok(hasMark(r, 'maybe_dropped'), show(shop));
  assert.ok(blocked(shop), show(shop));
  assert.ok(dismissMark(shop, r.id, 'maybe_dropped'), show(shop)); // '새 주문이에요'
  assert.deepEqual(wouldSend(shop), [item], show(shop));
};

test('1a. 같은 주문 두 줄 가운데 하나를 뺀 뒤 같은 문자를 다시 읽어 AI가 다른 글자로 읽으면, 막고 "새 주문이에요"로 남긴 주문이 한 번 나간다', async () => {
  const shop = await twoReadsOneDropped();
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }));
  keepAfterNew(shop, '갈치 2마리');
});

test('1b. 새 문자가 와서 다시 읽힐 때 AI가 뺀 줄의 글자로 읽어도 남긴 주문이 한 번 나간다', async () => {
  const shop = await twoReadsOneDropped(order({ items: '갈치 2마리' }));
  receive(shop, sms('A2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }));
  keepAfterNew(shop, '갈치 2마리');
});

test('1c. 새 문자가 와서 다시 읽힐 때 AI가 주소의 시 표기만 달리 읽어도 남긴 주문이 한 번 나간다', async () => {
  const shop = await twoReadsOneDropped();
  receive(shop, sms('A2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '서울특별시 가나구 다라로 12 301호' })] }));
  keepAfterNew(shop, '갈치 2');
  // 뺀 줄을 잘못 되살리면 다시 막힌다 ('새 주문이에요'는 짝을 지우지 않고 '같은 주문일 수 있음'으로 바꿨다)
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

// 아래 둘은 일부러 망가뜨리기에서 시험이 못 잡은 자리를 잡으려고 더했다 (12-14).
test('1f. 다른 글자로 다시 읽혀 자리를 이은 줄이 있으면, 취소로 뺀 다른 주문을 그대로 다시 읽은 줄은 넣지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2, 고등어 3 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ items: '고등어 3' })] }));
  dropRow(shop, 2); // 손님이 전화로 고등어를 취소했다
  assert.deepEqual(wouldSend(shop), ['갈치 2']);
  rereadThread(shop, KEY, NOON); // 같은 문자를 한 번 더 읽는다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' }), order({ items: '고등어 3' })] }));
  // 갈치는 다른 글자로 읽혀 지난 갈치 줄의 자리를 이었다. 남은 자리가 없으니 고등어는 뺀 줄 그대로 다시 읽은 것이라 넣지 않는다
  // (이은 자리를 지우지 않고 남겨 두면, 고등어 줄이 '자리를 이을 줄이 남았다'고 보고 들어와 사장이 한 번 더 빼야 한다)
  assert.equal(live(shop).length, 1, show(shop));
  assert.deepEqual(wouldSend(shop), ['갈치 2마리'], show(shop));
});

test('1g. 사장이 손댄 줄이 가져간 새 줄은 자리 다툼에 끼지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order(), order()] })); // 같은 주문을 세 줄로 읽었다
  holdRow(shop, 1, ''); // 첫 줄은 사장이 손댔다 (맡아 둠)
  dropRow(shop, 3); // 셋째 줄은 겹쳐서 뺐다
  rereadThread(shop, KEY, NOON);
  // 첫 줄은 그대로 읽혀 손댄 첫 줄이 가져가고, 둘째 줄은 다른 글자로 읽혔다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ items: '갈치 2마리' })] }));
  const fresh = live(shop).filter((r) => r.id > 3);
  assert.equal(fresh.length, 1, show(shop));
  // 새 줄은 둘째 줄의 자리를 이었다. 다른 글자로 읽혀 이은 자리라 뺀 셋째 줄과 견준다(여덟 번째 검증 뒤). 첫 줄과도 같은 주문일 수 있다
  assert.ok(hasMark(fresh[0], 'maybe_dropped'), show(shop));
  assert.ok(hasMark(fresh[0], 'maybe_same'), show(shop));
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

// 아래 둘은 일부러 망가뜨리기에서 시험이 못 잡은 자리를 잡으려고 더했다 (12-14).
// 두 기기에서 같은 손님의 넣는 화면을 열어 두고, 그사이 AI가 그 손님을 읽은 가게
async function twoHandForms() {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  receive(shop, sms('A2', '2026-12-14T09:01:00', '고등어 3도요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const form = { seen: sigOf(T(shop)), readAt: shop.readNo }; // 폰과 PC에서 넣는 화면을 열었다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ items: '고등어 3' })] }));
  return { shop, form };
}

test('2c. 손 줄과 짝지어졌어도 품목이 다른 뺀 줄은 겹쳐서 뺀 줄이 아니다 (다른 기기에서 넣는 취소 주문이 표시 없이 나가지 않게)', async () => {
  const { shop, form } = await twoHandForms();
  const h1 = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, ...form }, NOON); // 폰에서 갈치를 넣었다
  assert.deepEqual(h1.pairs, [[1, 's'], [2, 's']], show(shop));
  dropRow(shop, 1); // 갈치 AI 줄은 손 줄과 같은 주문이라 뺐다
  dropRow(shop, 2); // 고등어는 손님이 전화로 취소했다
  assert.deepEqual(wouldSend(shop), ['갈치 2']);
  // PC에서는 취소를 모른 채 문자를 보고 고등어를 넣는다
  const h2 = addRow(shop, { threadKey: KEY, items: '고등어 3', ...FULL, ...form }, NOON);
  assert.ok(h2.pairs.some((p) => p[0] === 2 && p[1] === 'd'), `취소한 고등어와 '뺀 주문과 비슷함'이어야 한다: ${show(shop)}`);
  assert.ok(blocked(shop), `취소한 주문이 표시 없이 나간다: ${JSON.stringify(wouldSend(shop))} / ${show(shop)}`);
});

test('2d. 뺀 AI 줄을 살아 있는 손 줄이 짝으로 적고 있으면(손 줄 쪽에만 적힌 짝), 겹쳐서 뺀 줄로 본다', async () => {
  const { shop, form } = await twoHandForms();
  dropRow(shop, 2); // 고등어는 손님이 전화로 취소했다
  const h1 = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, ...form }, NOON); // 폰에서 갈치를 넣었다
  assert.deepEqual(h1.pairs, [[1, 's'], [2, 'd']], show(shop));
  dropRow(shop, 1); // 갈치 AI 줄은 손 줄과 같은 주문이라 뺐다 (짝은 손 줄 쪽에만 적혀 있다)
  assert.deepEqual(shop.rows.find((r) => r.id === 1).pairs || [], [], show(shop));
  // PC에서도 갈치를 넣는다. 그 AI 줄은 폰의 손 줄과 겹쳐서 뺀 것이라 '같은 주문일 수 있음'이다
  const h2 = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, ...form }, NOON);
  assert.ok(h2.pairs.some((p) => p[0] === 1 && p[1] === 's'), show(shop));
});

test('2e. 겹쳐서 뺀 줄은 뺀 줄을 거쳐서라도 살아 있는 같은 주문에 닿으면 겹쳐서 뺀 줄로 본다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const pcForm = { seen: sigOf(T(shop)), readAt: shop.readNo }; // PC에서 넣는 화면을 열었다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] })); // 같은 주문을 두 줄로 읽었다
  dropRow(shop, 2); // 폰에서 겹친 둘째 줄을 뺐다 (둘째 줄은 첫 줄과 짝)
  // 폰에서 넣는 화면을 새로 열어 갈치를 넣었다 (이 손 줄은 살아 있는 첫 줄과만 짝짓는다)
  const h1 = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, seen: sigOf(T(shop)), readAt: shop.readNo }, NOON);
  assert.deepEqual(h1.pairs, [[1, 's']], show(shop));
  dropRow(shop, 1); // 첫 줄은 손 줄과 같은 주문이라 뺐다
  // PC에서도 갈치를 넣는다. 둘째 줄은 첫 줄(뺀 줄)을 거쳐 살아 있는 폰의 손 줄에 닿으니 겹쳐서 뺀 줄이다
  const h2 = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, ...pcForm }, NOON);
  assert.ok(h2.pairs.some((p) => p[0] === 2 && p[1] === 's'), show(shop));
  assert.equal(hasMark(h2, 'maybe_dropped'), false, show(shop));
});

test('2f. 다른 묶음(붙여 넣은 글)의 살아 있는 줄과 짝이던 뺀 줄은 겹쳐서 뺀 줄로 넘겨짚지 않는다 (막는 쪽)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const form = { seen: sigOf(T(shop)), readAt: shop.readNo };
  const talk = receivePaste(shop, '김영희 오전 9:05\n갈치 2 서울시 가나구 다라로 12 301호', NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()], [talk.key]: [order()] }));
  const smsRow = shop.rows.find((r) => r.threadKey === KEY);
  const pasteRow = shop.rows.find((r) => r.threadKey === talk.key);
  assert.ok(hasMark(smsRow, 'maybe_same') || hasMark(pasteRow, 'maybe_same'), show(shop));
  dropRow(shop, smsRow.id); // 문자 쪽 줄을 뺐다
  const hand = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, ...form }, NOON);
  assert.ok(hand.pairs.some((p) => p[0] === smsRow.id && p[1] === 'd'), show(shop));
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

// 아래 둘은 일부러 망가뜨리기에서 시험이 못 잡은 자리를 잡으려고 더했다 (12-14).
test('3c. 고친 줄을 다시 견줄 때 지난 마감 전에 뺀 줄과는 견주지 않는다 (어제 취소한 주문 때문에 오늘 주문이 막히지 않게)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2, 고등어 3 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, at('2026-12-14T10:00:00'), fakeAI({ [KEY]: [order(), order({ items: '고등어 3' })] }));
  dropRow(shop, 1); // 갈치는 어제 취소했다
  assert.ok(closeTwice(shop, at('2026-12-14T17:00:00')).ok);
  receive(shop, sms('A2', '2026-12-15T09:00:00', '오늘은 갈치 2 보내 주세요'));
  await readAll(shop, at('2026-12-15T10:00:00'), fakeAI({ [KEY]: [order()] }));
  const today = live(shop)[0];
  assert.equal(hasMark(today, 'maybe_dropped'), false, show(shop));
  editRow(shop, today.id, { items: '갈치 2마리' }, at('2026-12-15T11:00:00'));
  assert.equal(hasMark(shop.rows.find((r) => r.id === today.id), 'maybe_dropped'), false, `어제 뺀 줄과 견줬다: ${show(shop)}`);
  assert.deepEqual(wouldSend(shop, at('2026-12-15T17:00:00')), ['갈치 2마리']);
});

test('3d. 고친 줄을 다시 견줄 때 이미 짝인 뺀 줄(겹쳐서 뺀 줄)과의 짝을 "뺀 주문과 비슷함"으로 바꾸지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  assert.deepEqual(shop.rows[1].pairs, [[1, 's']], show(shop)); // 짝은 둘째 줄 쪽에 적혀 있다
  dropRow(shop, 1); // 같은 주문이라 첫 줄을 빼고 둘째 줄을 남겼다
  assert.deepEqual(wouldSend(shop), ['갈치 2']);
  editRow(shop, 2, { items: '갈치 2마리' }, NOON);
  assert.deepEqual(shop.rows[1].pairs, [[1, 's']], show(shop));
  assert.equal(hasMark(shop.rows[1], 'maybe_dropped'), false, `안내대로 빼면 주문이 없어진다: ${show(shop)}`);
  assert.deepEqual(wouldSend(shop), ['갈치 2마리']);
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
