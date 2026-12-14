// 12-14 여덟 번째 검증(일곱 번째 검증을 반영한 주문 흐름 수정을 다른 에이전트가 본 것)에서 찾은 실패의 가장 짧은 재현 (규칙 쪽, src/core).
// 고치기 전에는 여기 시험이 실패했다. 기대값은 "뺀 주문이 표시 없이 나가지 않는다, 주문이 말없이 사라지지 않는다,
// 이미 내보낸 주문이 표시 없이 한 번 더 나가지 않는다"이다.
// 지어낸 손님과 가짜 AI만 쓴다. 서버(화면과 요청) 쪽 재현은 tests/worker/verify8.test.js에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, receivePaste, readAll, closeOut, editRow, holdRow, dropRow, dismissMark, memoryOf, fillFromBook } from '../src/core/shop.js';
import { flagsOf } from '../src/core/rows.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
// 가짜 AI: 손님 이름표별로 정해 둔 주문을 답한다 (tests/verify7.test.js와 같은 모양)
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
const DJ = '대전시 자차구 카타로 5';
const show = (shop) => shop.rows.map((r) => `#${r.id} ${r.source} ${r.status}${r.exported ? ' 내보냄' : ''} [${r.items}|${r.address}] 표시=${flagsOf(r).join(',') || '없음'} 짝=${JSON.stringify(r.pairs)}`).join(' / ');
const closeTwice = (s, now) => { const r = closeOut(s, now); return r.reason === 'raised' ? closeOut(s, now) : r; };
// 지금 마감하면 무엇이 나가는지 (자료는 건드리지 않는다)
const wouldSend = (shop, now = NOON) => { const r = closeTwice(structuredClone(shop), now); return r.ok ? r.lines.map((l) => `${l[0]}@${l[3]}`) : `막힘(${r.reason})`; };
const hasMark = (r, m) => flagsOf(r).includes(m);
const live = (shop) => shop.rows.filter((r) => !r.exported && r.status !== 'drop');

/* ---------- G, E. 다른 글자로 다시 읽혀 비슷한 자리를 이은 새 줄도 뺀 줄과 견준다 ---------- */

test('G. 서울 주문을 전화 취소로 뺀 뒤 다시 읽혀 취소한 주문이 주소 없이 나오면, 주소록 주소가 채워진 부산 주문의 자리를 이어도 "뺀 주문과 비슷함"으로 막힌다', async () => {
  const shop = newShop({ strictMarks: true });
  shop.book[KEY] = [{ name: '김영희', phone: '010-0000-0001', address: SEOUL, date: '2026-12-10' }];
  receive(shop, sms('G1', '2026-12-14T09:00:00', '대하 1kg 우리집 서울 301호 / 대하 1kg 부산 동생네 부산시 마바구 사아로 7'));
  // 부산 것은 주소 없이 읽혀 주소록이 서울을 채웠다. 두 줄은 같은 주문일 수 있음으로 짝지어진다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg', address: SEOUL }), order({ items: '대하 1키로', address: '' })] }));
  dropRow(shop, 1); // 서울(우리집) 것을 손님이 전화로 취소했다
  receive(shop, sms('G2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '왕대하 1kg', address: '' }), order({ items: '대하 1kg', address: BUSAN })] }));
  const x = shop.rows.find((r) => r.status !== 'drop' && r.items === '왕대하 1kg');
  assert.ok(x && hasMark(x, 'maybe_dropped'), `전화로 취소한 주문이 표시 없이 나간다: ${wouldSend(shop)} / ${show(shop)}`);
  assert.match(String(wouldSend(shop)), /^막힘/);
});

test('E. 같은 주문일 수 있다던 두 주문(301호, 호수가 잘린 303호) 가운데 301호를 전화 취소로 뺀 뒤 301호가 다른 글자로 다시 읽히면 막힌다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('E1', '2026-12-14T09:00:00', '갈치 2 301호 우리집 / 갈치 2 303호 옆집'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2마리', address: SEOUL }), order({ items: '갈치 2마리', address: '서울시 가나구 다라로 12' })] }));
  assert.ok(hasMark(shop.rows[1], 'maybe_same'), show(shop));
  receive(shop, sms('E2', '2026-12-14T10:00:00', '옆집 것은 취소할게요'));
  dropRow(shop, 1); // 301호 것도 손님이 전화로 취소했다
  // 다시 읽기: 취소된 303호 것은 빼고, 301호 것을 다른 글자로 호수 없이 읽었다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '은갈치 2', address: '서울시 가나구 다라로 12' })] }));
  const x = live(shop)[0];
  assert.ok(x && hasMark(x, 'maybe_dropped'), `전화로 취소한 주문이 표시 없이 나간다: ${wouldSend(shop)} / ${show(shop)}`);
});

/* ---------- C. 사람이 고친 줄을 뺀 줄과 다시 견줄 때 빈 주소와 주소록 주소도 막는 쪽으로 ---------- */

for (const [name, book] of [['C1 (뺀 줄이 주소 없음)', false], ['C2 (뺀 줄의 빈 주소를 주소록이 채움)', true]]) {
  test(`${name}. 같은 주문이 "갈치 2"와 "생선 2(부산)"로 읽혀 갈치 줄을 전화 취소로 뺀 뒤, 생선 줄의 품목을 갈치로 고치면 막힌다`, async () => {
    const shop = newShop({ strictMarks: true });
    if (book) shop.book[KEY] = [{ name: '김영희', phone: '010-0000-0001', address: SEOUL, date: '2026-12-10' }];
    receive(shop, sms('C1', '2026-12-14T09:00:00', '갈치 2 부산 동생네 부산시 마바구 사아로 7'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '' }), order({ items: '생선 2', address: BUSAN })] }));
    dropRow(shop, 1); // 손님이 전화로 갈치를 취소했다
    editRow(shop, 2, { items: '갈치 2' }, NOON); // 사장이 '생선'을 문자대로 '갈치'로 고쳤다 (같은 주문이 됐다)
    assert.ok(hasMark(shop.rows.find((r) => r.id === 2), 'maybe_dropped'), `취소한 주문이 표시 없이 나간다: ${wouldSend(shop)} / ${show(shop)}`);
    // 이름만 고치면 다시 견주지 않는다 (일곱 번째 검증)
    const shop2 = newShop({ strictMarks: true });
    receive(shop2, sms('C1', '2026-12-14T09:00:00', '갈치 2 부산 동생네 부산시 마바구 사아로 7'));
    await readAll(shop2, NOON, fakeAI({ [KEY]: [order({ address: '' }), order({ items: '생선 2', address: BUSAN })] }));
    dropRow(shop2, 1);
    editRow(shop2, 2, { name: '김영희님' }, NOON);
    assert.equal(hasMark(shop2.rows.find((r) => r.id === 2), 'maybe_dropped'), false, show(shop2));
  });
}

test('C3 (망가뜨리기에서 찾은 빈틈). 고친 줄의 주소를 주소록이 채웠으면, 뺀 줄과 다시 견줄 때 AI가 읽은 빈 주소로도 견준다', async () => {
  const shop = newShop({ strictMarks: true });
  shop.book[KEY] = [{ name: '김영희', phone: '010-0000-0001', address: SEOUL, date: '2026-12-10' }];
  receive(shop, sms('C3', '2026-12-14T09:00:00', '갈치 2 부산 동생네 부산시 마바구 사아로 7'));
  // 같은 주문이 '갈치 2'(부산)와 주소 없는 '생선 2'로 읽혔다. 생선 줄의 빈 주소는 주소록이 서울로 채웠다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: BUSAN }), order({ items: '생선 2', address: '' })] }));
  const fish = shop.rows.find((r) => r.items === '생선 2');
  assert.equal(fish.address, SEOUL, show(shop));
  dropRow(shop, 1); // 손님이 전화로 갈치를 취소했다
  editRow(shop, fish.id, { items: '갈치 2' }, NOON); // 사장이 '생선'을 문자대로 '갈치'로 고쳤다
  assert.ok(hasMark(shop.rows.find((r) => r.id === fish.id), 'maybe_dropped'), `취소한 주문이 주소록 주소를 달고 표시 없이 나간다: ${wouldSend(shop)} / ${show(shop)}`);
});

/* ---------- D. 손댄 줄이 다른 주문의 새 줄을 가져가 그 주문이 말없이 사라지지 않는다 ---------- */

test('D. 같은 품목을 두 곳으로 주문했는데 둘 다 주소 없이 읽혀 한 줄에만 주소를 채운 뒤 다시 읽히면, 다른 주문이 사라지지 않고 막혀서 사장이 고른다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('D1', '2026-12-14T09:00:00', '병어 2 부산 동생네 / 병어 2 대전 언니네'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2마리', address: '' }), order({ items: '병어 2마리', address: '' })] }));
  editRow(shop, 1, { address: BUSAN }, NOON); // 사장이 손님에게 물어 첫 줄(부산)만 채웠다
  receive(shop, sms('D2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2마리', address: BUSAN }), order({ items: '병어 2마리', address: '' })] }));
  const rows = live(shop);
  assert.ok(rows.some((r) => !r.address), `대전 주문이 말없이 사라졌다: ${show(shop)}`);
  assert.match(String(wouldSend(shop)), /^막힘/, '어느 줄이 어느 주문인지 사장이 고른다');
  // 사장이 고른다: 부산이 두 줄이면 새로 읽힌 부산 줄을 빼고, 주소 없는 줄은 다른 주문이라 대전 주소를 채운다
  const dupBusan = rows.find((r) => r.id !== 1 && r.address === BUSAN);
  dropRow(shop, dupBusan.id);
  const dj = live(shop).find((r) => !r.address);
  editRow(shop, dj.id, { address: DJ }, NOON);
  if (hasMark(dj, 'maybe_same')) dismissMark(shop, dj.id, 'maybe_same');
  assert.deepEqual(wouldSend(shop).sort(), [`병어 2마리@${BUSAN}`, `병어 2마리@${DJ}`].sort(), show(shop));
});

test('D. 손댄 줄이 같은 처음 값의 새 줄을 가져가도 버려지는 줄의 자리가 다른 새 줄로 이어지면, 예전처럼 가져간다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('D1', '2026-12-14T09:00:00', '병어 2 부산 / 갈치 1 부산'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN }), order({ items: '갈치 1', address: BUSAN })] }));
  holdRow(shop, 1, ''); // 병어는 사장이 맡아 뒀다
  receive(shop, sms('D2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN }), order({ items: '갈치 1', address: BUSAN })] }));
  assert.equal(shop.rows.filter((r) => r.status !== 'drop' && r.items === '병어 2').length, 1, show(shop));
  assert.equal(shop.rows.filter((r) => r.status !== 'drop' && r.items === '갈치 1').length, 1, show(shop));
});

test('D (무작위 누르기 씨앗 650). 손댄 줄과 같은 글자로 다시 읽힌 다른 주문이, 다른 글자로 읽혔던 그 주문의 줄이 버려질 때 손댄 줄에 흡수되어 사라지지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('D1', '2026-12-14T09:00:00', '병어 2 부산 동생네 / 병어 2 하나 더 (주소는 나중에)'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2마리', address: '' }), order({ items: '병어 2', address: '' })] }));
  editRow(shop, 1, { address: BUSAN }, NOON); // 사장이 첫 줄에 부산을 채웠다
  receive(shop, sms('D2', '2026-12-14T10:00:00', '입금했어요'));
  // 다시 읽기: 부산 것을 '병어 2'로 주소까지 읽고, 주소 없는 다른 주문을 이번에는 '병어 2마리'로 읽었다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN }), order({ items: '병어 2마리', address: '' })] }));
  assert.ok(live(shop).some((r) => !r.address), `주소를 아직 모르는 둘째 주문이 말없이 사라졌다: ${show(shop)}`);
  assert.match(String(wouldSend(shop)), /^막힘/);
});

test('D (무작위 누르기 씨앗 645). 주소까지 읽혔던 주문이 이번에 주소 없이 읽혀 손댄 줄과 같은 글자가 되어도, 흡수되어 사라지지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('D1', '2026-12-14T09:00:00', '고등어 3손 하나는 대전 (주소는 다시 보낼게요) / 고등어 3손 하나는 서울 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3손', address: '' }), order({ items: '고등어 3손', address: SEOUL })] }));
  holdRow(shop, 1, ''); // 주소를 몰라 첫 줄(대전 것)을 맡아 뒀다
  receive(shop, sms('D2', '2026-12-14T10:00:00', '대전시 자차구 카타로 5 입니다'));
  // 다시 읽기: 대전 것은 '고등어 3'으로 주소까지 읽고, 서울 것은 이번에 주소를 놓쳤다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3손', address: '' }), order({ items: '고등어 3', address: DJ })] }));
  const rows = live(shop);
  assert.ok(rows.some((r) => r.id !== 1 && r.items === '고등어 3손'), `서울 주문이 말없이 사라졌다: ${show(shop)}`);
  assert.match(String(wouldSend(shop)), /^막힘/);
});

test('D (망가뜨리기에서 찾은 빈틈). 손댄 줄이 가져가지 않고 버려지는 줄의 자리를 처음 값 그대로 이은 새 줄은, 그 줄과 겹쳐서 뺀 줄과 "뺀 주문과 비슷함"으로 견주지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('D1', '2026-12-14T09:00:00', '병어 2 부산시 마바구 사아로 7'));
  // 같은 주문이 세 줄로 읽혔다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN }), order({ items: '병어 2', address: BUSAN }), order({ items: '병어 2', address: BUSAN })] }));
  holdRow(shop, 1, ''); // 사장이 첫 줄을 맡아 두고
  dropRow(shop, 3); // 셋째 줄은 겹친 줄이라 뺐다 (둘째 줄은 그대로 뒀다)
  receive(shop, sms('D2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN })] }));
  const x = live(shop).find((r) => r.id !== 1);
  assert.ok(x, `손대지 않은 둘째 줄의 자리가 사라졌다: ${show(shop)}`);
  assert.equal(hasMark(x, 'maybe_dropped'), false, `겹쳐서 뺀 줄 때문에 "뺀 주문과 비슷함"이 붙었다 (안내대로 빼면 주문이 빠진다): ${show(shop)}`);
  assert.match(String(wouldSend(shop)), /^막힘/, '맡아 둔 줄과는 같은 주문일 수 있어서 사장이 고른다');
});

/* ---------- F. 빈칸을 채운 뒤 이미 내보낸 줄과 다시 견준다 ---------- */

for (const how of ['빈칸 저장', '지난번 주소']) {
  test(`F (${how}). 한 주문이 주소 있는 줄과 빈 줄로 읽혀 빈 줄을 보류하고 마감한 뒤, 빈 줄에 같은 주소를 채우면 "이미 내보낸 주문일 수 있음"으로 막힌다`, async () => {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('F1', '2026-12-14T09:00:00', '대하 1키로 대전시 자차구 카타로 5 로 보내주세요'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1키로', address: DJ }), order({ items: '대하 1키로', address: '' })] }));
    holdRow(shop, 2, ''); // 주소를 몰라 보류하고 오늘 것을 먼저 보낸다
    assert.ok(closeTwice(shop, NOON).ok);
    const later = NOON + 3600000;
    if (how === '빈칸 저장') editRow(shop, 2, { address: DJ }, later);
    else { const e = memoryOf(shop, shop.rows[1]).find((y) => y.address === DJ); assert.ok(e); fillFromBook(shop, 2, e.address, later); }
    const y = shop.rows.find((r) => r.id === 2);
    assert.ok(hasMark(y, 'maybe_sent'), `방금 나간 주문이 표시 없이 한 번 더 나간다: ${wouldSend(shop, later)} / ${show(shop)}`);
    // 사장이 '새 주문이에요'로 확인하면, 그 뒤에 다른 칸을 고쳐도 같은 내보낸 줄로 다시 묻지 않는다
    assert.ok(dismissMark(shop, 2, 'maybe_sent'));
    editRow(shop, 2, { items: '대하 1키로 ' }, later);
    editRow(shop, 2, { phone: '010-0000-0001' }, later);
    assert.equal(hasMark(shop.rows.find((r) => r.id === 2), 'maybe_sent'), false, show(shop));
  });
}

test('F3 (망가뜨리기에서 찾은 빈틈). 붙여 넣은 글의 줄은 빈칸을 채운 뒤 사흘 전에 내보낸 줄과도 다시 견준다', async () => {
  const shop = newShop({ strictMarks: true });
  // 사흘 전(12-11)에 문자로 받은 주문이 대전으로 나갔다
  const OLD = at('2026-12-11T12:00:00');
  receive(shop, sms('F3a', '2026-12-11T09:00:00', '대하 1키로 대전시 자차구 카타로 5 로 보내주세요'));
  await readAll(shop, OLD, fakeAI({ [KEY]: [order({ items: '대하 1키로', address: DJ })] }));
  assert.ok(closeTwice(shop, OLD).ok);
  // 오늘 카카오톡 대화를 붙여 넣었는데 그 대화에 사흘 전 주문이 같이 들어 있었다. 번호와 주소 없이 읽혔다
  const got = receivePaste(shop, '김영희 오전 9:00\n대하 1키로 보내주세요 주소는 지난번 거기요', NOON);
  await readAll(shop, NOON, fakeAI({ [got.key]: [order({ items: '대하 1키로', recipient_phone: '', address: '' })] }));
  const y = shop.rows.find((r) => r.threadKey === got.key);
  assert.ok(y, show(shop));
  // 사장이 빈칸(번호와 주소)을 채웠다
  editRow(shop, y.id, { phone: '010-0000-0001', address: DJ }, NOON);
  assert.ok(hasMark(shop.rows.find((r) => r.id === y.id), 'maybe_sent'), `사흘 전에 나간 주문이 표시 없이 한 번 더 나간다: ${wouldSend(shop)} / ${show(shop)}`);
});
