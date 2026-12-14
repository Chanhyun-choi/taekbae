// 12-14 다섯 번째 검증(네 번째 검증을 반영한 주문 흐름 수정을 다른 에이전트가 본 것)에서 찾은 실패의 가장 짧은 재현 (규칙 쪽, src/core).
// 고치기 전에는 여기 시험이 실패했다. 기대값은 "같은 주문이 표시 없이 두 번 나가지 않는다,
// 주문이 사람 손 없이 사라지지 않는다, 뺀 주문이 표시 없이 나가지 않는다"이다.
// 지어낸 손님과 가짜 AI만 쓴다. 서버(화면과 요청) 쪽 재현은 tests/worker/verify5.test.js에 있다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, rereadThread, threadsOf, addRow, noticeOf, skipThread, shownTag, sigOf, fillFromBook, goneOf } from '../src/core/shop.js';
import { BLOCKING, flagsOf } from '../src/core/rows.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
const DAY = 86400000;
// 가짜 AI: 손님 이름표별로 정해 둔 주문을 답한다 (tests/verify4.test.js와 같은 모양). 값이 Error면 그 손님의 읽기는 실패한다.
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

/* ---------- A. '새 주문이에요'를 누른 뒤 뺀 줄을 되살리면 다시 견주지 않는다 ---------- */

test('A. 뺀 주문이 다시 읽혀 "새 주문이에요"를 누른 뒤, 빼 둔 처음 줄을 되살리면 두 줄이 서로 막아야 한다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1); // 손님이 전화로 취소했다
  receive(shop, sms('A2', '2026-12-14T10:00:00', '아까 취소한 거 그냥 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  assert.ok(shop.rows[1].marks.includes('maybe_dropped'), show(shop));
  dismissMark(shop, 2, 'maybe_dropped'); // 손님이 다시 보내 달라고 했으니 '새 주문이에요' (화면의 안내 그대로)
  // 사장이 '뺀 주문' 칸에서 처음 줄도 되살렸다 (같은 주문을 두 번 살린 실수).
  // 되살리기는 살아 있는 줄과 다시 견준다고 되어 있지만, '새 주문이에요'가 적은 rejected 때문에 견주지 않는다.
  restoreRow(shop, 1, NOON);
  assert.ok(blocked(shop), `같은 주문이 두 번 나간다: ${JSON.stringify(wouldSend(shop))} / ${show(shop)}`);
});

/* ---------- B. 겹침 처리로 한 줄을 뺀 뒤 같은 문자를 다시 읽으면 주문이 사라진다 ---------- */

test('B. 같은 주문이 두 줄로 읽혀 한 줄을 뺀 뒤 "다시 읽기"가 되면, 남은 주문이 사라지지 않아야 한다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('B1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] })); // 같은 주문을 두 번 읽었다
  assert.ok(shop.rows[1].marks.includes('maybe_same'));
  dropRow(shop, 2); // 안내대로 하나를 뺐다. 손대지 않은 #1이 남는다
  assert.deepEqual(wouldSend(shop), ['갈치 2']);
  rereadThread(shop, KEY, NOON); // 다른 기기의 옛 화면에 남아 있던 '다시 읽기' (서버는 이름표를 보지 않는다)
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] })); // 이번에는 한 줄로 읽었다
  assert.deepEqual(wouldSend(shop), ['갈치 2'], show(shop));
});

/* ---------- C. 겹침 처리로 한 줄을 뺀 뒤 손님의 새 문자가 오면, 남은 주문이 '뺀 주문과 비슷함' 줄로 바뀐다 ---------- */

test('C. 같은 주문 두 줄 가운데 하나를 뺀 뒤 "입금했어요"가 오면, 남은 주문에 "빼 주세요"로 읽히는 표시가 붙지 않아야 한다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('C1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  dropRow(shop, 2); // 겹친 두 줄 가운데 하나를 뺐다 (취소가 아니다)
  receive(shop, sms('C2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  // 손대지 않은 #1은 버려지고 새 줄이 생긴다. 새 줄은 빼 둔 #2(겹친 줄)와 비슷하다고 '뺀 주문과 비슷함'이 붙는다.
  // 화면의 안내는 "손님이 다시 보내 달라고 한 것이면 '새 주문이에요', 아니면 빼 주세요"다. 손님은 다시 보내 달라고 하지 않았다.
  const rows = live(shop);
  assert.equal(rows.length, 1, show(shop));
  assert.ok(!rows[0].marks.includes('maybe_dropped'), `남은 단 하나의 주문에 '뺀 주문과 비슷함'이 붙었다. 안내대로 빼면 주문이 빠진다: ${show(shop)}`);
});

/* ---------- D. 같은 읽기의 두 줄 가운데 한쪽만 주소가 비었으면 견주지 않고, 빈칸을 채운 뒤에도 견주지 않는다 ---------- */

test('D. 같은 캡처에서 같은 주문이 주소 있는 줄과 주소 빈 줄로 읽혀, 빈칸을 채우면 두 줄이 서로 막아야 한다', async () => {
  const SHOT = 'sverify6shot';
  const shop = newShop({ strictMarks: true });
  receive(shop, { id: 'shot-1', from: SHOT, to: '', type: 'shot', body: '', media: [{ url: '' }, { url: '' }], at: at('2026-12-14T10:00:00') });
  // 겹치게 나눠 올린 긴 캡처: 둘째 장의 겹친 자리에는 주소가 잘려 있었다
  await readAll(shop, NOON, fakeAI({ [SHOT]: [order(), order({ address: '' })] }));
  editRow(shop, 2, { address: FULL.address }, NOON); // 빈칸 저장 (마감을 풀려면 해야 하는 일)
  assert.ok(blocked(shop), `같은 주문이 두 번 나간다: ${JSON.stringify(wouldSend(shop))} / ${show(shop)}`);
  assert.ok(shop.rows[1].marks.includes('maybe_same'), show(shop));
});

/* ---------- E. 뺀 줄에 '보류'를 누르면 되살리기 없이 맡아 둔 주문이 된다 ---------- */

test('E. 다른 기기에서 뺀 줄에 옛 화면의 "보류"를 누르면, 뺀 주문이 다음 마감에 표시 없이 나가지 않아야 한다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('E1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1); // 폰에서 뺐다 (손님이 취소)
  holdRow(shop, 1, ''); // PC의 옛 화면에서 '보류' (서버는 줄의 상태를 보지 않는다)
  assert.ok(closeOut(shop, NOON).ok);
  const next = wouldSend(shop, NOON + DAY);
  assert.ok(typeof next === 'string' || !next.length, `빼 둔(취소된) 주문이 다음 마감에 나간다: ${JSON.stringify(next)} / ${show(shop)}`);
});

/* ---------- F. 손으로 넣은 줄과 AI 줄의 짝이 AI 줄에만 적혀, AI 줄이 나간 뒤 손 줄을 되살리면 못 잡는다 ---------- */

test('F. 손으로 넣은 "새우 1"과 AI의 "대하 1kg"이 짝이던 손님: 손 줄을 빼고 AI 줄을 내보낸 뒤 손 줄을 되살리면 막아야 한다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('F1', '2026-12-14T09:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen: 'F1', wasOpen: true }, NOON);
  receive(shop, sms('F2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }));
  const ai = shop.rows.find((r) => r.source === 'ai');
  assert.ok(ai.marks.includes('maybe_same'), show(shop));
  dropRow(shop, hand.id); // 같은 주문이니 손 줄을 뺐다
  dismissMark(shop, ai.id, 'new_msg');
  assert.ok(closeOut(shop, NOON).ok); // AI 줄이 나갔다
  restoreRow(shop, hand.id, NOON); // 마감 전에 열어 둔 다른 기기의 옛 화면에서 '되살리기'
  assert.ok(blocked(shop, NOON + 1000), `내보낸 주문이 한 번 더 나간다: ${JSON.stringify(wouldSend(shop, NOON + 1000))} / ${show(shop)}`);
});

/* ---------- K. 넣는 화면을 연 사이에 AI가 읽은 줄 가운데, 저장할 때 빠져 있던 줄과는 짝을 적지 않는다 ---------- */

test('K. 넣는 화면을 연 사이에 AI가 같은 주문을 두 줄로 읽고 한 줄이 빠진 채 저장하면, 그 줄을 되살렸을 때 손 줄과 막아야 한다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('K1', '2026-12-14T09:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const readAt = shop.readNo; // PC에서 넣는 화면을 열었다
  const seen = sigOf(T(shop));
  rereadThread(shop, KEY, NOON); // 폰에서 '다시 읽기'
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' }), order({ items: '대하 1kg' })] }));
  dropRow(shop, 2); // 폰에서 겹친 줄 하나를 뺐다
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen, wasOpen: true, readAt }, NOON); // PC에서 저장
  // 저장할 때 살아 있던 #1과 짝을 적고, 빠져 있던 #2와도 적는다. #2는 살아 있는 #1과 같은 주문으로 짝지어진 채 빠졌으니
  // (겹쳐서 뺀 줄) 'd'가 아니라 's'로 적는다 (12-14 여섯 번째 검증. 'd'로 적으면 손 줄에 "뺀 주문과 비슷함"이 붙어 안내대로 빼면 주문이 빠졌다)
  assert.deepEqual(hand.pairs, [[1, 's'], [2, 's']]);
  assert.deepEqual(hand.marks.filter((m) => m.startsWith('maybe')), ['maybe_same']);
  dropRow(shop, 1); // 손 줄을 남기려고 AI 줄을 뺐다
  assert.deepEqual(wouldSend(shop), ['새우 1'], '같은 주문의 AI 줄 둘이 다 빠졌으니 손 줄 하나만 나간다');
  assert.ok(!blocked(shop), show(shop));
  restoreRow(shop, 2, NOON); // '뺀 주문' 칸에서 #2를 잘못 되살렸다
  assert.ok(blocked(shop), `같은 주문이 두 번 나간다: ${JSON.stringify(wouldSend(shop))} / ${show(shop)}`);
});

/* ---------- 알림 ---------- */

test('알림 1. 알림 글 안에 " / "가 들어 있으면 같은 알림이 두 칸에 두 번 보이지 않아야 한다', async () => {
  const shop = newShop({ strictMarks: true });
  const X = '취소 문의 / 환불 계좌 질문'; // AI가 알림 두 가지를 한 줄에 적었다
  receive(shop, sms('M1', '2026-12-14T10:00:00', '어제 주문 취소되나요? 환불은 어느 계좌로 되나요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: X } }));
  receive(shop, sms('M2', '2026-12-14T10:10:00', '네'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  skipThread(shop, KEY, NOON, shownTag(shop, T(shop)));
  receive(shop, sms('M3', '2026-12-14T10:20:00', '확인 부탁드려요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: { orders: [], attention: X } }));
  assert.deepEqual(noticeOf(shop, T(shop)), { now: X, past: '' });
});

test('알림 2. 280자 알림이 세 번 이어지면 가장 오래된 알림은 첫머리 없이 꼬리만 남는다 (무엇에 대한 알림인지 모른다)', async () => {
  // 마감 세 번에 걸쳐 '봤어요'를 누르지 않은 긴 알림이 셋 쌓인다 (AI가 적은 알림 하나는 받을 때 280자로 덜어진다)
  const long = (head, ch) => `${head}: ${ch.repeat(400)}`;
  const heads = ['환불 요청', '교환 요청', '주소 변경 요청'];
  let now = NOON;
  const shop2 = newShop({ strictMarks: true });
  for (let i = 0; i < heads.length; i++) {
    receive(shop2, sms(`L${i}`, `2026-12-1${4 + i}T10:00:00`, heads[i]));
    await readAll(shop2, now, fakeAI({ [KEY]: { orders: [], attention: long(heads[i], '가') } }));
    assert.ok(closeOut(shop2, now).ok);
    now += DAY;
  }
  receive(shop2, sms('L9', '2026-12-17T10:00:00', '감사합니다'));
  await readAll(shop2, now, fakeAI({ [KEY]: [] }));
  const past = noticeOf(shop2, T(shop2)).past;
  assert.ok(past.includes('환불 요청'), `가장 오래된 알림의 첫머리가 덜어졌다: ${past.slice(0, 30)}…`);
});

/* ---------- 같은 읽기의 두 줄: 서울 말고 다른 도의 줄임말 ---------- */

test('같은 읽기의 두 줄이 "경상남도"와 "경남"으로만 다르면 같은 곳으로 보고 막아야 한다 (서울만 맞춰 둠)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('P1', '2026-12-14T09:00:00', '갈치 2 김영희 경상남도 가나시 다라로 12'));
  receive(shop, sms('P2', '2026-12-14T09:05:00', '갈치 2 김영희 경남 가나시 다라로 12')); // 같은 주문을 또 보냈다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '경상남도 가나시 다라로 12' }), order({ address: '경남 가나시 다라로 12' })] }));
  assert.ok(blocked(shop), `같은 주문이 두 번 나간다: ${JSON.stringify(wouldSend(shop))} / ${show(shop)}`);
});

/* ---------- 고친 뒤에 더한 시험 (12-14 다섯 번째 검증을 반영하며) ---------- */

test('같은 주문 두 줄 가운데 하나를 뺀 뒤 같은 문자를 다시 읽어 이번에도 두 줄이 나오면 남는 주문은 하나다 (두 번째 줄은 뺀 줄이 가져간다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('G1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  dropRow(shop, 2);
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  assert.deepEqual(wouldSend(shop), ['갈치 2'], show(shop));
});

test('겹쳐서 하나를 뺀 뒤 남은 하나도 취소로 빼면, 같은 문자를 다시 읽어도 주문이 되살아나지 않는다', async () => {
  for (const twice of [false, true]) {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('G1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
    dropRow(shop, 2); // 겹친 줄
    dropRow(shop, 1); // 손님이 취소
    rereadThread(shop, KEY, NOON);
    await readAll(shop, NOON, fakeAI({ [KEY]: twice ? [order(), order()] : [order()] }));
    assert.equal(live(shop).length, 0, show(shop));
  }
});

test('겹친 줄 하나를 뺐다 되살리면 두 줄이 다시 서로 막는다. 취소했다 되살린 줄을 다시 빼면 "뺀 주문과 비슷함"이 돌아온다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('G1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order()] }));
  dropRow(shop, 2);
  restoreRow(shop, 2, NOON);
  assert.ok(blocked(shop), '되살리면 두 줄이 다시 서로 막는다');
  // 취소했다 되살린 줄을 다시 빼면 그 주문을 다시 읽은 줄에 '뺀 주문과 비슷함'이 돌아온다
  const s2 = newShop({ strictMarks: true });
  receive(s2, sms('G1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(s2, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(s2, 1);
  receive(s2, sms('G2', '2026-12-14T10:00:00', '그냥 보내주세요'));
  await readAll(s2, NOON, fakeAI({ [KEY]: [order()] }));
  restoreRow(s2, 1, NOON);
  dropRow(s2, 1);
  assert.ok(s2.rows[1].marks.includes('maybe_dropped'), show(s2));
});

test('같은 주문이라 손 줄을 뺀 뒤 새 문자로 다시 읽혀도, 남겨 둔 AI 줄의 자리를 이은 줄에는 "뺀 주문과 비슷함"이 붙지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('J1', '2026-12-14T09:00:00', '대하 1키로 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: new Error('거절') }));
  const hand = addRow(shop, { threadKey: KEY, items: '새우 1', ...FULL, seen: 'J1', wasOpen: true }, NOON);
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }));
  const ai = shop.rows.find((r) => r.source === 'ai');
  assert.ok(ai.marks.includes('maybe_same'), show(shop));
  dropRow(shop, hand.id); // 같은 주문이니 손 줄을 뺐다
  receive(shop, sms('J2', '2026-12-14T10:00:00', '입금했어요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '대하 1kg' })] }));
  const now = live(shop);
  assert.equal(now.length, 1, show(shop));
  assert.ok(!now[0].marks.includes('maybe_dropped'), show(shop));
});

test('"새 주문이에요" 뒤에 그 줄이 내보내지면, 빼 둔 처음 줄을 되살렸을 때 "이미 내보낸 주문일 수 있음"으로 막는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1);
  receive(shop, sms('A2', '2026-12-14T10:00:00', '아까 취소한 거 그냥 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dismissMark(shop, 2, 'maybe_dropped');
  assert.ok(closeOut(shop, NOON).ok);
  // 빼 둔 줄에도 내보낸 줄과의 짝이 적혀 '이미 내보낸 주문일 수 있음'이 된다
  assert.ok(shop.rows[0].marks.includes('maybe_sent'), show(shop));
  restoreRow(shop, 1, NOON + 1000);
  assert.ok(blocked(shop, NOON + 1000), show(shop));
});

test('"새 주문이에요"는 화면이 보여 준 뺀 주문과의 짝만 바꾼다. 그사이 다른 뺀 주문과 짝이 생겼으면 표시가 남는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order(), order({ address: '부산시 마바구 사아로 3' })] }));
  dropRow(shop, 1);
  dropRow(shop, 2);
  receive(shop, sms('A2', '2026-12-14T10:00:00', '그냥 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: '서울시 가나구 다라로 12' })] }));
  const r = live(shop)[0];
  r.pairs.push([2, 'd']); // 화면을 연 뒤에 부산 줄과도 짝이 생겼다고 친다
  assert.equal(dismissMark(shop, r.id, 'maybe_dropped', [1]), true);
  assert.ok(r.marks.includes('maybe_dropped'), '보여 주지 않은 짝은 그대로다');
  assert.deepEqual(r.pairs, [[1, 's'], [2, 'd']]);
  assert.equal(dismissMark(shop, r.id, 'maybe_dropped', [1]), false, '보여 준 짝이 이미 바뀌었으면 아무것도 하지 않는다');
});

test('같은 읽기의 두 줄: 빈 주소를 지난번 주소로 채워도 다시 견준다', async () => {
  const SHOT = 'sverify5fill';
  const shop = newShop({ strictMarks: true });
  shop.book[KEY] = [{ name: '김영희', phone: '010-0000-0001', address: FULL.address, date: '2026-12-01' },
    { name: '김영희', phone: '010-0000-0001', address: '부산시 마바구 사아로 3', date: '2026-11-01' }];
  receive(shop, { id: 'shot-2', from: SHOT, to: '', type: 'shot', body: '', media: [{ url: '' }], at: at('2026-12-14T10:00:00') });
  await readAll(shop, NOON, fakeAI({ [SHOT]: [order({ recipient_phone: '010-0000-0001' }), order({ address: '', recipient_phone: '010-0000-0001' })] }));
  const second = shop.rows[1];
  second.custKey = KEY;
  assert.equal(fillFromBook(shop, second.id, FULL.address, NOON), true);
  assert.deepEqual(second.pairs, [[1, 's']], show(shop));
  assert.ok(second.marks.includes('maybe_same'), show(shop));
  // 다른 곳을 골랐으면 같은 주문으로 보지 않는다
  const s2 = newShop({ strictMarks: true });
  s2.book[KEY] = shop.book[KEY];
  receive(s2, { id: 'shot-2', from: SHOT, to: '', type: 'shot', body: '', media: [{ url: '' }], at: at('2026-12-14T10:00:00') });
  await readAll(s2, NOON, fakeAI({ [SHOT]: [order({ recipient_phone: '010-0000-0001' }), order({ address: '', recipient_phone: '010-0000-0001' })] }));
  s2.rows[1].custKey = KEY;
  fillFromBook(s2, 2, '부산시 마바구 사아로 3', NOON);
  assert.deepEqual(s2.rows[1].pairs, []);
});

test('같은 읽기의 두 줄: 고친 뒤에 다시 견줄 때 사람이 "다른 주문이에요"로 확인한 짝은 다시 묻지 않는다', async () => {
  const SHOT = 'sverify5edit';
  const shop = newShop({ strictMarks: true });
  receive(shop, { id: 'shot-3', from: SHOT, to: '', type: 'shot', body: '', media: [{ url: '' }], at: at('2026-12-14T10:00:00') });
  await readAll(shop, NOON, fakeAI({ [SHOT]: [order(), order()] }));
  assert.equal(dismissMark(shop, 2, 'maybe_same', [1]), true);
  editRow(shop, 2, { items: '갈치 3' }, NOON);
  assert.deepEqual(wouldSend(shop), ['갈치 2', '갈치 3'], show(shop));
});

test('뺀 줄에는 날짜를 준 보류도 하지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('E1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  dropRow(shop, 1);
  assert.equal(holdRow(shop, 1, '2026-12-16'), false);
  assert.equal(shop.rows[0].status, 'drop');
});

test('알림이 아주 많이 쌓이면 가장 오래된 알림부터 덜어 내고 맨 앞에 줄임표를 둔다. 가장 새 알림은 그대로다', async () => {
  const shop = newShop({ strictMarks: true });
  let now = NOON;
  for (let i = 0; i < 20; i++) {
    receive(shop, sms(`N${i}`, new Date(now - 2 * 3600000).toISOString().slice(0, 19).replace('Z', ''), '문의'));
    shop.messages[shop.messages.length - 1].at = now - 3600000;
    await readAll(shop, now, fakeAI({ [KEY]: { orders: [], attention: `알림${i}번 ${'나'.repeat(60)}` } }));
    assert.ok(closeOut(shop, now).ok);
    now += DAY;
  }
  receive(shop, sms('N99', '2026-12-14T10:00:00', '네'));
  shop.messages[shop.messages.length - 1].at = now - 3600000;
  await readAll(shop, now, fakeAI({ [KEY]: [] }));
  const notes = shop.reads[KEY].carry.split('\n');
  assert.equal(notes[0], '…');
  assert.ok(notes[notes.length - 1].startsWith('알림19번'), notes[notes.length - 1]);
  assert.ok(notes.slice(1).every((t) => /^알림\d+번/.test(t)), '남은 알림은 모두 첫머리가 있다');
  assert.ok(Array.from(shop.reads[KEY].carry).length <= 600);
});

test('같은 읽기의 두 줄: 도 이름을 줄여 쓴 것은 같은 곳이다. 다른 도는 다른 곳이다', async () => {
  const pairs = [['충청북도 가나군 다라로 12', '충북 가나군 다라로 12', true], ['전라북도 가나시 다라로 12', '전북특별자치도 가나시 다라로 12', true],
    ['전라남도 가나시 다라로 12', '전남 가나시 다라로 12', true], ['경상북도 가나시 다라로 12', '경북 가나시 다라로 12', true],
    ['충청남도 가나시 다라로 12', '충남 가나시 다라로 12', true], ['경상남도 가나시 다라로 12', '경상북도 가나시 다라로 12', false],
    ['강원특별자치도 가나시 다라로 12', '강원도 가나시 다라로 12', true]];
  for (const [a, b, same] of pairs) {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('P1', '2026-12-14T09:00:00', '갈치 2'));
    await readAll(shop, NOON, fakeAI({ [KEY]: [order({ address: a }), order({ address: b })] }));
    assert.equal(blocked(shop), same, `${a} / ${b}`);
  }
});

/* ---------- 고친 뒤 무작위 누르기에서 찾은 것 (12-14) ---------- */

test('같은 주문이 세 줄로 읽혀 둘을 빼고 하나를 남긴 뒤, 다시 읽을 때마다 AI가 뺀 줄의 글자로 읽어도 주문이 남는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('G1', '2026-12-14T09:00:00', '고등어 3손 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3손' }), order({ items: '고등어 3' }), order({ items: '고등어 3', address: '서울특별시 가나구 다라로 12 301호' })] }));
  assert.ok(blocked(shop), show(shop));
  dropRow(shop, 1); dropRow(shop, 2); // 겹친 세 줄 가운데 둘을 뺐다. 손대지 않은 #3이 남는다
  assert.deepEqual(wouldSend(shop), ['고등어 3']);
  // 다시 읽기: AI가 이번에는 뺀 #1과 같은 글자로 읽었다. 전에는 뺀 줄을 그대로 다시 읽은 것으로 보고 넣지 않았고, #3은 버려져 주문이 사라졌다
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3손' })] }));
  assert.deepEqual(wouldSend(shop), ['고등어 3손'], show(shop));
  // 한 번 더: 이번에는 뺀 #2와 같은 글자로 읽었다. 이어받은 줄이 뺀 줄들과의 짝을 이어받아야 또 이어받는다
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3' })] }));
  assert.deepEqual(wouldSend(shop), ['고등어 3'], show(shop));
  // 뺀 줄을 되살리면 남은 줄과 같은 주문일 수 있다는 표시가 돌아온다
  restoreRow(shop, 1, NOON);
  assert.ok(blocked(shop), show(shop));
});

test('부산 주문과 짝이던 서울 주문: 부산 주문을 전화로 취소해 뺀 뒤 다시 읽혀도, 취소한 부산 주문이 서울 주문의 자리로 들어가지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  const BUSAN = '부산시 마바구 사아로 7', SEOUL = '서울시 가나구 다라로 12 301호';
  receive(shop, sms('H1', '2026-12-14T09:00:00', '병어 2 부산으로'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN })] }));
  editRow(shop, 1, { name: '김영희님' }, NOON); // 사장이 손댄 줄
  receive(shop, sms('H2', '2026-12-14T09:30:00', '서울로도 병어 2'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2마리', address: BUSAN }), order({ items: '병어 2마리', address: SEOUL })] }));
  // 서울 줄은 부산 줄과 '같은 주문일 수 있음' 짝이 된다 (그 표시는 받는 곳을 보지 않는다)
  const seoul = shop.rows.find((r) => r.address === SEOUL);
  assert.ok((seoul.pairs || []).some((p) => p[0] === 1 && p[1] === 's'), show(shop));
  // 손님이 전화로 부산 주문을 취소했다. 부산 줄 둘을 뺀다. 서울 줄은 손대지 않은 채 남는다
  for (const r of shop.rows.filter((r) => r.address === BUSAN)) dropRow(shop, r.id);
  rereadThread(shop, KEY, NOON);
  // AI는 문자에 있는 그대로 부산 주문도 읽는다. 부산 줄이 먼저 나와도 서울 주문의 자리를 가져가면 안 된다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2마리', address: BUSAN }), order({ items: '병어 2마리', address: SEOUL })] }));
  const sends = live(shop).filter((r) => r.status === 'today');
  assert.deepEqual(sends.map((r) => r.address), [SEOUL], show(shop));
  assert.deepEqual(wouldSend(shop), ['병어 2마리'], show(shop));
});

/* ---------- 일부러 망가뜨려 봤을 때 못 잡은 자리 (12-14) ---------- */

test('줄 자리 잇기: 뺀 줄 사이를 건너갈 때 받는 곳이 다른 뺀 줄로는 건너가지 않는다 (취소한 부산 주문이 서울 주문의 자리를 가져가지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  const BUSAN = '부산시 마바구 사아로 7', SEOUL = '서울시 가나구 다라로 12 301호';
  receive(shop, sms('J1', '2026-12-14T09:00:00', '병어 2 부산으로'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '병어 2', address: BUSAN })] }));
  editRow(shop, 1, { name: '김영희님' }, NOON); // 사장이 손댄 부산 줄 (#1)
  receive(shop, sms('J2', '2026-12-14T09:30:00', '서울로도 병어 2'));
  // AI가 부산 줄 하나와 서울 줄 둘(같은 주문을 두 번)을 읽었다
  const again = [order({ items: '병어 2마리', address: BUSAN }), order({ items: '병어 2마리', address: SEOUL }), order({ items: '병어 2마리', address: SEOUL })];
  await readAll(shop, NOON, fakeAI({ [KEY]: again }));
  const [b2, s3, s4] = shop.rows.slice(1);
  assert.deepEqual([b2.address, s3.address, s4.address], [BUSAN, SEOUL, SEOUL], show(shop));
  // 서울 둘째 줄은 부산 손댄 줄과도 짝이다 (그 짝은 받는 곳을 보지 않는다). 사장은 겹친 서울 줄 하나를 빼고, 손님이 취소한 부산 줄 둘을 뺀다
  assert.ok((s4.pairs || []).some((p) => p[0] === 1) || (shop.rows[0].pairs || []).some((p) => p[0] === s4.id), show(shop));
  dropRow(shop, s4.id);
  dropRow(shop, 1);
  dropRow(shop, b2.id);
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: again }));
  // 부산 줄은 뺀 부산 줄로 돌아가고, 서울 주문 하나만 남는다
  assert.deepEqual(live(shop).map((r) => r.address), [SEOUL], show(shop));
  assert.deepEqual(wouldSend(shop), ['병어 2마리'], show(shop));
});

test('줄 자리 잇기: 뺀 줄의 글자와 남긴 줄의 글자가 둘 다 다시 읽히면, 남긴 줄의 글자가 자리를 잇고 뺀 줄의 글자는 넣지 않는다 (사장이 바란 주문 하나만 남는다)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('K1', '2026-12-14T09:00:00', '고등어 3손 보내주세요'));
  // 같은 주문이 두 줄로 읽혔다. 사장은 둘째 줄을 겹친 줄로 뺀다
  const first = [order({ items: '고등어 3' }), order({ items: '고등어 3손' })];
  await readAll(shop, NOON, fakeAI({ [KEY]: first }));
  assert.ok(shop.rows[1].marks.includes('maybe_same') || shop.rows[0].marks.includes('maybe_same'), show(shop));
  dropRow(shop, 2);
  rereadThread(shop, KEY, NOON);
  // 이번에는 뺀 줄의 글자가 먼저 나오고, 남긴 줄의 글자가 뒤에 나온다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3손' }), order({ items: '고등어 3' })] }));
  const fresh = live(shop);
  assert.equal(fresh.length, 1, show(shop));
  assert.deepEqual(wouldSend(shop), ['고등어 3'], show(shop));
  assert.ok(!blocked(shop), show(shop));
});

test('줄 자리 잇기: 뺀 줄 둘의 글자로만 다시 읽히면, 남긴 줄의 자리는 한 줄만 잇는다 (같은 주문이 세 줄로 읽혀 둘을 뺀 경우)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('K2', '2026-12-14T09:00:00', '고등어 3손 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3' }), order({ items: '고등어 3손' }), order({ items: '고등어 3 손' })] }));
  assert.ok(shop.rows[2].marks.includes('maybe_same'), show(shop));
  dropRow(shop, 2);
  dropRow(shop, 3);
  assert.deepEqual(wouldSend(shop), ['고등어 3'], show(shop));
  rereadThread(shop, KEY, NOON);
  // AI가 이번에는 뺀 두 줄의 글자로만 읽었다. 남긴 줄(고등어 3)의 자리는 하나라서 한 줄만 들어간다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '고등어 3손' }), order({ items: '고등어 3 손' })] }));
  assert.equal(live(shop).length, 1, show(shop));
  assert.ok(!blocked(shop), show(shop));
});

test('같은 읽기의 두 줄 다시 견주기: 이름만 고쳐도 다른 날 읽혀 맡아 둔 주문과는 새로 견주지 않는다 (처음 넣을 때 견준 결과를 바꾸지 않는다)', async () => {
  const shop = newShop({ strictMarks: true });
  const D1 = at('2026-12-13T12:00:00');
  receive(shop, sms('L1', '2026-12-13T09:00:00', '갈치 2 16일에 보내주세요'));
  await readAll(shop, D1, fakeAI({ [KEY]: [order({ ship_date: '2026-12-16' })] }));
  assert.equal(shop.rows[0].status, 'hold', show(shop));
  assert.equal(closeTwice(shop, D1).ok, true);
  // 다음 날 같은 손님이 오늘 보낼 같은 주문을 또 보냈다. 처음 넣을 때 맡아 둔 주문(출고일이 다르다)과는 같은 주문으로 보지 않는다
  receive(shop, sms('L2', '2026-12-14T09:00:00', '갈치 2 오늘 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] }));
  const today = shop.rows[1];
  assert.ok(!today.marks.includes('maybe_same'), show(shop));
  editRow(shop, today.id, { name: '김영희님' }, NOON);
  assert.ok(!today.marks.includes('maybe_same'), show(shop));
  // 맡아 둔 줄에는 새 문자 표시가 붙어 사장이 본다
  assert.ok(shop.rows[0].marks.includes('new_msg'), show(shop));
});

test('넣는 화면: 화면을 연 사이에 읽혀 빠진 AI 줄이라도, 그 뒤 마감으로 정리된 줄과는 짝짓지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('M1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  const readAt = shop.readNo; // 넣는 화면을 열었다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order()] })); // 그사이 AI가 읽었다
  dropRow(shop, 1); // 다른 기기에서 그 줄을 빼고
  assert.equal(closeTwice(shop, NOON).ok, true); // 파일을 만들었다 (보낼 줄 없음)
  assert.ok(shop.rows[0].closedOn, show(shop));
  const hand = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, readAt }, NOON);
  assert.ok(!(hand.pairs || []).some((p) => p[0] === 1), show(shop));
  assert.ok(!flagsOf(hand).includes('maybe_dropped'), show(shop));
});

test('되살린 손 줄과 짝이던 AI 줄이 새 문자로 다시 읽힌 뒤 손 줄을 취소로 빼면, 새로 읽힌 줄이 "뺀 주문과 비슷함"으로 막힌다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('N1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  const seen = sigOf(T(shop));
  const hand = addRow(shop, { threadKey: KEY, items: '갈치 2', ...FULL, seen, wasOpen: true }, NOON); // 사장이 문자를 보고 손으로 넣었다 (#1)
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '은갈치 2' })] })); // AI도 같은 문자를 읽었다 (#2, 손 줄과 짝)
  const ai = shop.rows.find((r) => r.source === 'ai');
  assert.ok((ai.pairs || []).some((p) => p[0] === hand.id), show(shop));
  dropRow(shop, hand.id); // 겹쳐서 뺐다가
  restoreRow(shop, hand.id, NOON); // 다시 되살렸다 (되살린 손 줄)
  // 손님이 새 문자를 보내 다시 읽혔다. AI 줄은 손대지 않아서 새 줄로 바뀐다 (자리를 잇는다)
  receive(shop, sms('N2', '2026-12-14T10:00:00', '빨리 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '은갈치 2' })] }));
  const fresh = live(shop).find((r) => r.source === 'ai');
  assert.ok(fresh && fresh.id !== ai.id, show(shop));
  // 손님이 전화로 취소해서 손 줄을 뺀다. 새로 읽힌 AI 줄은 그 주문을 다시 읽은 것일 수 있으니 표시 없이 나가지 않는다
  dropRow(shop, hand.id);
  assert.ok(flagsOf(fresh).includes('maybe_dropped'), show(shop));
  assert.ok(blocked(shop), show(shop));
});

// 아홉 번째 검증 뒤에 바뀌었다: 살아 있는 줄과의 짝도 이어받는다. 사장이 둘째 줄을 고쳤을 뿐 '다른 주문이에요'를 누르지 않았으면
// 두 줄은 다시 읽기 전에도 '같은 주문일 수 있음'으로 막혀 있었다. 다시 읽혀 첫 줄이 새 줄로 바뀐다고 그 막힘이 말없이 풀리면,
// 사장이 고친 줄이 같은 주문을 손님 문자대로 바로잡은 것일 때 같은 주문이 두 번 나갔다 (아홉 번째 검증 H1). 확인해 둔 짝은 이어받아 다시 묻지 않는다.
test('줄 자리 잇기: 살아 있는 줄과의 짝도 이어받는다. 사장이 고치기만 한 줄과는 막힌 채로, "다른 주문이에요"로 확인한 줄과는 다시 묻지 않는다', async () => {
  for (const sure of [false, true]) {
    const shop = newShop({ strictMarks: true });
    receive(shop, sms('P1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
    // 같은 읽기의 두 줄이 서로 같은 주문일 수 있다고 막혔다. 사장은 둘째 줄을 손님에게 물어 고등어 주문으로 고쳤다
    const two = [order(), order({ items: '갈치 2마리' })];
    await readAll(shop, NOON, fakeAI({ [KEY]: two }));
    editRow(shop, 2, { items: '고등어 1' }, NOON);
    assert.ok(flagsOf(shop.rows[1]).includes('maybe_same'), show(shop)); // 고치기만 해서는 짝이 풀리지 않는다
    if (sure) assert.ok(dismissMark(shop, 2, 'maybe_same'), show(shop)); // '다른 주문이에요'
    receive(shop, sms('P2', '2026-12-14T10:00:00', '빨리 보내주세요'));
    await readAll(shop, NOON, fakeAI({ [KEY]: two }));
    // 고친 줄은 남고(처음 값이 같은 새 줄을 가져간다), 손대지 않은 첫 줄은 새 줄로 바뀐다.
    const fresh = live(shop).find((r) => r.items === '갈치 2');
    assert.ok(fresh && fresh.id > 2, show(shop));
    assert.equal(flagsOf(fresh).includes('maybe_same'), !sure, `${sure ? '확인한' : '풀리지 않은'} 짝\n  ${show(shop)}`);
  }
});

test('같은 주문이 짝 없이 두 줄(칼치 2, 갈치 2)로 읽혀 하나를 뺀 뒤, 다시 읽기에서 AI가 뺀 줄의 글자로만 읽으면 주문이 말없이 사라지지 않는다 (무작위 누르기 씨앗 384)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('Q1', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '칼치 2' }), order({ items: '갈치 2' })] }));
  // 품목 글자가 달라서 프로그램은 같은 주문으로 묶지 못했다. 사장이 보고 둘째 줄을 겹친 줄로 뺀다
  assert.ok(!shop.rows.some((r) => r.marks.includes('maybe_same')), show(shop));
  dropRow(shop, 2);
  assert.deepEqual(wouldSend(shop), ['칼치 2'], show(shop));
  rereadThread(shop, KEY, NOON); // '다시 읽기'
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2' })] }));
  // 남겨 둔 줄은 손대지 않아서 바뀌고, AI는 뺀 줄의 글자로 읽었다. 그 줄을 뺀 줄이 말없이 가져가면 주문이 사라진다.
  // 프로그램은 뺀 줄이 겹쳐서 뺀 것인지 취소인지 모르니, 새 줄을 넣고 '뺀 주문과 비슷함'으로 막는다
  const left = live(shop);
  assert.equal(left.length, 1, show(shop));
  assert.ok(flagsOf(left[0]).includes('maybe_dropped'), show(shop));
  assert.ok(blocked(shop), show(shop));
});

test('줄 자리 잇기: 뺀 줄 사이를 건너가서 남긴 줄의 자리를 잇는다 (세 줄 가운데 셋째가 둘째와만 짝이고, AI가 셋째의 글자로만 다시 읽은 경우)', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('N1', '2026-12-14T09:00:00', '생물 은갈치 2 보내주세요'));
  // 생물갈치와 은갈치는 품목 글자가 비슷하지 않아 서로 짝이 아니다. 생물 은갈치가 둘 사이를 잇는다
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '생물갈치 2' }), order({ items: '생물 은갈치 2' }), order({ items: '은갈치 2' })] }));
  assert.deepEqual(shop.rows[2].pairs, [[2, 's']], show(shop));
  dropRow(shop, 2);
  dropRow(shop, 3);
  assert.deepEqual(wouldSend(shop), ['생물갈치 2'], show(shop));
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '은갈치 2' })] }));
  // 남긴 주문(생물갈치)의 자리를 이어서 한 줄만 나가고, 뺀 두 줄과는 견주지 않아 막히지 않는다
  assert.equal(live(shop).length, 1, show(shop));
  assert.ok(!blocked(shop), show(shop));
});

test('뺀 주문 목록(goneOf)에는 빠져 있거나 지워진 줄과의 짝만 든다. 되살린 줄과의 짝은 "뺀 주문 보기"와 "새 주문이에요"에 들지 않는다', () => {
  const rowById = new Map([[1, { id: 1, status: 'drop' }], [2, { id: 2, status: 'today' }], [4, { id: 4, status: 'drop' }]]);
  assert.deepEqual(goneOf(rowById, { pairs: [[1, 'd'], [2, 'd'], [3, 'd'], [4, 's']] }), [1, 3]);
});

test('같은 읽기의 두 줄 다시 견주기: 이미 짝인 줄은 다시 적지 않는다. 겹친 줄을 뺐다 되살린 뒤 남긴 줄을 고쳐도, 그 줄을 다시 빼면 남긴 줄에 "뺀 주문과 비슷함"이 붙지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('R1', '2026-12-14T09:00:00', '갈치 2 보내주세요'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2' }), order({ items: '갈치 2' })] }));
  assert.deepEqual(shop.rows[1].pairs, [[1, 's']], show(shop));
  // 첫 줄을 겹친 줄로 뺐다가 잘못 눌러 되살리고, 둘째 줄의 이름을 고친 뒤 첫 줄을 다시 뺀다
  dropRow(shop, 1);
  restoreRow(shop, 1, NOON);
  editRow(shop, 2, { name: '김영희님' }, NOON);
  dropRow(shop, 1);
  const kept = shop.rows.find((r) => r.id === 2);
  assert.ok(!flagsOf(kept).includes('maybe_dropped'), show(shop));
  assert.deepEqual(wouldSend(shop), ['갈치 2'], show(shop));
});

test('뺀 줄을 그대로 다시 읽었는데 남은 자리가 있어 넣은 줄은, 그 뺀 줄을 고쳤다가 뺐어도(지금 품목이 달라도) "뺀 주문과 비슷함"으로 막는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('Q2', '2026-12-14T09:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '칼치 2' }), order({ items: '갈치 2' })] }));
  // 사장이 둘째 줄을 다른 품목으로 고쳤다가 뺐다
  editRow(shop, 2, { items: '고등어 1' }, NOON);
  dropRow(shop, 2);
  rereadThread(shop, KEY, NOON);
  await readAll(shop, NOON, fakeAI({ [KEY]: [order({ items: '갈치 2' })] }));
  const left = live(shop);
  assert.equal(left.length, 1, show(shop));
  assert.ok(flagsOf(left[0]).includes('maybe_dropped'), show(shop));
  assert.ok(blocked(shop), show(shop));
});
