// 다른 에이전트의 검증(12-14)에서 나온 지적 가운데 서버(화면과 요청) 쪽의 시험.
// 지킬 것: 화면을 연 뒤에 온 문자가 사람 눈을 거치지 않고 '정리 끝'이 되지 않는다, 화면에 없던 문자를 넘기지 않는다,
// 뺐다가 되살린 줄과 뺀 주문이 표시 없이 나가지 않는다, 손대지 않은 칸의 표시가 사라지지 않는다,
// 붙여 넣은 글에 든 지난 주문이 표시 없이 또 들어오지 않는다, AI가 멈췄다 돌아오면 알아서 다시 읽는다.
// AI는 가짜가 답한다. 진짜 AI에는 닿지 않는다. 규칙 쪽 시험은 tests/verify.test.js에 있다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { tick } from '../../src/worker/jobs.js';
import { readPending, shopsToRead } from '../../src/worker/reader.js';
import { dayOf } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

/* ---------- 시험 도구 ---------- */

const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
// 손님 이름표별로 답을 정해 둔다. 값이 Error면 그 손님의 읽기는 실패한다. 함수를 주면 모든 손님에게 그 함수가 답한다.
function aiBy(map) {
  server.aiCalls.length = 0;
  server.ai = async (payload, thread) => {
    const a = typeof map === 'function' ? map(thread) : map[thread.key];
    if (a instanceof Error) throw a;
    return a || answer([]);
  };
}
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const cardOf = (page, text) => cards(page).find((c) => c.includes(text)) || '';
const section = (page, id) => (page.split(`id="${id}"`)[1] || '').split(/<section|<details class="fold"/)[0];
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
// 화면에 있는 손님 문자 단추(넘기기, 봤어요)에 실린 값
const threadFields = (page, act, key) => {
  const form = page.split('<form ').find((f) => f.startsWith(`method="post" action="/orders/thread/${act}"`) && f.includes(`name="key" value="${key}"`));
  return form ? Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]])) : null;
};
const text = async (res) => res.text();
const loc = (res) => res.headers.get('Location');
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ ...r, data: JSON.parse(r.data) }));
const exportsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM exports WHERE shop_id = ? ORDER BY close_no').bind(shop.id).all()).results;
const readsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM reads WHERE shop_id = ? ORDER BY thread_key').bind(shop.id).all()).results;
// 예약 실행이 미리 읽는 것을 흉내 낸다 (사장이 누르지 않았는데 서버가 읽은 경우)
const autoRead = (shop) => readPending(server.env, shop.id, Date.now(), {});
// 시험이 끝나면 시계를 되돌린다
async function withClock(fn) {
  const real = Date.now;
  try { await fn((ms) => { const was = Date.now; Date.now = () => was() + ms; }); } finally { Date.now = real; }
}
const DAY = 86400000;

async function shopWith(messages, answers) {
  const shop = await server.makeShop();
  for (const m of messages) await shop.hook(m);
  aiBy(answers);
  assert.equal((await shop.browser.post('/orders/read')).status, 303);
  shop.page = async () => text(await shop.browser.get('/orders'));
  shop.close = async () => shop.browser.post('/orders/close', closeForm(await shop.page()));
  return shop;
}
const A = { MessageId: 'va1', From: '+821000000101', Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' };
const B = { MessageId: 'vb1', From: '+821000000102', Body: '전복 1키로 박철수 부산시 마바구 사아로 7' };
const Q = { MessageId: 'vq1', From: '+821000000103', Body: '어제 받은 꽃게가 녹아서 왔어요 전화 주세요' };
const keyA = '01000000101', keyB = '01000000102', keyQ = '01000000103';
const orderB = order({ recipient_name: '박철수', address: '부산시 마바구 사아로 7', items: '전복 1' });

/* ---------- 화면을 연 뒤에 온 문자 ---------- */

test('화면을 연 뒤에 온 문자가 주문 없는 문자로 읽혀도, 옛 화면의 단추로는 정리 끝이 되지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  const old = closeForm(await shop.page());
  // 화면을 보고 있는 사이에 다른 손님의 문자가 왔고, 예약 실행이 주문이 없다고 읽었다
  await shop.hook({ MessageId: 'vz1', From: '+821000000109', Body: '혹시 내일 방송 몇 시에 해요' });
  aiBy({ [keyA]: answer([order()]) });
  await autoRead(shop);
  const res = await shop.browser.post('/orders/close', old);
  assert.equal(loc(res), '/orders?b=changed', '사람이 보지 않은 문자가 있는데 파일이 만들어지면 안 된다');
  assert.equal((await exportsOf(shop)).length, 0);
  assert.deepEqual((await shop.stored()).map((m) => m.settled), [0, 0]);
  let page = await text(await shop.browser.get('/orders?b=changed'));
  assert.match(page, /파일을 만들지 않았어요\. 그사이 새 문자가 왔거나 주문 목록이 바뀌었어요/);
  assert.ok(section(page, 'noorder').includes('내일 방송 몇 시에 해요'), '새 문자는 주문이 없다고 읽은 문자에서 보인다');
  // 다시 보고 누르면 나간다
  assert.equal(loc(await shop.close()), '/orders/done/1?new=1');
  page = await shop.page();
  assert.equal(page.includes('내일 방송 몇 시에 해요'), false);
});

test('사장이 손댄 줄의 손님이 취소 문자를 보내면, 옛 화면의 단추로 그 주문이 나가지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  // 사장이 번호 표시를 눌러 확인했다 (손댄 줄이 된다)
  await shop.browser.post('/orders/1/ok', { mark: 'phone_from_sender' });
  const old = closeForm(await shop.page());
  assert.ok(old.seen);
  // 손님이 취소 문자를 보냈고, 예약 실행이 읽었다. AI는 주문이 없다고 읽고 취소를 알렸다.
  await shop.hook({ MessageId: 'va2', From: A.From, Body: '죄송한데 주문 취소할게요' });
  aiBy({ [keyA]: answer([], { attention: '주문을 취소한다고 해요' }) });
  await autoRead(shop);
  assert.equal(loc(await shop.browser.post('/orders/close', old)), '/orders?b=changed', '취소된 주문이 옛 화면의 단추로 나가면 안 된다');
  assert.equal((await exportsOf(shop)).length, 0);
  const page = await shop.page();
  assert.ok(section(page, 'first').includes('꼭 봐 주세요: 주문을 취소한다고 해요'));
  // 손댄 줄은 말없이 지우지 않는다. 대신 새 문자가 있다고 줄에 알린다.
  const card = cardOf(page, 'id="r1"');
  assert.ok(card.includes('갈치 2') && card.includes('이 손님의 새 문자 있음'));
  assert.ok(card.includes('취소나 변경이 아닌지 봐 주세요'));
});

test('꼭 봐야 할 내용이 다시 읽혀 바뀌었으면 옛 화면의 단추로는 파일이 만들어지지 않는다', opts, async () => {
  const shop = await shopWith([A, Q], { [keyA]: answer([order()]), [keyQ]: answer([], { attention: '받은 꽃게가 녹았다고 해요' }) });
  const old = closeForm(await shop.page());
  // 다른 기기에서 그 문자를 다시 읽혔고, 이번에는 알림이 달라졌다
  aiBy({ [keyQ]: answer([], { attention: '환불을 바란다고 해요' }) });
  const other = server.browser();
  await other.post(await shop.newLink());
  await shop.pressThread('reread', keyQ, other);
  assert.equal(loc(await shop.browser.post('/orders/close', old)), '/orders?b=changed');
  assert.equal(loc(await shop.close()), '/orders/done/1?new=1');
});

/* ---------- 넘기기와 봤어요 ---------- */

test('넘기기는 화면에 보인 문자에만 한다. 그사이 온 새 문자까지 넘기지 않는다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: new Error('거절') });
  const old = threadFields(await shop.page(), 'skip', keyB);
  assert.ok(old && old.tag, '넘기기 단추에 화면이 보여 준 문자의 이름표가 실려 있다');
  // 화면을 연 뒤에 그 손님이 주문 문자를 보냈다
  await shop.hook({ MessageId: 'vb2', From: B.From, Body: '아 그리고 대하 2키로도 같이 보내 주세요' });
  assert.equal(loc(await shop.browser.post('/orders/thread/skip', old)), `/orders?n=newmsg#t${keyB}`);
  // 이름표 없이 보낸 요청도 넘기지 않는다
  assert.equal(loc(await shop.browser.post('/orders/thread/skip', { key: keyB })), `/orders?n=newmsg#t${keyB}`);
  let page = await text(await shop.browser.get('/orders?n=newmsg'));
  assert.ok(page.includes('그사이 이 손님의 새 문자가 왔거나 문자가 다시 읽혔어요. 아무것도 넘기지 않았어요.'));
  assert.ok(page.includes('아직 안 읽은 새 문자가 손님 1명'), '새 문자는 읽을 문자로 남아 있다');
  assert.equal(page.includes('name="seen"'), false, '파일은 막혀 있다');
  assert.ok(page.includes('대하 2키로도 같이 보내 주세요'));
  // 새 문자까지 보인 화면에서 누르면 넘어간다
  assert.equal(loc(await shop.pressThread('skip', keyB)), '/orders?n=skipped&c=t');
  page = await shop.page();
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);
});

test('봤어요는 화면에 보인 알림에만 한다. 새 문자가 와서 알림이 바뀌었으면 거두지 않는다', opts, async () => {
  const shop = await shopWith([Q], { [keyQ]: answer([], { attention: '받은 꽃게가 녹았다고 해요' }) });
  const old = threadFields(await shop.page(), 'seen', keyQ);
  assert.ok(old && old.tag);
  await shop.hook({ MessageId: 'vq2', From: Q.From, Body: '환불해 주세요' });
  aiBy({ [keyQ]: answer([], { attention: '환불을 바란다고 해요' }) });
  await autoRead(shop);
  assert.equal(loc(await shop.browser.post('/orders/thread/seen', old)), `/orders?n=newmsg#t${keyQ}`);
  assert.equal(loc(await shop.browser.post('/orders/thread/seen', { key: keyQ })), `/orders?n=newmsg#t${keyQ}`);
  assert.ok(section(await shop.page(), 'first').includes('꼭 봐 주세요: 환불을 바란다고 해요'), '새 알림은 사람이 누를 때까지 남는다');
  assert.equal(loc(await shop.pressThread('seen', keyQ)), '/orders?n=seen');
  assert.equal((await shop.page()).includes('꼭 봐 주세요'), false);
});

/* ---------- 겹친 줄과 뺀 줄 ---------- */

test('겹친 두 줄 가운데 하나를 뺐다가 되살려도 둘 다 표시 없이 나가지 않는다', opts, async () => {
  const shop = await shopWith(
    [A, { MessageId: 'va9', From: '+821000000109', Body: '갈치 2 김영희 010-0000-0101 서울시 가나구 다라로 12 301호' }],
    { [keyA]: answer([order({ recipient_phone: '010-0000-0101' })]), '01000000109': answer([order({ recipient_phone: '010-0000-0101' })]) },
  );
  let page = await shop.page();
  assert.ok(page.includes('이미 받아 둔 주문일 수 있음') && !page.includes('name="seen"'));
  await shop.browser.post('/orders/1/drop');
  await shop.browser.post('/orders/1/restore');
  page = await shop.page();
  // 표시는 처음 붙어 있던 줄(둘째 줄)로 돌아온다. 빼기 전과 같은 모습이다.
  assert.ok(cardOf(page, 'id="r2"').includes('이미 받아 둔 주문일 수 있음'), '겹침 표시가 다시 붙는다');
  assert.equal(cardOf(page, 'id="r1"').includes('이미 받아 둔 주문일 수 있음'), false, '한 짝에 표시는 하나다');
  assert.equal(page.includes('name="seen"'), false, '표시가 남은 동안 파일은 막혀 있다');
  assert.ok(page.includes('같은 주문일 수 있는 주문 1건'));
  // 단추를 거치지 않고 보내도 막힌다
  const { seenOf } = await import('../../src/worker/orders.js');
  const { loadShop } = await import('../../src/worker/store.js');
  const forced = await shop.browser.post('/orders/close', { at: '0', seen: seenOf((await loadShop(server.env, shop.id, Date.now())).state) });
  assert.equal(loc(forced), '/orders?b=maybe#close');
  assert.equal((await exportsOf(shop)).length, 0);
});

test('사장이 뺀 주문이 글자만 조금 달리 다시 읽히면 "뺀 주문과 비슷함"으로 막힌다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  await shop.browser.post('/orders/1/drop');
  await shop.hook({ MessageId: 'va2', From: A.From, Body: '입금했어요' });
  aiBy({ [keyA]: answer([order({ items: '갈치 2마리', address: '서울시 가나구 다라로 12, 301호' })]) });
  await shop.browser.post('/orders/read');
  let page = await shop.page();
  const card = cardOf(section(page, 'fix'), '갈치 2마리');
  assert.ok(card.includes('뺀 주문과 비슷함') && card.includes('새 주문이에요'), '뺀 주문이 표시 없이 되살아나면 안 된다');
  assert.ok(card.includes('문자를 다시 읽으면서 그 주문이 또 나온 것일 수 있어요') && card.includes('같은 주문이고 취소라서 뺀 것이면 이 줄도 빼 주세요') && card.includes('뺀 주문 보기: 갈치 2'));
  assert.equal(page.includes('name="seen"'), false);
  // 새 주문이 맞다고 누르면 나간다
  const id = Number(card.match(/id="r(\d+)"/)[1]);
  await shop.browser.post(`/orders/${id}/ok`, { mark: 'maybe_dropped' });
  page = await shop.page();
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);
  assert.equal(loc(await shop.close()), '/orders/done/1?new=1');
  assert.deepEqual(JSON.parse((await exportsOf(shop))[0].lines).map((l) => l[0]), ['갈치 2마리']);
});

test('다시 읽어서 새 줄로 바뀐 옛 줄은 DB에서도 지워진다 (두 벌이 남지 않는다)', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  assert.deepEqual((await orderRows(shop)).map((r) => r.id), [1]);
  await shop.hook({ MessageId: 'va2', From: A.From, Body: '전복 1키로도 같이 보내 주세요' });
  aiBy({ [keyA]: answer([order({ items: '갈치 2, 전복 1' })]) });
  await shop.browser.post('/orders/read');
  assert.deepEqual((await orderRows(shop)).map((r) => [r.id, r.data.items]), [[2, '갈치 2, 전복 1']]);
  assert.match(await shop.page(), /대한통운 파일 만들기 \(1건\)/);
});

/* ---------- 줄 고치기 ---------- */

test('이름만 고치면 손대지 않은 칸의 표시는 그대로 남는다 (주소에 빈칸이 겹쳐 있거나 품목이 길어도)', opts, async () => {
  const longItems = `갈치 2, ${'대하 1, '.repeat(60)}전복 1`; // 300자를 넘는 품목
  assert.ok(longItems.length > 300);
  const shop = await shopWith([A], { [keyA]: answer([order({ address: '서울시 가나구  다라로 12   301호', items: longItems, flags: ['addr_unclear', 'check_items'] })]) });
  const before = (await orderRows(shop))[0].data;
  assert.deepEqual(before.marks.filter((m) => m === 'addr_unclear' || m === 'check_items'), ['addr_unclear', 'check_items']);
  // 브라우저는 폼의 칸을 전부 보낸다. 사장은 이름만 고쳤다.
  await shop.browser.post('/orders/1/edit', { items: before.items, name: '김영희(딸)', phone: before.phone, address: before.address, boxes: '1', shipDate: '' });
  const row = (await orderRows(shop))[0].data;
  assert.equal(row.name, '김영희(딸)');
  assert.ok(row.marks.includes('addr_unclear'), '보지 않은 주소의 표시가 사라지면 안 된다');
  assert.ok(row.marks.includes('check_items'), '보지 않은 품목의 표시가 사라지면 안 된다');
  assert.equal(row.items, longItems, '건드리지 않은 품목이 잘리지 않는다');
  assert.equal(row.address, before.address);
  // 주소를 실제로 고치면 그 칸의 표시만 거둔다
  await shop.browser.post('/orders/1/edit', { address: '서울시 가나구 다라로 12 302호' });
  const after = (await orderRows(shop))[0].data;
  assert.deepEqual([after.marks.includes('addr_unclear'), after.marks.includes('check_items')], [false, true]);
  // 없는 날짜는 출고일로 받지 않는다
  await shop.browser.post('/orders/1/edit', { shipDate: '2027-02-30' });
  assert.equal((await orderRows(shop))[0].data.shipDate, '');
});

/* ---------- 붙여넣기 ---------- */

test('붙여 넣은 글에 며칠 전에 내보낸 주문이 같이 들어 있으면 표시가 붙어 막힌다', opts, async () => {
  await withClock(async (forward) => {
    const shop = await server.makeShop();
    const past = order({ recipient_name: '이순자', recipient_phone: '010-0000-0302', address: '대전시 가나구 다라로 9', items: '갈치 2' });
    aiBy((thread) => (thread.pasted ? answer([past]) : answer([])));
    await shop.browser.post('/orders/paste', { text: '이순자: 갈치 2박스 대전시 가나구 다라로 9 010-0000-0302' });
    const page = async () => text(await shop.browser.get('/orders'));
    assert.equal(loc(await shop.browser.post('/orders/close', closeForm(await page()))), '/orders/done/1?new=1');
    // 사흘 뒤 대화방을 통째로 복사해 붙였다. 지난 주문 글이 앞에 같이 들어 있다.
    forward(3 * DAY);
    aiBy((thread) => (thread.pasted ? answer([past, { ...past, items: '전복 1' }]) : answer([])));
    await shop.browser.post('/orders/paste', { text: '이순자: 갈치 2박스 대전시 가나구 다라로 9 010-0000-0302\n이순자: 전복 1키로 추가요' });
    const rows = (await orderRows(shop)).filter((r) => !r.exported);
    assert.deepEqual(rows.map((r) => [r.data.items, r.data.marks.includes('maybe_sent')]), [['갈치 2', true], ['전복 1', false]], '사흘 전에 보낸 주문이 표시 없이 또 들어오면 안 된다');
    const now = await page();
    assert.equal(now.includes('name="seen"'), false);
    const card = cardOf(now, '갈치 2');
    assert.ok(card.includes('이미 내보낸 주문일 수 있음') && card.includes('지난 며칠 사이에 내보낸 주문과'));
    assert.ok(card.includes('붙여 넣은 글에 이미 보낸 주문이 같이 들어 있는 것은 아닌지 봐 주세요'));
  });
});

test('붙여 넣은 글에서 주문을 찾지 못하면 그렇게 알리고 그 글로 보낸다', opts, async () => {
  const shop = await server.makeShop();
  aiBy(() => answer([], { summary: '인사말만 있음' }));
  const res = await shop.browser.post('/orders/paste', { text: '안녕하세요 사장님 오늘 방송 잘 봤어요' });
  const stored = (await shop.stored())[0];
  assert.equal(loc(res), `/orders?n=pastenone#t${stored.from_no}`, '주문이 없는데 "읽었어요. 주문을 확인해 주세요"라고 하면 들어간 줄 안다');
  const page = await text(await shop.browser.get('/orders?n=pastenone'));
  assert.ok(page.includes('붙여 넣은 글을 읽었는데 주문을 찾지 못했어요. 글은 남겨 두었어요.'));
  assert.ok(section(page, 'noorder').includes('오늘 방송 잘 봤어요') && page.includes(`id="t${stored.from_no}"`));
  // 주문이 나왔으면 전과 같다
  aiBy(() => answer([order({ recipient_phone: '010-0000-0101' })]));
  assert.equal(loc(await shop.browser.post('/orders/paste', { text: '갈치 2 김영희 010-0000-0101 서울시 가나구 다라로 12 301호' })), '/orders?n=pasted');
});

test('붙여 넣을 때는 그 글만 읽는다. 붙여 넣은 글 때문에 예약 실행이 그 가게를 매번 다시 보지 않는다', opts, async () => {
  await server.rawDb.prepare('DELETE FROM messages').run();
  const shop = await server.makeShop();
  await shop.hook(A); // 아직 안 읽은 손님 문자
  aiBy((thread) => (thread.pasted ? answer([orderB]) : answer([order()])));
  await shop.browser.post('/orders/paste', { text: '박철수: 전복 1키로 부산시 마바구 사아로 7' });
  const pasteKey = (await shop.stored()).find((m) => m.source === 'paste').from_no;
  assert.deepEqual(server.aiCalls.map((c) => c.key), [pasteKey], '붙여 넣은 글만 AI에게 간다');
  // 안 읽은 문자가 남아 있으니 예약 실행이 볼 가게다
  assert.deepEqual(await shopsToRead(server.env, Date.now()), [shop.id]);
  await autoRead(shop);
  // 다 읽은 뒤에는 볼 가게가 아니다 (붙여 넣은 글은 넣는 순간에 읽혀서 받은 시각과 읽은 시각이 같다)
  assert.deepEqual(await shopsToRead(server.env, Date.now()), []);
  // 이미 읽은 손님이 새 문자를 보내면 다시 볼 가게가 된다
  await shop.hook({ MessageId: 'va2', From: A.From, Body: '전복도 추가요' });
  assert.deepEqual(await shopsToRead(server.env, Date.now() + 1), [shop.id]);
  // 읽은 바로 그 순간에 도착한 문자도 놓치지 않는다 (받은 시각과 읽은 시각이 같아도 문자는 읽을 것으로 친다)
  await autoRead(shop);
  assert.deepEqual(await shopsToRead(server.env, Date.now()), []);
  await shop.hook({ MessageId: 'va3', From: A.From, Body: '대하도 1키로요' });
  const readAt = (await readsOf(shop)).find((r) => r.thread_key === keyA).at;
  await server.rawDb.prepare("UPDATE messages SET received_at = ? WHERE shop_id = ? AND id = 'va3'").bind(readAt, shop.id).run();
  assert.deepEqual(await shopsToRead(server.env, Date.now()), [shop.id]);
});

/* ---------- AI가 멈췄다 돌아왔을 때 ---------- */

test('AI가 한동안 멈췄다 돌아오면 예약 실행이 알아서 다시 읽는다. 여럿이면 한 번에 다시 읽는 단추가 있다', opts, async () => {
  await server.rawDb.prepare('DELETE FROM messages').run();
  const shop = await server.makeShop();
  for (let i = 0; i < 3; i++) await shop.hook({ MessageId: `vm${i}`, From: `+82100000020${i}`, Body: `갈치 ${i + 1} 주문합니다 서울시 가나구 다라로 ${i + 1}` });
  server.outHandler = async () => Response.json({ data: [] });
  // AI에 연결이 안 된다
  aiBy(() => Object.assign(new Error('AI에 연결하지 못했어요.'), { code: 'network' }));
  const start = Date.now();
  for (let i = 0; i < 5; i++) await tick(server.env, start + i * 21 * 60000);
  assert.equal(server.aiCalls.length, 15, '연결 실패는 문자의 잘못이 아니라 세 번에서 그만두지 않는다');
  assert.deepEqual((await readsOf(shop)).map((r) => r.tries), [0, 0, 0]);
  // 화면: 한 번에 다시 읽는 단추가 있다
  let page = await text(await shop.browser.get('/orders'));
  const first = section(page, 'first');
  assert.ok(first.includes('읽지 못한 문자가 손님 3명 있어요') && first.includes('읽지 못한 문자 모두 다시 읽기'));
  assert.ok(first.includes('읽지 못한 까닭: AI에 연결하지 못했어요.'));
  // AI가 돌아왔다. 사장이 누르지 않아도 다음 예약 실행이 읽는다.
  aiBy((thread) => answer([order({ recipient_name: `손님${thread.key.slice(-1)}`, address: `서울시 가나구 다라로 ${thread.key.slice(-1)}0` })]));
  await tick(server.env, start + 5 * 21 * 60000);
  assert.equal(server.aiCalls.length, 3);
  page = await text(await shop.browser.get('/orders'));
  assert.equal(page.includes('읽지 못했어요'), false);
  assert.match(page, /오늘 보낼 주문 <b>3<\/b>건/);
});

test('읽지 못한 문자 모두 다시 읽기를 누르면 한 번에 읽힌다. 한 명뿐이면 그 단추는 없다', opts, async () => {
  const shop = await shopWith([A, B], () => new Error('거절'));
  let page = await shop.page();
  assert.ok(section(page, 'first').includes('읽지 못한 문자 모두 다시 읽기'));
  aiBy({ [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  assert.equal(loc(await shop.browser.post('/orders/read')), '/orders?n=read&r=2&f=0&l=0#first');
  assert.match(await shop.page(), /대한통운 파일 만들기 \(2건\)/);
  const one = await shopWith([A], () => new Error('거절'));
  page = await one.page();
  assert.ok(section(page, 'first').includes('다시 읽기'));
  assert.equal(page.includes('읽지 못한 문자 모두 다시 읽기'), false);
  // 읽지 못한 손님이 둘이어도, 한 명의 주문을 사장이 손으로 넣어 뒀으면 다시 읽을 손님은 한 명뿐이라 그 단추는 없다
  const two = await shopWith([A, B], () => new Error('거절'));
  await two.browser.post('/orders/new', { key: keyB, items: '전복 1', name: '박철수', phone: '010-0000-0102', address: '부산시 마바구 사아로 7' });
  page = await two.page();
  assert.ok(section(page, 'first').includes('이 문자를 보고 넣은 주문이 1건 있어요'));
  assert.equal(page.includes('읽지 못한 문자 모두 다시 읽기'), false, '손으로 넣어 둔 손님은 다시 읽을 손님으로 세지 않는다');
});

test('문자를 보면서 주문을 넣어 둔 손님은 한꺼번에 읽을 때 건너뛴다 (같은 주문이 두 번 생기지 않는다)', opts, async () => {
  await server.rawDb.prepare('DELETE FROM messages').run();
  const shop = await server.makeShop();
  server.outHandler = async () => Response.json({ data: [] });
  await shop.hook(A);
  await shop.hook(B);
  aiBy({ [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  // 사장이 둘째 손님의 문자를 직접 보면서 주문을 넣었다. 아직 '다 넣었어요'는 누르지 않았다.
  await shop.browser.post('/orders/new', { key: keyB, items: '전복 1', name: '박철수', phone: '010-0000-0102', address: '부산시 마바구 사아로 7' });
  let page = await text(await shop.browser.get('/orders'));
  assert.ok(page.includes('아직 안 읽은 새 문자가 손님 1명'), '손으로 넣어 둔 손님은 읽을 손님 수에 넣지 않는다');
  // 지금 읽기: 첫 손님만 읽는다. 남은 손님이 있다고 알리지 않는다.
  assert.equal(loc(await shop.browser.post('/orders/read')), '/orders?n=read&r=1&f=0&l=0#first');
  assert.deepEqual(server.aiCalls.map((c) => c.key), [keyA]);
  // 예약 실행도 건너뛴다
  await tick(server.env, Date.now() + 10 * 60000);
  assert.deepEqual(server.aiCalls.map((c) => c.key), [keyA]);
  page = await text(await shop.browser.get('/orders'));
  assert.equal(page.includes('아직 안 읽은 새 문자가 손님'), false);
  const card = cardOf(section(page, 'first'), B.Body);
  assert.ok(card.includes('이 문자를 보고 넣은 주문이 1건 있어요') && card.includes('다 넣었어요'));
  assert.equal(page.includes('name="seen"'), false, '사람이 다 넣었다고 하기 전에는 파일이 막혀 있다');
  assert.deepEqual((await orderRows(shop)).map((r) => r.data.items), ['전복 1', '갈치 2'], '둘째 손님의 주문이 두 벌이 되지 않는다');
  assert.equal(loc(await shop.pressThread('skip', keyB)), '/orders?n=skippedhas&c=t');
  assert.match(await text(await shop.browser.get('/orders')), /대한통운 파일 만들기 \(2건\)/);
});

test('손으로 넣어 둔 주문을 빼거나 그 손님의 새 문자가 오면, 그 손님은 다시 읽을 손님이 된다', opts, async () => {
  await server.rawDb.prepare('DELETE FROM messages').run();
  const shop = await server.makeShop();
  server.outHandler = async () => Response.json({ data: [] });
  await shop.hook(A);
  await shop.hook(B);
  aiBy({ [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  // 사장이 두 손님의 문자를 보면서 주문을 하나씩 넣어 뒀다. 예약 실행은 둘 다 건너뛴다.
  await shop.browser.post('/orders/new', { key: keyA, items: '갈치 2', name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12 301호' });
  await shop.browser.post('/orders/new', { key: keyB, items: '전복 1', name: '박철수', phone: '010-0000-0102', address: '부산시 마바구 사아로 7' });
  await tick(server.env, Date.now() + 10 * 60000);
  assert.deepEqual(server.aiCalls.map((c) => c.key), []);
  // 첫 손님: 넣은 줄을 뺐다. 넣어 둔 주문이 없으니 그 문자는 다시 읽을 문자다 (안 그러면 아무도 읽지 않은 채 남는다).
  await shop.browser.post('/orders/1/drop');
  let page = await text(await shop.browser.get('/orders'));
  assert.ok(page.includes('아직 안 읽은 새 문자가 손님 1명'));
  // 둘째 손님: 새 문자가 왔다. 넣어 둔 줄은 앞의 문자만 보고 넣은 것이라 다시 읽는다.
  await shop.hook({ MessageId: 'vb2', From: B.From, Body: '아 그리고 갈치도 2마리 같이요' });
  page = await text(await shop.browser.get('/orders'));
  assert.ok(page.includes('아직 안 읽은 새 문자가 손님 2명'));
  await tick(server.env, Date.now() + 20 * 60000);
  assert.deepEqual(server.aiCalls.map((c) => c.key).sort(), [keyA, keyB]);
});

test('이미 읽은 손님이 새 문자를 보내면 다음 예약 실행이 미리 다시 읽는다', opts, async () => {
  await server.rawDb.prepare('DELETE FROM messages').run();
  const shop = await server.makeShop();
  server.outHandler = async () => Response.json({ data: [] });
  await shop.hook(A);
  aiBy({ [keyA]: answer([order()]) });
  await tick(server.env, Date.now());
  assert.equal(server.aiCalls.length, 1);
  await shop.hook({ MessageId: 'va2', From: A.From, Body: '전복 1키로도 같이 보내 주세요' });
  aiBy({ [keyA]: answer([order({ items: '갈치 2, 전복 1' })]) });
  await tick(server.env, Date.now() + 10 * 60000);
  assert.equal(server.aiCalls.length, 1, '새 문자가 온 손님은 사장이 열기 전에 다시 읽어 둔다');
  assert.deepEqual((await orderRows(shop)).map((r) => r.data.items), ['갈치 2, 전복 1']);
});

/* ---------- 그 밖 ---------- */

test('자정을 넘겨 열어도 어제 만든 파일을 다시 받을 수 있다', opts, async () => {
  await withClock(async (forward) => {
    const shop = await shopWith([A], { [keyA]: answer([order()]) });
    assert.equal(loc(await shop.close()), '/orders/done/1?new=1');
    let page = await shop.page();
    assert.ok(section(page, 'sent').includes('href="/orders/file/1"'));
    assert.equal(page.includes('지난 파일 다시 받기'), false);
    forward(DAY);
    page = await shop.page();
    assert.ok(page.includes('지난 파일 다시 받기 (1개)'), '날이 바뀌면 어제 파일로 가는 길이 사라지면 안 된다');
    assert.ok(section(page, 'files').includes('href="/orders/file/1"') && section(page, 'files').includes('href="/orders/done/1"'));
    assert.equal((await shop.browser.get('/orders/file/1')).status, 200);
    // 다른 가게의 화면에는 보이지 않는다
    const other = await shopWith([B], { [keyB]: answer([orderB]) });
    assert.equal((await other.page()).includes('지난 파일 다시 받기'), false);
  });
});

test('AI가 적은 없는 날짜, 줄바꿈, 터무니없는 박스 수가 그대로 파일로 나가지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order({ items: '갈치 2\n대하 1', box_count: 5000, ship_date: '2027-02-30', recipient_phone: '010-0000-0101' })]) });
  let page = await shop.page();
  const card = cardOf(page, '김영희');
  assert.ok(card.includes('갈치 2 대하 1') && card.includes('박스수량 99'));
  assert.ok(card.includes('출고일 확인 필요') && card.includes('출고일을 정하지 못했어요'), '없는 날짜는 출고일로 쓰지 않고 사람이 보게 한다');
  assert.equal(page.includes('name="seen"'), false);
  await shop.browser.post('/orders/1/ok', { mark: 'check_date' });
  assert.equal(loc(await shop.close()), '/orders/done/1?new=1');
  assert.deepEqual(JSON.parse((await exportsOf(shop))[0].lines), [['갈치 2 대하 1', '김영희', '010-0000-0101', '서울시 가나구 다라로 12 301호', 99]]);
});

test('주소 뒤에 엉뚱한 값을 붙여도 화면에 코드나 엉뚱한 글이 나오지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  for (const b of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const page = await text(await shop.browser.get(`/orders?b=${b}`));
    assert.equal(page.includes('파일을 만들지 않았어요'), false, `b=${b}`);
    assert.equal(/function|native code|\[object/.test(page), false, `b=${b}`);
  }
  assert.ok((await text(await shop.browser.get('/orders?b=blank'))).includes('파일을 만들지 않았어요. 빈칸이 있는 주문이 있어요.'));
});
