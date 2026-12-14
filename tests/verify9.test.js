// 12-14 아홉 번째 검증(여덟 번째 검증을 반영한 주문 흐름 수정을 다른 에이전트가 본 것)에서 찾은 실패의 가장 짧은 재현 (규칙 쪽, src/core).
// 고치기 전에는 여기 시험이 실패했다. 기대값은 "같은 주문이 표시 없이 두 번 나가지 않는다, 주문이 말없이 사라지지 않는다,
// 취소한 주문이 표시 없이 나가지 않는다"이다.
// 지어낸 손님과 가짜 AI만 쓴다. 서버(화면과 요청) 쪽 재현은 tests/worker/verify9.test.js의 뒤쪽에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, rereadThread, twinsHeldBy, twinsFreed } from '../src/core/shop.js';
import { flagsOf } from '../src/core/rows.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
// 가짜 AI: 손님 이름표별로 정해 둔 주문을 답한다 (tests/verify8.test.js와 같은 모양)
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
const BUSAN = '부산시 마바구 사아로 7';
const show = (shop) => shop.rows.map((r) => `#${r.id} ${r.source} ${r.status}${r.exported ? ' 내보냄' : ''} [${r.items}|${r.address}] 표시=${flagsOf(r).join(',') || '없음'} 짝=${JSON.stringify(r.pairs)}`).join(' / ');
const closeTwice = (s, now) => { const r = closeOut(s, now); return r.reason === 'raised' ? closeOut(s, now) : r; };
// 지금 마감하면 무엇이 나가는지 (자료는 건드리지 않는다)
const wouldSend = (shop, now = NOON) => { const r = closeTwice(structuredClone(shop), now); return r.ok ? r.lines.map((l) => `${l[0]}@${l[3]}`) : `막힘(${r.reason})`; };
const blocked = (shop) => typeof wouldSend(shop) === 'string';
const hasMark = (r, m) => flagsOf(r).includes(m);
const live = (shop) => shop.rows.filter((r) => !r.exported && r.status !== 'drop');

/* ---------- H1, H2. 흡수를 풀어 넣은 새 줄은 그 줄을 가져갔던 손댄 줄과 막힌다 ---------- */

// 같은 주문이 같은 글자로 두 줄 읽혀 '같은 주문일 수 있음'으로 막혀 있는 사이에, 사장이 한 줄을 손님 문자대로 고쳐 두었다.
// 새 문자로 다시 읽혀 AI가 이번에는 한 줄만 적으면, 그 새 줄은 고친 줄이 가져가려다(처음 값이 같다) 버려지는 둘째 줄의 자리로 풀려 들어간다.
// 전에는 그 새 줄과 고친 줄을 지금 글자로만 견줘서, 글자가 달라진 두 줄이 표시 없이 둘 다 나갔다.
for (const [name, patch] of [['H1. 품목을 고친 줄', { items: '갈치 2' }], ['H2. 품목과 주소를 고친 줄', { items: '갈치 2', address: `${BUSAN} 2층` }]]) {
  test(`${name}: 같은 주문 두 줄 가운데 한 줄을 고친 뒤 다시 읽혀 한 줄만 나오면, 두 줄이 표시 없이 둘 다 나가지 않는다`, async () => {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('H1', '2026-12-14T09:00:00', '갈치 2 부산 동생네로 부산시 마바구 사아로 7 2층'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: BUSAN }), order({ items: '생선 2', address: BUSAN })] }));
    assert.ok(hasMark(shop.rows[1], 'maybe_same'), show(shop));
    editRow(shop, 1, patch, NOON); // 사장이 첫 줄을 손님 문자대로 고쳤다 (둘째 줄은 아직 보지 않았다)
    receive(shop, sms('H2', '2026-12-14T10:00:00', '입금했어요'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: BUSAN })] })); // 이번에는 한 번만 적었다
    assert.equal(live(shop).length, 2, show(shop)); // 어느 줄이 없어진 것인지 모르니 둘 다 남긴다
    const fresh = live(shop).find((r) => r.id > 2);
    assert.ok(fresh && hasMark(fresh, 'maybe_same') && fresh.pairs.some((p) => p[0] === 1), show(shop));
    assert.ok(blocked(shop), show(shop));
  });
}

test('H1 갈래: 사장이 두 줄을 "다른 주문이에요"로 확인해 두었으면, 다시 읽혀 둘째 줄의 자리를 이은 새 줄과는 다시 묻지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('H1', '2026-12-14T09:00:00', '갈치 2 두 번 보내 주세요 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: BUSAN }), order({ items: '생선 2', address: BUSAN })] }));
  assert.ok(dismissMark(shop, 2, 'maybe_same'), show(shop)); // 같은 곳으로 두 번 보내는 주문이다
  editRow(shop, 2, { items: '갈치 2' }, NOON); // 확인한 줄을 고쳤다. 첫 줄은 손대지 않아 다시 읽으면 버려지는 줄이다
  receive(shop, sms('H2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: BUSAN })] }));
  assert.equal(live(shop).length, 2, show(shop)); // 두 주문 다 남는다
  assert.deepEqual(wouldSend(shop).length, 2, show(shop));
});

test('H1 갈래: 같은 주문이 짝 없이 두 줄로 읽혀(이름 글자가 달라 견주지 못함) 한 줄을 고친 뒤 다시 읽혀 한 줄만 나오면, 풀려 들어간 새 줄은 고친 줄과 직접 짝지어진다', async () => {
  // 둘 다 주소 없이 읽힌 두 줄은 받는 사람 이름이 같을 때만 견주므로, AI가 이름을 한 글자 달리 적으면 짝이 없다.
  // 그러면 풀려 들어간 새 줄이 둘째 줄에게서 이어받을 짝도 없어서, 고친 줄과 직접 짝짓지 않으면 주소를 채운 뒤 두 줄이 표시 없이 나간다.
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('N1', '2026-12-14T09:00:00', '갈치 2 보내 주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: '' }), order({ items: '생선 2', address: '', recipient_name: '김영히' })] }));
  assert.ok(!shop.rows[1].pairs?.length, show(shop)); // 짝 없이 두 줄
  editRow(shop, 1, { items: '갈치 2', address: BUSAN }, NOON); // 사장이 손님과 통화하고 첫 줄을 채웠다
  receive(shop, sms('N2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: '' })] }));
  const fresh = live(shop).find((r) => r.id > 2);
  assert.ok(fresh && fresh.pairs.some((p) => p[0] === 1), show(shop));
  editRow(shop, fresh.id, { address: BUSAN }, NOON); // 빈 주소를 같은 곳으로 채워도
  assert.ok(blocked(shop), show(shop)); // 같은 주문일 수 있어서 막힌다
});

test('자리 잇기: 버려지는 줄이 되살렸다 다시 뺀 줄과 "뺀 주문과 비슷함"이었으면, 그 자리를 이은 새 줄도 그 표시를 잇는다 (받는 곳이 달라도)', async () => {
  // 되살린 줄과의 짝은 받는 곳을 보지 않고 'd'로 적힌다. 그 줄을 다시 빼면 짝지어진 줄이 '뺀 주문과 비슷함'이 되는데,
  // 다시 읽혀 새 줄로 바뀔 때 그 짝을 이어받지 않으면 받는 곳이 달라 다시 견줘도 걸리지 않아 표시가 말없이 사라진다.
  const SEOUL = '서울시 가나구 다라로 12 301호';
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('D1', '2026-12-14T09:00:00', '갈치 2 부산으로 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: BUSAN })] }));
  dropRow(shop, 1); restoreRow(shop, 1, NOON); // 취소로 뺐다가 잘못 되살렸다
  receive(shop, sms('D2', '2026-12-14T10:00:00', '서울로 갈치 2 보내 주세요'));
  const both = [order({ address: BUSAN }), order({ address: SEOUL })];
  await readAll(shop, NOON, fakeAI({ [KEY]: both }));
  dropRow(shop, 1); // 다시 뺐다
  const seoul = live(shop).find((r) => r.address === SEOUL);
  assert.ok(seoul && hasMark(seoul, 'maybe_dropped'), show(shop));
  receive(shop, sms('D3', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: both }));
  const again = live(shop).find((r) => r.address === SEOUL);
  assert.ok(again && again.id !== seoul.id && hasMark(again, 'maybe_dropped'), show(shop));
  assert.ok(blocked(shop), show(shop));
});

test('자리 잇기: 버려지는 줄의 "뺀 주문과 비슷함" 상대가 보관 기간이 지나 지워졌어도, 그 자리를 이은 새 줄은 그 표시를 잇는다', async () => {
  // 취소로 뺀 주문이 출고일을 달고 다시 읽혀 맡아 둔 주문이 되었고, 그사이 뺀 줄은 보관 기간이 지나 지워졌다.
  // 새 문자로 다시 읽혀 새 줄로 바뀔 때 지워진 상대와의 짝을 버리면, 견줄 뺀 줄이 없어 표시가 말없이 사라지고 출고일에 나간다.
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('G1', '2026-12-14T09:00:00', '갈치 2 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: BUSAN })] }));
  dropRow(shop, 1); // 취소
  receive(shop, sms('G2', '2026-12-14T10:00:00', '갈치 2 다음 주 금요일에 보내 주세요'));
  const later = [order({ address: BUSAN, ship_date: '2026-12-25' })];
  await readAll(shop, NOON, fakeAI({ [KEY]: later }));
  const kept = live(shop).find((r) => r.id > 1);
  assert.ok(kept && hasMark(kept, 'maybe_dropped'), show(shop));
  shop.rows = shop.rows.filter((r) => r.id !== 1); // 뺀 줄이 보관 기간이 지나 지워졌다
  receive(shop, sms('G3', '2026-12-14T11:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: later }));
  const again = live(shop).find((r) => r.id > 1);
  assert.ok(again && again.id !== kept.id, show(shop)); // 새 줄로 바뀌었다
  assert.ok(hasMark(again, 'maybe_dropped') && again.pairs.some((p) => p[0] === 1 && p[1] === 'd'), show(shop));
});

test('H1 갈래: 비슷해서(처음 값이 달라서) 자리를 이은 새 줄은 사장의 "다른 주문이에요" 확인을 이어받지 않고 다시 묻는다', async () => {
  // 두 줄을 다른 주문으로 확인해 두었는데, 다시 읽기에서 AI가 다른 글자로 한 줄만 적었다. 그 새 줄이 어느 주문을 다시 읽은 것인지 모르니
  // 확인을 이어받아 말없이 넘기지 않는다 (처음 값이 같은 자리를 이었을 때만 이어받는다).
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('R1', '2026-12-14T09:00:00', '갈치 2 두 번 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: BUSAN }), order({ address: BUSAN })] }));
  assert.ok(dismissMark(shop, 2, 'maybe_same'), show(shop)); // 같은 곳으로 두 번 보내는 주문이다 (둘째 줄에서 눌렀다)
  receive(shop, sms('R2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리', address: BUSAN })] })); // 첫 줄(손대지 않음)의 자리를 비슷해서 잇는다
  const fresh = live(shop).find((r) => r.id > 2);
  assert.ok(fresh && hasMark(fresh, 'maybe_same') && fresh.pairs.some((p) => p[0] === 2), show(shop));
  assert.ok(blocked(shop), show(shop));
});

test('H1 갈래: 비슷해서(처음 값이 달라서) 자리를 이은 새 줄도 그 자리의 살아 있는 짝을 이어받아, 고친 줄과 막힌다', async () => {
  // 같은 주문이 같은 글자로 두 줄 읽혀 막혀 있는 사이에 사장이 첫 줄을 손님 문자대로 고쳤다. 다시 읽기에서 AI가 이번에는
  // 다른 글자('생선 2마리')로 한 줄만 적으면, 그 새 줄은 버려지는 둘째 줄의 자리를 비슷해서 잇는다. 둘째 줄이 고친 줄과 짝이던 것을
  // 이어받지 않으면, 글자가 달라진 고친 줄과 새 줄이 견주기에 걸리지 않아 같은 주문이 표시 없이 두 번 나간다.
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('S1', '2026-12-14T09:00:00', '갈치 2 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: BUSAN }), order({ items: '생선 2', address: BUSAN })] }));
  assert.ok(hasMark(shop.rows[1], 'maybe_same'), show(shop));
  editRow(shop, 1, { items: '갈치 2' }, NOON);
  receive(shop, sms('S2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2마리', address: BUSAN })] }));
  assert.equal(live(shop).length, 2, show(shop));
  const fresh = live(shop).find((r) => r.id > 2);
  assert.ok(fresh && hasMark(fresh, 'maybe_same') && fresh.pairs.some((p) => p[0] === 1), show(shop));
  assert.ok(blocked(shop), show(shop));
});

test('H1 갈래: 짝을 따라가서(뺀 줄의 글자로 다시 읽혀) 자리를 이은 새 줄도 그 자리의 살아 있는 짝을 이어받아, 고친 줄과 막힌다', async () => {
  // 같은 주문이 세 줄로 읽혔다. 사장은 셋째 줄을 겹쳐서 빼고, 첫 줄을 손님 문자대로 고쳤다(둘째 줄은 아직 보지 않았다).
  // 사장이 '다시 읽기'를 눌렀는데(같은 문자를 다시 읽는다) AI가 뺀 셋째 줄의 글자로 한 줄만 적으면, 그 새 줄은 뺀 줄에서 짝을 따라가
  // 버려지는 둘째 줄의 자리를 잇는다. 둘째 줄이 고친 첫 줄과 짝이던 것을 이어받지 않으면, 글자가 달라진 첫 줄과 새 줄이 표시 없이 둘 다 나간다.
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('T1', '2026-12-14T09:00:00', '갈치 2 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2', address: BUSAN }), order({ items: '생선 2', address: BUSAN }), order({ items: '생선 2마리', address: BUSAN })] }));
  assert.ok(dropRow(shop, 3), show(shop));
  editRow(shop, 1, { items: '갈치 2' }, NOON);
  assert.ok(hasMark(shop.rows[1], 'maybe_same'), show(shop)); // 둘째 줄은 아직 첫 줄과 막혀 있다
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 2마리', address: BUSAN })] }));
  assert.equal(live(shop).length, 2, show(shop));
  const fresh = live(shop).find((r) => r.id > 3);
  assert.ok(fresh && hasMark(fresh, 'maybe_same') && fresh.pairs.some((p) => p[0] === 1), show(shop));
  assert.ok(!hasMark(fresh, 'maybe_dropped'), show(shop)); // 짝을 따라가 이은 자리라, 겹쳐서 뺀 셋째 줄과는 견주지 않는다
  assert.ok(blocked(shop), show(shop));
});

test('흡수를 풀지 않아도 같다: 같은 주문 두 줄 가운데 한 줄을 고친 뒤 다시 읽혀 또 두 줄로 나오면, 둘째 줄의 자리를 이은 새 줄이 고친 줄과 막힌다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('W1', '2026-12-14T09:00:00', '갈치 2 부산시 마바구 사아로 7'));
  const two = [order({ items: '생선 2', address: BUSAN }), order({ items: '생선 2', address: BUSAN })];
  await readAll(shop, NOON, fakeAI({ [KEY]: two }));
  editRow(shop, 1, { items: '갈치 2' }, NOON);
  receive(shop, sms('W2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: two })); // 첫 새 줄은 고친 줄이 가져가고, 둘째 새 줄은 둘째 줄의 자리를 잇는다
  const fresh = live(shop).find((r) => r.id > 2);
  assert.ok(fresh && hasMark(fresh, 'maybe_same'), show(shop));
  assert.ok(blocked(shop), show(shop));
});

/* ---------- H3. 흡수를 풀 때 비슷한 자리는 뺀 줄을 다시 읽은 새 줄이 먼저 본다 ---------- */

test('H3. 서울(주소 없이 읽혀 보류)과 부산 갈치 가운데 부산 것이 두 줄로 읽혀 하나를 뺀 뒤 "다시 읽기"에서 AI가 뺀 줄의 글자로만 읽어도, 부산 주문이 사라지지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('H3', '2026-12-14T09:00:00', '갈치 2 우리집 / 갈치 2 부산 동생네 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '' }), order({ items: '칼치 2', address: BUSAN }), order({ items: '갈치 2', address: BUSAN })] }));
  holdRow(shop, 1, ''); // 우리집 주소를 몰라 보류해 두었다
  dropRow(shop, 2); // 부산 것이 두 줄로 읽혀서 칼치 줄을 뺐다 (겹쳐서 뺌)
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '' }), order({ items: '칼치 2', address: BUSAN })] }));
  const busan = live(shop).filter((r) => r.address === BUSAN);
  assert.ok(busan.length >= 1, show(shop));
  // 부산 줄은 뺀 칼치 줄을 그대로 다시 읽은 것이라 '뺀 주문과 비슷함'으로 막힌다 (겹쳐서 뺀 것인지 취소인지 사장이 고른다)
  assert.ok(busan.every((r) => hasMark(r, 'maybe_dropped')), show(shop));
});

/* ---------- P1. 짝 따라가기는 앞이 잘린 주소를 같은 곳으로 치지 않는다 ---------- */

test('P1. 301호와 303호 갈치 가운데 301호 것이 호수 없이 읽혀 짝지어졌고 303호를 취소로 뺀 뒤 다시 읽혀 301호 것이 다른 글자로 나오면, 취소한 303호 주문이 표시 없이 나가지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('P1', '2026-12-14T09:00:00', '갈치 2 서울시 가나구 다라로 12 301호 / 갈치 2 서울시 가나구 다라로 12 303호 (김영희 동생)'));
  const SHORT = '서울시 가나구 다라로 12';
  const H303 = '서울시 가나구 다라로 12 303호';
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: SHORT }), order({ address: H303 })] }));
  assert.ok(hasMark(shop.rows[1], 'maybe_same'), show(shop)); // 같은 읽기의 두 줄: 앞이 잘린 주소라 같은 곳일 수 있다고 막는다
  dropRow(shop, 2); // 303호 것은 손님이 전화로 취소했다
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '은갈치 2', address: '' }), order({ address: H303 })] }));
  const r303 = live(shop).filter((r) => r.address === H303);
  assert.ok(r303.length && r303.every((r) => hasMark(r, 'maybe_dropped') || hasMark(r, 'maybe_same')), show(shop));
  assert.ok(blocked(shop), show(shop));
});

test('P1 갈래: 짝이던 두 줄의 주소가 글자까지 같으면(겹쳐서 하나를 뺀 것) 다시 읽혀 뺀 줄의 글자로 나와도 남긴 주문의 자리를 표시 없이 잇는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('P1', '2026-12-14T09:00:00', '갈치 2 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ items: '갈치 2마리' })] }));
  dropRow(shop, 2); // 같은 주문이 두 줄로 읽혀서 하나를 뺐다
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }));
  assert.deepEqual(wouldSend(shop), ['갈치 2마리@서울시 가나구 다라로 12 301호'], show(shop));
});

/* ---------- P2. 고친 줄은 다른 읽기의 살아 있는 줄과도 다시 견준다 ---------- */

test('P2. "생선 3"으로 읽힌 주문을 "고등어 3, 부산"으로 고친 뒤 다시 읽혀 나온 "생선 3, 부산" 새 줄도 "고등어 3"으로 고치면, 두 줄이 표시 없이 둘 다 나가지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('P2a', '2026-12-14T09:00:00', '고등어 3 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 3', address: '' })] }));
  editRow(shop, 1, { items: '고등어 3', address: BUSAN }, NOON);
  receive(shop, sms('P2b', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생선 3', address: BUSAN })] }));
  const x = live(shop).find((r) => r.id !== 1);
  assert.ok(x, show(shop));
  editRow(shop, x.id, { items: '고등어 3' }, NOON); // 새 줄도 손님 문자대로 바로잡았다
  assert.ok(hasMark(x, 'maybe_same'), show(shop));
  assert.ok(blocked(shop), show(shop));
  // 사장이 '다른 주문이에요'로 확인하면 다시 고쳐도 다시 묻지 않는다
  assert.ok(dismissMark(shop, x.id, 'maybe_same'), show(shop));
  editRow(shop, x.id, { items: '고등어 3마리' }, NOON);
  assert.ok(!hasMark(x, 'maybe_same'), show(shop));
});

test('P2 갈래: 다른 읽기의 줄과는 품목, 번호, 주소, 출고일을 고쳤을 때만 다시 견준다 (이름만 고치면 견주지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('Q1', '2026-12-14T09:00:00', '다음 주 월요일에 고등어 3 부산시 마바구 사아로 7'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3', address: BUSAN, ship_date: '2026-12-21' })] }));
  editRow(shop, 1, { name: '김영희 님' }, NOON); // 사장이 손댄 줄 (다시 읽혀도 남는다)
  receive(shop, sms('Q2', '2026-12-14T10:00:00', '오늘도 고등어 3 하나 보내 주세요'));
  const again = [order({ items: '고등어 3', address: BUSAN, ship_date: '2026-12-21' }), order({ items: '고등어 3', address: BUSAN })];
  await readAll(shop, NOON, fakeAI({ [KEY]: again }));
  const x = live(shop).find((r) => r.id !== 1);
  assert.ok(x && !hasMark(x, 'maybe_same'), show(shop)); // 출고일이 달라 다른 주문으로 본다
  editRow(shop, x.id, { name: '김영희' }, NOON);
  assert.ok(!hasMark(x, 'maybe_same'), show(shop)); // 이름만 고쳤다
  editRow(shop, x.id, { shipDate: '2026-12-21' }, NOON); // 손님에게 물어 보니 같은 월요일 주문이었다
  assert.ok(hasMark(x, 'maybe_same') && x.pairs.some((p) => p[0] === 1), show(shop));
});

/* ---------- 빼기로 '같은 주문일 수 있음'이 풀리는 줄 (아홉 번째 검증을 반영하며 무작위 누르기에서 찾음) ---------- */

test('한 주문이 세 줄로 읽혀 막혀 있을 때 짝의 상대 줄을 빼면, 표시가 풀리는 줄을 빼기 바로 뒤에 알 수 있다 (화면이 그 줄로 데려간다)', async () => {
  // 처음 줄(사장이 고쳐 둠)과 다시 읽기에서 나온 두 줄이 '같은 주문일 수 있음'으로 막혀 있다. 두 새 줄끼리는 주소가 하나 비어 짝이 없다.
  // 손님이 전화로 취소해서 사장이 처음 줄을 빼면 두 새 줄의 표시가 같이 풀린다. 취소라서 뺀 것이면 두 줄도 빼야 한다.
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('T1', '2026-12-14T09:00:00', '대하 1kg 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }));
  receive(shop, sms('T2', '2026-12-14T10:00:00', '입금했어요'));
  editRow(shop, 1, { items: '대하 1키로' }, NOON); // 사장이 처음 줄을 고쳐 두어서 다시 읽어도 남는다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '왕대하 1kg' }), order({ items: '대하 1kg', address: '' })] }));
  const held = twinsHeldBy(shop, 1);
  assert.deepEqual(held.map((x) => x.id), [2, 3], show(shop));
  dropRow(shop, 1);
  assert.deepEqual(twinsFreed(held).map((x) => x.id), [2, 3], show(shop));
  assert.equal(hasMark(shop.rows.find((r) => r.id === 2), 'maybe_same'), false, show(shop));
});

test('짝의 상대 줄을 빼도 다른 짝으로 여전히 막혀 있는 줄은 표시가 풀린 줄로 알리지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('T1', '2026-12-14T09:00:00', '대하 1kg 서울시 가나구 다라로 12 301호'));
  // 같은 읽기에서 같은 곳으로 세 줄이 나왔다: 둘째 줄은 첫 줄과, 셋째 줄은 첫 줄과 둘째 줄과 짝이다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' }), order({ items: '대하 1kg' }), order({ items: '대하 1kg' })] }));
  const held = twinsHeldBy(shop, 1);
  assert.deepEqual(held.map((x) => x.id), [2, 3], show(shop));
  dropRow(shop, 1);
  assert.deepEqual(twinsFreed(held).map((x) => x.id), [2], show(shop)); // 셋째 줄은 둘째 줄과 여전히 막혀 있다
});

test('뺀 주문과 비슷하다던 짝("d")은 빼기 알림에 넣지 않는다: 되살렸던 줄을 다시 빼면 상대 줄은 "뺀 주문과 비슷함"으로 다시 막힌다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('U1', '2026-12-14T09:00:00', '갈치 2 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1); // 사장이 뺐다 (취소라고 들었다)
  receive(shop, sms('U2', '2026-12-14T10:00:00', '갈치 꼭 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리' })] }));
  const fresh = live(shop)[0];
  assert.ok(fresh && hasMark(fresh, 'maybe_dropped') && fresh.pairs.some((p) => p[0] === 1 && p[1] === 'd'), show(shop));
  assert.ok(restoreRow(shop, 1, NOON), show(shop)); // 잘못 뺐다고 보고 되살렸다
  assert.ok(hasMark(fresh, 'maybe_same'), show(shop));
  const held = twinsHeldBy(shop, 1);
  assert.deepEqual(held.map((x) => x.id), [], show(shop)); // 'd' 짝은 빼도 풀리지 않는다 ('뺀 주문과 비슷함'으로 돌아간다)
  dropRow(shop, 1);
  assert.ok(hasMark(fresh, 'maybe_dropped'), show(shop));
});
