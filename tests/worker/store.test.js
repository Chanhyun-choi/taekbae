// 주문 자료를 DB에 싣고 꺼내는 부분의 시험.
// 지킬 것: 꺼냈다 실어도 값이 그대로다, 두 곳에서 동시에 바꾸면 늦은 쪽은 통째로 없던 일이 된다(반쪽만 들어가지 않는다),
// 마감하는 순간에 도착한 문자는 '끝난 문자'로 넘어가지 않는다(주문 누락 0), 다른 가게의 자료가 섞이지 않는다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { loadShop, saveShop, mutate } from '../../src/worker/store.js';
import { readAll, closeOut, editRow, addRow, pendingThreads } from '../../src/core/shop.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const NOW = Date.now();
// 가짜 AI: 손님 번호별로 정해 둔 주문을 답한다
const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const fakeAI = (answers) => async (payload, thread) => ({ content: [{ type: 'tool_use', input: { orders: answers[thread.key] || [], summary: '요약', attention: '' } }] });
const stamp = (minsAgo) => new Date(NOW - minsAgo * 60000).toISOString();
const table = async (name, shop) => (await server.rawDb.prepare(`SELECT * FROM ${name} WHERE shop_id = ?`).bind(shop.id).all()).results;

test('문자를 받은 가게를 꺼내면 규칙이 쓰는 모양이 된다. 질의는 한 번으로 센다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'a1', From: '+821000000001', Body: '갈치 2박스 김영희', Timestamp: stamp(30) });
  await shop.hook({ MessageId: 'a2', From: '+821000000002', Body: '전복 1', Timestamp: stamp(20), Type: 'lms', Subject: '주문' });
  server.counter.db = 0;
  const { state, snap, shop: row } = await loadShop(server.env, shop.id, NOW);
  assert.equal(server.counter.db, 1);
  assert.equal(row.id, shop.id);
  assert.deepEqual(state.messages.map((m) => [m.id, m.from, m.type, m.subject, m.settled]), [['a1', '01000000001', 'sms', '', 0], ['a2', '01000000002', 'lms', '주문', 0]]);
  assert.equal(state.rows.length, 0);
  assert.equal(pendingThreads(state).length, 2);
  assert.deepEqual([...snap.unsettled].sort(), ['a1', 'a2']);
  assert.equal(state.cfg.strictMarks, true, '서버의 기본은 빨간 표시가 남으면 마감을 막는 쪽이다');
  assert.equal(await loadShop(server.env, 'no-such-shop', NOW), null);
});

test('읽고 고친 것을 싣고 다시 꺼내면 값이 그대로다. 바뀐 것이 없으면 싣지 않는다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'a1', From: '+821000000001', Body: '갈치 2박스 김영희 서울시 가나구 다라로 12 301호', Timestamp: stamp(30) });
  const first = await mutate(server.env, shop.id, NOW, async (state) => {
    await readAll(state, NOW, fakeAI({ '01000000001': [order(), order({ address: '부산시 마바구 사아로 7', items: '전복 1', ship_date: '2099-01-05' })] }));
    editRow(state, state.rows[0].id, { items: '갈치 3' }, NOW);
  });
  const again = await loadShop(server.env, shop.id, NOW);
  assert.deepEqual(again.state.rows, first.state.rows);
  assert.deepEqual(again.state.reads, first.state.reads);
  assert.deepEqual([again.state.nextRowId, again.state.readNo, again.state.closeNo], [3, 1, 0]);
  assert.notEqual(again.shop.rev, 0, '실으면 판 번호가 바뀐다');
  // DB의 따로 뺀 칸도 줄의 값과 같다
  assert.deepEqual((await table('orders', shop)).map((r) => [r.id, r.status, r.exported]), [[1, 'today', 0], [2, 'hold', 0]]);
  // 아무것도 안 바꾸고 실으면 DB에 쓰지 않는다 (판 번호가 그대로다)
  server.counter.db = 0;
  await mutate(server.env, shop.id, NOW, () => {});
  assert.equal(server.counter.db, 1, '꺼내는 질의 한 번뿐');
  assert.equal((await loadShop(server.env, shop.id, NOW)).shop.rev, again.shop.rev);
});

test('두 곳에서 동시에 바꾸면 늦은 쪽은 통째로 없던 일이 된다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'a1', From: '+821000000001', Body: '갈치 2', Timestamp: stamp(30) });
  await mutate(server.env, shop.id, NOW, (state) => readAll(state, NOW, fakeAI({ '01000000001': [order()] })));
  // 폰과 PC가 같은 순간의 자료를 꺼냈다
  const phone = await loadShop(server.env, shop.id, NOW);
  const pc = await loadShop(server.env, shop.id, NOW);
  editRow(phone.state, 1, { name: '폰에서 고침' }, NOW);
  assert.equal(await saveShop(server.env, shop.id, phone.state, phone.snap), true);
  // PC는 옛 자료를 보고 마감까지 했다. 줄 고치기, 새 줄, 문자 넘기기, 주소록이 한 묶음에 들어 있다.
  editRow(pc.state, 1, { name: 'PC에서 고침' }, NOW);
  addRow(pc.state, { items: '문어 1', name: '최민수', phone: '010-0000-0003', address: '인천시 자차구 카타로 9' }, NOW);
  assert.equal(closeOut(pc.state, NOW).ok, true);
  assert.equal(await saveShop(server.env, shop.id, pc.state, pc.snap), false);
  // PC의 것은 하나도 들어가지 않았다
  const after = await loadShop(server.env, shop.id, NOW);
  assert.deepEqual(after.state.rows.map((r) => [r.name, r.exported]), [['폰에서 고침', false]]);
  assert.equal(after.state.messages[0].settled, 0);
  assert.equal(after.state.closeNo, 0);
  assert.equal((await table('book', shop)).length, 0);
  // 늦은 쪽이 다시 꺼내서 하면 그때는 들어간다
  const retry = await loadShop(server.env, shop.id, NOW);
  editRow(retry.state, 1, { name: 'PC에서 다시 고침' }, NOW);
  assert.equal(await saveShop(server.env, shop.id, retry.state, retry.snap), true);
  assert.equal((await loadShop(server.env, shop.id, NOW)).state.rows[0].name, 'PC에서 다시 고침');
});

test('겹쳤으면 다시 꺼내서 다시 한다', opts, async () => {
  const shop = await server.makeShop();
  let tries = 0;
  const res = await mutate(server.env, shop.id, NOW, async (state) => {
    tries += 1;
    // 첫 번째로 규칙을 돌리는 사이에 다른 요청이 끼어들어 줄을 하나 넣는다
    if (tries === 1) await mutate(server.env, shop.id, NOW, (s) => { addRow(s, { items: '끼어든 줄', name: '가', phone: '010-0000-0001', address: '서울시 가나구 다라로 1' }, NOW); });
    addRow(state, { items: '내 줄', name: '나', phone: '010-0000-0002', address: '서울시 가나구 다라로 2' }, NOW);
  });
  assert.equal(tries, 2);
  // 두 줄이 다 있고 번호가 겹치지 않는다
  assert.deepEqual(res.state.rows.map((r) => [r.id, r.items]), [[1, '끼어든 줄'], [2, '내 줄']]);
  assert.deepEqual((await table('orders', shop)).map((r) => r.id), [1, 2]);
});

test('마감하는 순간에 도착한 문자는 끝난 문자로 넘어가지 않는다 (다음에 읽힌다)', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'a1', From: '+821000000001', Body: '갈치 2', Timestamp: stamp(30) });
  await mutate(server.env, shop.id, NOW, (state) => readAll(state, NOW, fakeAI({ '01000000001': [order()] })));
  let lines = null;
  await mutate(server.env, shop.id, NOW, async (state) => {
    // 자료를 꺼낸 뒤, 싣기 전에 다른 손님의 문자가 도착했다
    if (!lines) await shop.hook({ MessageId: 'b1', From: '+821000000002', Body: '전복 1', Timestamp: stamp(0) });
    const res = closeOut(state, NOW);
    assert.equal(res.ok, true);
    lines = res.lines;
  });
  assert.equal(lines.length, 1);
  const stored = await shop.stored();
  assert.deepEqual(stored.map((m) => [m.id, m.settled]), [['a1', 1], ['b1', 0]]);
  // 늦게 온 문자는 읽어야 할 문자로 남아 있다
  const { state } = await loadShop(server.env, shop.id, NOW);
  assert.deepEqual(pendingThreads(state).map((t) => t.key), ['01000000002']);
  assert.equal(state.rows[0].exported, true);
});

test('주소록: 내보내면 기억하고, 그 손님의 문자가 다시 오면 꺼내 쓴다. 필요 없는 손님 것은 꺼내지 않아도 지워지지 않는다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'a1', From: '+821000000001', Body: '갈치 2', Timestamp: stamp(30) });
  await shop.hook({ MessageId: 'b1', From: '+821000000002', Body: '전복 1', Timestamp: stamp(29) });
  await mutate(server.env, shop.id, NOW, async (state) => {
    await readAll(state, NOW, fakeAI({ '01000000001': [order()], '01000000002': [order({ recipient_name: '박철수', address: '부산시 마바구 사아로 7' })] }));
    assert.equal(closeOut(state, NOW).ok, true);
  });
  assert.deepEqual((await table('book', shop)).map((b) => b.cust_key).sort(), ['01000000001', '01000000002']);
  // 둘 다 마감이 끝났으니 지금은 주소록을 꺼낼 일이 없다
  assert.deepEqual(Object.keys((await loadShop(server.env, shop.id, NOW)).state.book), []);
  // 첫 손님이 품목만 보내면 그 손님의 주소만 꺼내 채운다
  await shop.hook({ MessageId: 'a2', From: '+821000000001', Body: '갈치 1 더요', Timestamp: stamp(0) });
  const res = await mutate(server.env, shop.id, NOW, async (state) => {
    assert.deepEqual(Object.keys(state.book), ['01000000001']);
    await readAll(state, NOW, fakeAI({ '01000000001': [order({ recipient_name: '', address: '', items: '문어 1' })] }));
  });
  const row = res.state.rows.find((r) => !r.exported);
  assert.deepEqual([row.name, row.address, row.marks.includes('addr_from_memory')], ['김영희', '서울시 가나구 다라로 12 301호', true]);
  // 꺼내지 않은 둘째 손님의 주소록은 그대로 남아 있다
  assert.equal((await table('book', shop)).length, 2);
  assert.equal((await table('book', shop)).find((b) => b.cust_key === '01000000001').last_date.length, 10);
});

test('가게끼리 섞이지 않는다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  await a.hook({ MessageId: 'same-id', From: '+821000000001', Body: '가게 A의 문자', Timestamp: stamp(10) });
  await b.hook({ MessageId: 'same-id', From: '+821000000001', Body: '가게 B의 문자', Timestamp: stamp(10) });
  await mutate(server.env, a.id, NOW, async (state) => {
    await readAll(state, NOW, fakeAI({ '01000000001': [order({ items: 'A의 주문' })] }));
    assert.equal(closeOut(state, NOW).ok, true);
  });
  const sb = await loadShop(server.env, b.id, NOW);
  assert.deepEqual(sb.state.messages.map((m) => [m.body, m.settled]), [['가게 B의 문자', 0]]);
  assert.equal(sb.state.rows.length, 0);
  assert.deepEqual(Object.keys(sb.state.book), [], 'A의 단골 주소가 B에게 보이면 안 된다');
  assert.equal(sb.shop.rev, 0);
  assert.equal((await table('orders', b)).length, 0);
});

test('주문이 많아도 한 번에 실린다 (120줄 마감, 질의 두 번)', opts, async () => {
  const shop = await server.makeShop();
  await mutate(server.env, shop.id, NOW, (state) => {
    for (let i = 0; i < 120; i++) addRow(state, { items: `갈치 ${i + 1}`, name: `손님${i}`, phone: `010-0000-${String(1000 + i)}`, address: `서울시 가나구 다라로 ${i + 1}` }, NOW);
  });
  server.counter.db = 0;
  const res = await mutate(server.env, shop.id, NOW, (state) => closeOut(state, NOW));
  assert.equal(server.counter.db, 2, '꺼내기 한 번, 싣기 한 번');
  assert.equal(res.out.lines.length, 120);
  const rows = await table('orders', shop);
  assert.equal(rows.length, 120);
  assert.equal(rows.every((r) => r.exported === 1 && r.exported_on.length === 10), true);
});
