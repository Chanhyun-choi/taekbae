// 가게 흐름 규칙 가운데 서버에 올리며 더한 것들의 시험.
// 두 걸음 읽기(묻기와 반영하기), 되살리기, 빨간 표시가 남은 줄 막기, 칸 모양 확인, 사람이 고친 칸 세기, 문자 제목.
// 상황 파일(tests/cases)로 도는 흐름 시험과 달리, 여기서는 규칙 하나씩을 작게 본다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newShop, receive, askAll, applyAnswers, readAll, closeOut, editRow, holdRow, dropRow, restoreRow, dismissMark, addRow, statsOf, pendingThreads, pendingSplit, skipThread, rereadThread, seenThread, receivePaste, threadsOf, memoryOf, fillFromBook } from '../src/core/shop.js';
import { flagsOf } from '../src/core/rows.js';
import { threadToText, buildPayload } from '../src/core/read.js';

const at = (s) => Date.parse(`${s}+09:00`);
const NOON = at('2026-12-14T12:00:00');
const EVENING = at('2026-12-14T17:00:00');

// 가짜 AI: 손님 번호별로 정해 둔 주문을 답한다. 부른 횟수와 순서를 적어 둔다.
function fakeAI(answers) {
  const calls = [];
  const ai = async (payload, thread) => {
    calls.push(thread.key);
    const a = answers[thread.key];
    if (a instanceof Error) throw a;
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input: { orders: a || [], summary: '', attention: '' } }] };
  };
  return { ai, calls };
}
const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const sms = (id, from, time, body, extra = {}) => ({ id, from, to: '070-0000-0001', type: 'sms', body, media: [], at: at(time), ...extra });

test('묻는 동안에는 가게 자료를 건드리지 않고, 반영할 때 줄이 생긴다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  const before = JSON.stringify(shop);
  const { ai } = fakeAI({ '01000000001': [order()] });
  const asked = await askAll(shop, NOON, ai);
  assert.equal(JSON.stringify(shop), before, '묻기만 했는데 자료가 바뀌면 안 된다');
  assert.equal(asked.length, 1);
  const res = applyAnswers(shop, asked, NOON);
  assert.equal(res.read, 1);
  assert.equal(shop.rows.length, 1);
  assert.equal(pendingThreads(shop).length, 0);
});

test('묻는 사이에 그 손님의 새 문자가 오면 그 답은 버리고 다시 읽는다 (주문이 빠지지 않게)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  receive(shop, sms('B1', '010-0000-0002', '2026-12-14T10:01:00', '전복 1 박철수 부산시 마바구 사아로 7'));
  const first = fakeAI({ '01000000001': [order()], '01000000002': [order({ recipient_name: '박철수', recipient_phone: '', address: '부산시 마바구 사아로 7', items: '전복 1' })] });
  const asked = await askAll(shop, NOON, first.ai);
  // 답이 오기 전에 첫 손님이 "전복도 추가요"를 보냈다
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:00:05', '전복도 1박스 추가요'));
  const res = applyAnswers(shop, asked, NOON);
  assert.deepEqual([res.read, res.stale], [1, 1], '둘째 손님만 반영되고 첫 손님의 답은 버려진다');
  assert.deepEqual(shop.rows.map((r) => r.name), ['박철수']);
  // 첫 손님은 아직 읽어야 할 손님으로 남아 있고, 그대로는 마감이 막힌다
  assert.deepEqual(pendingThreads(shop).map((t) => t.key), ['01000000001']);
  assert.equal(closeOut(shop, EVENING).reason, 'unread');
  // 다시 읽으면 두 문자를 함께 읽은 답이 들어간다
  const second = fakeAI({ '01000000001': [order({ items: '갈치 2, 전복 1', flags: ['merged'] })] });
  await readAll(shop, EVENING, second.ai);
  assert.deepEqual(second.calls, ['01000000001']);
  const res2 = closeOut(shop, EVENING);
  assert.equal(res2.ok, true);
  assert.deepEqual(res2.lines.map((l) => l[0]).sort(), ['갈치 2, 전복 1', '전복 1']);
});

test('묻는 사이에 마감이 끝났으면 늦게 온 답으로 줄이 다시 생기지 않는다 (두 번 나가지 않게)', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  const { ai } = fakeAI({ '01000000001': [order()] });
  await readAll(shop, NOON, ai);
  // 같은 문자를 한 번 더 물어 둔 답이 있다고 하자 (다른 기기나 예약 실행이 동시에 읽은 경우)
  shop.reads['01000000001'].failed = '다시 읽기';
  const asked = await askAll(shop, NOON, ai);
  shop.reads['01000000001'].failed = '';
  assert.equal(closeOut(shop, EVENING).ok, true);
  const res = applyAnswers(shop, asked, EVENING);
  assert.equal(res.stale, 1);
  assert.equal(shop.rows.length, 1);
  assert.equal(shop.rows[0].exported, true);
});

test('한 손님의 읽기가 실패해도 나머지는 읽고, 실패한 손님이 남아 있으면 마감이 막힌다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('B1', '010-0000-0002', '2026-12-14T10:01:00', '전복 1'));
  const { ai } = fakeAI({ '01000000001': new Error('잠깐 밀림'), '01000000002': [order({ recipient_name: '박철수', address: '부산시 마바구 사아로 7' })] });
  const res = applyAnswers(shop, await askAll(shop, NOON, ai, { parallel: 2 }), NOON);
  assert.deepEqual([res.read, res.failed], [1, 1]);
  assert.equal(shop.reads['01000000001'].failed, '잠깐 밀림');
  assert.equal(closeOut(shop, EVENING).reason, 'failed');
});

test('한 번에 읽을 손님 수와 동시에 묻는 수를 지킨다', async () => {
  const shop = newShop();
  for (let i = 1; i <= 7; i++) receive(shop, sms(`M${i}`, `010-0000-000${i}`, `2026-12-14T10:0${i}:00`, '갈치 1'));
  let running = 0, peak = 0;
  const ai = async () => {
    running += 1; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running -= 1;
    return { content: [{ type: 'tool_use', input: { orders: [], summary: '', attention: '' } }] };
  };
  const asked = await askAll(shop, NOON, ai, { limit: 5, parallel: 3 });
  assert.equal(asked.length, 5);
  assert.equal(peak, 3);
  assert.deepEqual(asked.map((a) => a.key), ['01000000001', '01000000002', '01000000003', '01000000004', '01000000005'], '답은 물은 순서대로 돌아온다');
  applyAnswers(shop, asked, NOON);
  assert.equal(pendingThreads(shop).length, 2, '남은 손님은 다음에 읽는다');
});

test('되살리기: 잘못 뺀 줄과 보류한 줄을 다시 보낼 줄로 돌린다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ '01000000001': [order(), order({ address: '부산시 마바구 사아로 7', ship_date: '2026-12-16' })] }).ai);
  const [a, b] = shop.rows;
  assert.equal(restoreRow(shop, a.id, NOON), false, '오늘 보낼 줄은 되살릴 것이 없다');
  dropRow(shop, a.id);
  assert.equal(closeOut(shop, EVENING).lines.length, 0);
  assert.equal(restoreRow(shop, a.id, EVENING), true);
  assert.equal(a.status, 'today');
  // 출고일이 뒤인 줄을 뺐다가 되살리면 그날까지 맡아 둔다
  dropRow(shop, b.id);
  restoreRow(shop, b.id, EVENING);
  assert.equal(b.status, 'hold');
  // 날짜 없이 보류한 줄을 되살리면 오늘 보낼 줄이 된다
  holdRow(shop, a.id, '');
  restoreRow(shop, a.id, EVENING);
  assert.equal(a.status, 'today');
  assert.equal(closeOut(shop, EVENING + 60000).lines.length, 1);
});

test('빨간 표시 막기를 켜면, 확인 표시가 남은 줄은 고치거나 눌러서 확인해야 나간다', async () => {
  const run = async (strictMarks) => {
    const shop = newShop({ strictMarks });
    receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 두어 박스'));
    await readAll(shop, NOON, fakeAI({ '01000000001': [order({ flags: ['check_items'] })] }).ai);
    return shop;
  };
  // 끈 가게: 지금 판처럼 그대로 나간다
  assert.equal(closeOut(await run(false), EVENING).ok, true);
  // 켠 가게: 막히고, 표시를 눌러 확인하면 나간다
  const shop = await run(true);
  const blocked = closeOut(shop, EVENING);
  assert.deepEqual([blocked.ok, blocked.reason, blocked.rows.length], [false, 'red', 1]);
  assert.equal(shop.rows[0].exported, false);
  dismissMark(shop, shop.rows[0].id, 'check_items');
  assert.equal(closeOut(shop, EVENING).ok, true);
  // 켠 가게: 칸을 고쳐도 나간다
  const shop2 = await run(true);
  editRow(shop2, shop2.rows[0].id, { items: '갈치 2' }, EVENING);
  assert.deepEqual(closeOut(shop2, EVENING).lines.map((l) => l[0]), ['갈치 2']);
});

test('노란 표시와 알림 표시는 빨간 표시 막기를 켜도 막지 않는다', async () => {
  const shop = newShop({ strictMarks: true });
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  await readAll(shop, NOON, fakeAI({ '01000000001': [order({ recipient_phone: '', flags: ['merged'] })] }).ai);
  assert.deepEqual(flagsOf(shop.rows[0]).sort(), ['merged', 'phone_from_sender']);
  assert.equal(closeOut(shop, EVENING).ok, true);
});

test('칸 모양 확인: 주소가 짧아 보이거나 전화번호 모양이 달라도 사람이 맞다고 확인하면 넘어간다', async () => {
  const shop = newShop({ strictMarks: true });
  const row = addRow(shop, { items: '갈치 1', name: '김영희', phone: '123-4567', address: '하귀 바닷가집' }, NOON);
  assert.deepEqual(flagsOf(row).sort(), ['addr_short', 'phone_invalid']);
  assert.equal(closeOut(shop, EVENING).reason, 'red');
  assert.equal(dismissMark(shop, row.id, 'addr_short'), true);
  assert.equal(dismissMark(shop, row.id, 'phone_invalid'), true);
  assert.deepEqual(flagsOf(row), []);
  // 칸을 다시 고치면 처음부터 다시 본다
  editRow(shop, row.id, { address: '하귀 등대집' }, NOON);
  assert.deepEqual(flagsOf(row), ['addr_short']);
  dismissMark(shop, row.id, 'addr_short');
  assert.equal(closeOut(shop, EVENING).ok, true);
});

test('칸 모양 확인으로 빈칸을 넘어갈 수는 없다', () => {
  const shop = newShop({ strictMarks: true });
  const row = addRow(shop, { items: '갈치 1', name: '김영희', phone: '', address: '' }, NOON);
  assert.equal(dismissMark(shop, row.id, 'phone_invalid'), false);
  assert.equal(flagsOf(row).includes('phone_invalid'), true, '빈 전화번호의 표시는 남는다');
  assert.equal(dismissMark(shop, row.id, 'addr_missing'), false);
  assert.equal(closeOut(shop, EVENING).reason, 'blank');
});

test('사람이 고친 칸 세기: AI가 채운 칸 가운데 고친 칸, 비워 둔 칸을 채운 수, 손으로 넣은 줄', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  receive(shop, sms('B1', '010-0000-0002', '2026-12-14T10:01:00', '전복 1'));
  await readAll(shop, NOON, fakeAI({
    '01000000001': [order()],
    '01000000002': [order({ recipient_name: '', recipient_phone: '', address: '부산시 마바구 사아로 7', items: '전복 1' })],
  }).ai);
  const [a, b] = shop.rows;
  editRow(shop, a.id, { items: '갈치 3', phone: '01000000001' }, NOON); // 품목은 고쳤고, 전화번호는 줄표만 뺐다(고친 것이 아니다)
  editRow(shop, b.id, { name: '박철수' }, NOON);                        // 비어 있던 이름을 채웠다
  addRow(shop, { items: '문어 1', name: '최민수', phone: '010-0000-0003', address: '인천시 자차구 카타로 9' }, NOON);
  const res = closeOut(shop, EVENING);
  assert.equal(res.ok, true);
  // a: 품목, 이름, 전화, 주소 4칸(출고일은 비어 있었다) 가운데 1칸 고침. b: 품목, 전화(보낸 번호), 주소 3칸, 이름 1칸 채움.
  assert.deepEqual(res.stats, { aiRows: 2, manualRows: 1, fields: 7, changed: 1, filled: 1 });
  assert.deepEqual(statsOf([]), { aiRows: 0, manualRows: 0, fields: 0, changed: 0, filled: 0 });
});

test('문자 제목: 본문 첫머리를 그대로 딴 제목은 빼고, 다른 내용이면 AI에게 같이 보여 준다', () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2박스 보내주세요 주소는 지난번과 같아요', { type: 'lms', subject: '갈치 2박스 보내주세요' }));
  receive(shop, sms('B1', '010-0000-0002', '2026-12-14T10:01:00', '서울시 가나구 다라로 12 301호 김영희', { type: 'lms', subject: '전복 3키로 주문' }));
  const text = (key) => threadToText({ msgs: [{ ...shop.messages.find((m) => m.from === key), isNew: true, dir: 'in' }] }, NOON);
  assert.equal(text('01000000001').includes('제목:'), false);
  assert.match(text('01000000002'), /제목: 전복 3키로 주문\n서울시 가나구/);
});

/* ---------- 넘기기, 다시 읽기, 손으로 넣기, 실패 횟수 ---------- */

test('넘기기: 읽지 못한 손님을 사람이 직접 보고 넘기면 마감이 풀린다. 그 뒤에 온 새 문자는 다시 읽는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '저번이랑 같게 하나 더요'));
  const { ai } = fakeAI({ '01000000001': new Error('읽기 거절') });
  await readAll(shop, NOON, ai);
  assert.equal(closeOut(shop, EVENING).reason, 'failed');
  assert.equal(skipThread(shop, '01000000001', NOON), true);
  assert.equal(pendingThreads(shop).length, 0);
  assert.equal(skipThread(shop, '01000000001', NOON), false, '이미 넘긴 손님은 또 넘길 것이 없다');
  assert.equal(skipThread(shop, '01000009999', NOON), false, '없는 손님은 넘길 수 없다');
  // 넘긴 뒤에 그 손님이 새 문자를 보내면 다시 읽을 손님이 된다 (넘기기가 뒤에 올 주문까지 덮지 않는다)
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  assert.deepEqual(pendingSplit(shop).unread.map((t) => t.key), ['01000000001']);
  assert.equal(closeOut(shop, EVENING).reason, 'unread');
});

test('넘기기: 아직 읽지 않은 손님도 넘길 수 있다 (AI가 멈춘 날에도 마감할 수 있게)', () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '입금했어요'));
  assert.equal(closeOut(shop, EVENING).reason, 'unread');
  assert.equal(skipThread(shop, '01000000001', NOON), true);
  assert.equal(closeOut(shop, EVENING).ok, true);
});

test('다시 읽기: 이미 읽은 손님을 다시 읽게 하면, 사람이 손대지 않은 줄만 새로 읽은 줄로 바뀐다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호, 전복 1 박철수 부산시 마바구 사아로 7'));
  const first = fakeAI({ '01000000001': [order()] }); // 처음에는 주문 하나를 놓쳤다
  await readAll(shop, NOON, first.ai);
  assert.equal(shop.rows.length, 1);
  assert.equal(rereadThread(shop, '01000000001', NOON), true);
  assert.equal(closeOut(shop, EVENING).reason, 'failed', '다시 읽기를 눌러 놓고 안 읽었으면 마감이 막힌다');
  const second = fakeAI({ '01000000001': [order(), order({ recipient_name: '박철수', address: '부산시 마바구 사아로 7', items: '전복 1' })] });
  await readAll(shop, NOON, second.ai);
  assert.deepEqual(second.calls, ['01000000001']);
  assert.deepEqual(shop.rows.filter((r) => r.status !== 'drop').map((r) => r.name).sort(), ['김영희', '박철수']);
  assert.equal(rereadThread(shop, '01000009999', NOON), false);
});

test('손으로 넣은 줄을 손님 문자에 이어 두면, 그 손님의 새 문자가 왔을 때 알려 준다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '저번이랑 같게 하나 더요'));
  skipThread(shop, '01000000001', NOON);
  const row = addRow(shop, { threadKey: '01000000001', items: '갈치 1', name: '김영희', phone: '01000000001', address: '서울시 가나구 다라로 12 301호', boxes: '1' }, NOON);
  assert.equal(row.threadKey, '01000000001');
  assert.equal(row.custKey, '01000000001');
  assert.equal(row.source, 'manual');
  assert.deepEqual(row.marks, []);
  // 그 손님이 "취소할게요"를 보냈다. AI가 주문 없음으로 읽어도 손으로 넣은 줄은 남고 표시가 붙는다.
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '죄송해요 취소할게요'));
  const { ai } = fakeAI({ '01000000001': [] });
  await readAll(shop, EVENING, ai);
  const kept = shop.rows.find((r) => r.id === row.id);
  assert.equal(kept.status, 'today');
  assert.ok(kept.marks.includes('new_msg'), '손으로 넣은 줄에 새 문자 표시가 붙어야 한다');
  // 아직 AI가 읽지 않은 문자를 보고 손으로 넣었으면, 뒤에 AI가 같은 문자를 읽어도 '새 문자 있음'이 붙지 않는다 (새 문자가 아니다)
  receive(shop, sms('C1', '010-0000-0003', '2026-12-14T13:00:00', '전복 2 이순자 대전시 가나구 다라로 9'));
  const early = addRow(shop, { threadKey: '01000000003', items: '전복 2', name: '이순자', phone: '01000000003', address: '대전시 가나구 다라로 9' }, EVENING);
  await readAll(shop, EVENING, ai);
  assert.equal(shop.rows.find((r) => r.id === early.id).marks.includes('new_msg'), false);
  // 없는 손님 번호를 주면 이어 두지 않고 줄만 넣는다
  const loose = addRow(shop, { threadKey: '01000009999', items: '전복 1', name: '박철수', phone: '01000000002', address: '부산시 마바구 사아로 7' }, NOON);
  assert.equal(loose.threadKey, '');
});

test('같은 문자를 읽다 실패한 횟수를 센다. 새 문자가 오면 다시 1부터 센다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2'));
  const { ai } = fakeAI({ '01000000001': new Error('잠깐 밀림') });
  await readAll(shop, NOON, ai);
  await readAll(shop, NOON, ai);
  assert.equal(shop.reads['01000000001'].tries, 2);
  receive(shop, sms('A2', '010-0000-0001', '2026-12-14T12:30:00', '전복도요'));
  await readAll(shop, EVENING, ai);
  assert.equal(shop.reads['01000000001'].tries, 1);
  // 예약 실행의 only: 실패가 쌓인 손님은 건너뛰게 할 수 있다
  const asked = await askAll(shop, EVENING, ai, { only: (t, last) => !(last && last.failed && last.tries >= 1) });
  assert.equal(asked.length, 0);
});

/* ---------- 붙여 넣은 글 ---------- */

test('붙여 넣은 글은 글 하나가 손님 묶음 하나다. 보낸 번호가 없어서 번호를 채우지 않는다', async () => {
  const shop = newShop();
  receive(shop, sms('A1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 김영희 서울시 가나구 다라로 12 301호'));
  const talk = '이순자 오후 2:31\n전복 1키로 보내주세요\n대전시 가나구 다라로 9';
  const got = receivePaste(shop, talk, NOON);
  assert.match(got.key, /^p[a-z0-9]+$/);
  const thread = threadsOf(shop).find((t) => t.key === got.key);
  assert.deepEqual([thread.pasted, thread.phone, thread.msgs.length, thread.msgs[0].body], [true, '', 1, talk]);
  // AI에게는 붙여 넣은 글이라고 알리고, 그 글만 보낸다
  const payload = JSON.stringify(buildPayload(thread, { now: NOON }));
  assert.ok(payload.includes('복사해 붙여 넣은 글') && payload.includes('손님 번호: 알 수 없음') && payload.includes('붙여 넣은 글:'));
  assert.equal(payload.includes('김영희'), false);
  // 손님 문자를 읽힐 때는 그 안내가 붙지 않는다
  const smsThread = threadsOf(shop).find((t) => t.key === '01000000001');
  assert.equal(JSON.stringify(buildPayload(smsThread, { now: NOON })).includes('복사해 붙여 넣은 글'), false);
  // 읽으면 줄이 생긴다. 번호는 글에 없으면 빈칸이다 (지어내지 않는다)
  const { ai } = fakeAI({ '01000000001': [order()], [got.key]: [order({ recipient_name: '이순자', recipient_phone: '', address: '대전시 가나구 다라로 9', items: '전복 1' })] });
  await readAll(shop, NOON, ai);
  const row = shop.rows.find((r) => r.name === '이순자');
  assert.deepEqual([row.phone, row.custKey, row.threadKey, row.marks.includes('phone_from_sender')], ['', '', got.key, false]);
  assert.equal(closeOut(shop, EVENING).reason, 'blank', '번호가 빈 줄은 나가지 않는다');
  editRow(shop, row.id, { phone: '010-0000-0302' }, EVENING);
  const res = closeOut(shop, EVENING);
  assert.equal(res.ok, true);
  assert.equal(res.lines.length, 2);
  assert.ok(shop.messages.every((m) => m.settled === 1), '붙여 넣은 글도 마감하면 끝난 글이 된다');
});

test('같은 날 같은 글을 또 붙여 넣으면 받지 않는다. 다른 날이나 다른 글은 받는다', () => {
  const shop = newShop();
  const talk = '갈치 2박스 대전시 가나구 다라로 9 이순자';
  assert.ok(receivePaste(shop, talk, NOON));
  assert.equal(receivePaste(shop, talk, EVENING), null);
  assert.equal(receivePaste(shop, `  ${talk.replace(/ /g, '  ')}\n`, EVENING), null, '빈칸 모양만 다른 글은 같은 글이다');
  assert.ok(receivePaste(shop, `${talk} 한 박스 더`, EVENING));
  assert.ok(receivePaste(shop, talk, at('2026-12-15T09:00:00')), '다음 날 같은 주문은 새 글이다');
  assert.equal(shop.messages.length, 3);
  // 글마다 묶음이 따로다 (서로 이어 붙이지 않는다)
  assert.equal(threadsOf(shop).filter((t) => t.pasted).length, 3);
});

test('기억한 주소가 여럿이면 저절로 채우지 않고, 사람이 고른 주소를 채운다', async () => {
  const shop = newShop();
  shop.book['01000000001'] = [
    { name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', date: '2026-12-10' },
    { name: '김영희 어머니', phone: '010-0000-0009', address: '부산시 마바구 사아로 7', date: '2026-12-01' },
  ];
  receive(shop, sms('F1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 보내주세요'));
  const blank = order({ recipient_name: '', recipient_phone: '', address: '' });
  await readAll(shop, NOON, fakeAI({ '01000000001': [blank] }).ai);
  const row = shop.rows[0];
  assert.equal(row.address, '', '여럿 가운데 하나를 프로그램이 고르지 않는다');
  assert.ok(row.marks.includes('phone_from_sender'));
  // 고를 수 있는 주소들 (최근 것부터)
  assert.deepEqual(memoryOf(shop, row).map((e) => e.address), ['서울시 가나구 다라로 12 301호', '부산시 마바구 사아로 7']);
  // 주소록에 없는 주소로는 채우지 않는다
  assert.equal(fillFromBook(shop, row.id, '어디에도 없는 주소 1번지'), false);
  assert.equal(fillFromBook(shop, row.id, ''), false);
  assert.equal(fillFromBook(shop, 999, '부산시 마바구 사아로 7'), false);
  assert.equal(row.address, '');
  assert.equal(row.touched, false);
  // 고른 주소를 채운다 (빈칸만 다른 것은 같은 주소다). 그 주소로 지난번에 같이 나간 이름과 번호도 채운다.
  assert.equal(fillFromBook(shop, row.id, '부산시 마바구  사아로 7'), true);
  assert.deepEqual([row.address, row.name, row.phone], ['부산시 마바구 사아로 7', '김영희 어머니', '010-0000-0009']);
  assert.ok(row.marks.includes('addr_from_memory') && !row.marks.includes('phone_from_sender'));
  assert.equal(row.touched, true, '사람이 고른 줄이다');
  // 주소가 채워진 줄에는 더 고를 것이 없고, 다른 주소로 바꿔 채워지지도 않는다
  assert.deepEqual(memoryOf(shop, row), []);
  assert.equal(fillFromBook(shop, row.id, '서울시 가나구 다라로 12 301호'), false);
  assert.equal(row.address, '부산시 마바구 사아로 7');
  // 그 손님의 새 문자로 다시 읽혀도 사람이 고른 줄은 그대로 남는다
  receive(shop, sms('F2', '010-0000-0001', '2026-12-14T13:00:00', '입금했어요'));
  await readAll(shop, EVENING, fakeAI({ '01000000001': [blank] }).ai);
  assert.equal(shop.rows.filter((r) => r.address === '부산시 마바구 사아로 7').length, 1);
});

test('사람이 적어 둔 이름과 번호는 기억한 주소를 골라도 바뀌지 않는다', async () => {
  const shop = newShop();
  shop.book['01000000001'] = [
    { name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', date: '2026-12-10' },
    { name: '김영희 어머니', phone: '010-0000-0009', address: '부산시 마바구 사아로 7', date: '2026-12-01' },
  ];
  receive(shop, sms('G1', '010-0000-0001', '2026-12-14T10:00:00', '갈치 2 이모댁으로 보내주세요 010-0000-0005'));
  await readAll(shop, NOON, fakeAI({ '01000000001': [order({ recipient_name: '이모', recipient_phone: '010-0000-0005', address: '' })] }).ai);
  const row = shop.rows[0];
  assert.equal(fillFromBook(shop, row.id, '부산시 마바구 사아로 7'), true);
  assert.deepEqual([row.address, row.name, row.phone], ['부산시 마바구 사아로 7', '이모', '010-0000-0005']);
  // 내보냈거나 뺀 줄에는 고를 것을 보여 주지 않는다
  const dropped = Object.assign({}, row, { address: '', status: 'drop' });
  assert.deepEqual(memoryOf(shop, dropped), []);
});

/* ---------- 꼭 봐야 할 문자를 봤다고 적기 ---------- */

test('봤어요: 꼭 봐야 할 내용을 사람이 봤다고 누르면 알림만 거둔다. 읽은 기록과 문자는 그대로다', async () => {
  const shop = newShop();
  receive(shop, sms('m1', '010-0000-0001', '2026-12-14T09:00:00', '어제 받은 꽃게가 녹아서 왔어요'));
  const ai = async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input: { orders: [], summary: '항의', attention: '꽃게가 녹았다고 해요' } }] });
  await readAll(shop, NOON, ai);
  assert.equal(shop.reads['01000000001'].attention, '꽃게가 녹았다고 해요');
  // 알림이 없는 손님, 없는 손님에게는 아무 일도 없다
  assert.equal(seenThread(shop, '01000000009'), false);
  assert.equal(seenThread(shop, '01000000001'), true);
  assert.equal(shop.reads['01000000001'].attention, '');
  assert.equal(shop.reads['01000000001'].summary, '항의');
  assert.equal(seenThread(shop, '01000000001'), false, '이미 본 것을 또 누르면 바뀌는 것이 없다');
  // 다시 읽을 손님이 되지 않는다 (알림을 거뒀다고 AI에게 또 묻지 않는다)
  assert.equal(pendingThreads(shop).length, 0);
  assert.equal(shop.messages.length, 1);
});

test('봤어요: 읽지 못한 손님에게는 누를 것이 없다', async () => {
  const shop = newShop();
  receive(shop, sms('m1', '010-0000-0001', '2026-12-14T09:00:00', '갈치 2'));
  await readAll(shop, NOON, async () => { throw new Error('거절'); });
  assert.equal(seenThread(shop, '01000000001'), false);
  assert.equal(pendingSplit(shop).failed.length, 1);
});
