// 주문 화면 시험: 읽기 → 미리보기 → 고치기·보류·빼기 → 마감 → 대한통운 파일.
// AI는 가짜가 답한다. 진짜 AI에는 닿지 않는다.
// 지킬 것: 주문이 빠지지 않는다, 두 번 나가지 않는다, 사람이 화면에서 보지 않은 줄은 파일로 나가지 않는다,
// 다른 가게의 주문이 보이지 않는다, 손님 글이 코드로 돌지 않는다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';
import { tick } from '../../src/worker/jobs.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

/* ---------- 시험 도구 ---------- */

// 가짜 AI가 적어 내는 주문 하나
const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
// 손님 번호별로 답을 정해 둔다. 값이 Error면 그 손님의 읽기는 실패한다. 정하지 않은 손님은 '주문 없음'.
function aiBy(map) {
  server.aiCalls.length = 0;
  server.ai = async (payload, thread) => {
    const a = map[thread.key];
    if (a instanceof Error) throw a;
    return a || answer([]);
  };
}
// 화면에서 주문 카드만 잘라 낸다
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const cardOf = (page, text) => cards(page).find((c) => c.includes(text)) || '';
// 화면의 한 구역만 잘라 낸다 (id로)
const section = (page, id) => (page.split(`id="${id}"`)[1] || '').split(/<section|<details class="fold"/)[0];
// 마감 단추에 실려 있는 값
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
const text = async (res) => res.text();
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ ...r, data: JSON.parse(r.data) }));
const exportsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM exports WHERE shop_id = ? ORDER BY close_no').bind(shop.id).all()).results;

// 가게를 만들고, 손님 문자를 받고, 읽기까지 끝낸 화면을 돌려준다
async function shopWith(messages, answers) {
  const shop = await server.makeShop();
  for (const m of messages) await shop.hook(m);
  aiBy(answers);
  const res = await shop.browser.post('/orders/read');
  assert.equal(res.status, 303);
  shop.readNote = res.headers.get('Location');
  shop.page = async () => text(await shop.browser.get('/orders'));
  // 화면을 열고 그 화면의 마감 단추를 누른다
  shop.close = async (extra = {}) => shop.browser.post('/orders/close', { ...closeForm(await shop.page()), ...extra });
  return shop;
}
const A = { MessageId: 'a1', From: '+821000000101', Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' };
const B = { MessageId: 'b1', From: '+821000000102', Body: '전복 1키로 박철수 부산시 마바구 사아로 7' };
const keyA = '01000000101', keyB = '01000000102';
const orderB = order({ recipient_name: '박철수', address: '부산시 마바구 사아로 7', items: '전복 1' });

/* ---------- 읽기와 미리보기 ---------- */

test('문자를 읽으면 주문이 미리보기로 정리된다. AI에는 그 손님의 문자만 간다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook(A);
  await shop.hook(B);
  aiBy({ [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  let page = await text(await shop.browser.get('/orders'));
  assert.match(page, /아직 안 읽은 새 문자가 손님 2명/);
  assert.match(page, /아래를 먼저 정리하면/, '읽기 전에는 파일을 만들 수 없다');
  const res = await shop.browser.post('/orders/read');
  assert.equal(res.headers.get('Location'), '/orders?n=read&r=2&f=0&l=0#first');
  page = await text(await shop.browser.get('/orders?n=read&r=2&f=0&l=0'));
  assert.match(page, /문자를 읽었어요\. 읽은 손님 2명/);
  assert.match(page, /오늘 보낼 주문 2건/);
  const a = cardOf(page, '김영희'), b = cardOf(page, '박철수');
  assert.ok(a.includes('갈치 2') && a.includes('서울시 가나구 다라로 12 301호') && a.includes('010-0000-0101'));
  assert.ok(a.includes('보낸 번호로 채움'), '문자에 번호가 없으면 보낸 번호를 넣고 표시한다');
  assert.ok(a.includes('갈치 2 김영희 서울시 가나구 다라로 12 301호'), '손님 문자 원문이 카드에 같이 보인다');
  assert.ok(b.includes('전복 1') && b.includes('부산시 마바구 사아로 7'));
  assert.match(page, /대한통운 파일 만들기 \(2건\)/);
  // AI에는 손님마다 따로, 그 손님의 문자만 보낸다
  assert.equal(server.aiCalls.length, 2);
  for (const call of server.aiCalls) {
    const sent = JSON.stringify(call.payload);
    assert.equal(sent.includes(A.Body), call.key === keyA);
    assert.equal(sent.includes(B.Body), call.key === keyB);
    assert.equal(sent.includes(shop.apiKey) || sent.includes(shop.signing), false, '키가 AI로 갔다');
  }
  // 다시 눌러도 이미 읽은 문자는 다시 읽지 않는다
  server.aiCalls.length = 0;
  await shop.browser.post('/orders/read');
  assert.equal(server.aiCalls.length, 0);
  assert.equal((await orderRows(shop)).length, 2);
});

test('주문 화면을 여는 데 드는 DB 질의는 몇 번뿐이다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  server.counter.db = 0;
  await shop.browser.get('/orders');
  assert.ok(server.counter.db <= 4, `주문 화면 한 번에 DB 질의 ${server.counter.db}번`);
  server.counter.db = 0;
  await shop.close();
  assert.ok(server.counter.db <= 8, `화면 열기와 마감에 DB 질의 ${server.counter.db}번`);
});

test('주문으로 읽히지 않은 문자도 원문 그대로 보인다. 꼭 봐야 할 내용은 맨 위에 나온다', opts, async () => {
  const shop = await shopWith(
    [A, { MessageId: 'q1', From: '+821000000103', Body: '어제 받은 갈치가 녹아서 왔어요 환불해 주세요' }, { MessageId: 'q2', From: '+821000000104', Body: '입금했습니다' }],
    { [keyA]: answer([order()]), '01000000103': answer([], { attention: '환불을 요청했어요' }), '01000000104': answer([], { summary: '입금 알림' }) },
  );
  const page = await shop.page();
  const first = section(page, 'first');
  assert.ok(first.includes('꼭 봐 주세요: 환불을 요청했어요'));
  assert.ok(first.includes('어제 받은 갈치가 녹아서 왔어요 환불해 주세요'));
  assert.ok(first.includes('href="sms:01000000103"'), '문자 보내기 단추에 손님 번호가 채워져 있다');
  const none = section(page, 'noorder');
  assert.ok(none.includes('주문이 없다고 읽은 문자 (손님 1명)'));
  assert.ok(none.includes('입금했습니다') && none.includes('읽은 내용: 입금 알림'));
  // 꼭 봐야 할 문자가 있어도 파일은 만들 수 있다 (사장이 본폰으로 따로 답한다)
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);
});

/* ---------- 마감 ---------- */

test('마감하면 대한통운 파일이 나오고, 문자는 정리가 끝난 것으로 넘어간다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  const res = await shop.close();
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/orders/done/1?new=1');
  const done = await text(await shop.browser.get('/orders/done/1?new=1'));
  assert.match(done, /<b>2건<\/b>을 대한통운 파일로 만들었어요/);
  assert.ok(done.includes('data-auto-download'), '방금 만든 파일은 저절로 내려받는다');
  assert.ok(done.includes('김영희') && done.includes('박철수'));
  // 파일
  const file = await shop.browser.get('/orders/file/1');
  assert.equal(file.headers.get('Content-Type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const today = (await exportsOf(shop))[0].day.replace(/-/g, '');
  assert.ok(file.headers.get('Content-Disposition').includes(`filename*=UTF-8''${encodeURIComponent(`대한통운_${today}.xlsx`)}`));
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  // 압축하지 않은 파일이라 안의 글자를 그대로 찾을 수 있다
  for (const word of ['품목명', '받는분성명', '김영희', '010-0000-0101', '서울시 가나구 다라로 12 301호', '갈치 2', '박철수', '전복 1']) assert.ok(bytes.includes(Buffer.from(word)), `파일에 ${word}가 없다`);
  // DB: 줄은 내보낸 줄이 되고, 문자는 끝난 문자가 된다
  const rows = await orderRows(shop);
  assert.deepEqual(rows.map((r) => [r.exported, r.data.exportNo]), [[1, 1], [1, 1]]);
  assert.deepEqual((await shop.stored()).map((m) => m.settled), [1, 1]);
  // 다시 연 주문 화면에는 보낼 주문이 없고, 오늘 만든 파일을 다시 받을 수 있다
  const page = await shop.page();
  assert.match(page, /오늘 보낼 주문 0건/);
  assert.ok(page.includes('href="/orders/file/1"'));
  assert.ok(section(page, 'sent').includes('김영희'));
  // 되돌린 비율을 세는 숫자가 적혔다 (AI가 채운 칸 가운데 사람이 고친 칸)
  assert.deepEqual(JSON.parse((await exportsOf(shop))[0].stats), { aiRows: 2, manualRows: 0, fields: 8, changed: 0, filled: 0 });
});

test('마감 단추를 두 번 눌러도 주문은 한 번만 나간다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  const form = closeForm(await shop.page());
  // 같은 화면의 단추가 두 번 눌렸다
  const [r1, r2] = [await shop.browser.post('/orders/close', form), await shop.browser.post('/orders/close', form)];
  assert.equal(r1.headers.get('Location'), '/orders/done/1?new=1');
  assert.equal(r2.headers.get('Location'), '/orders/done/1', '두 번째는 방금 만든 결과 화면으로 간다');
  assert.equal((await exportsOf(shop)).length, 1);
  // 동시에 두 번 눌려도 같다
  const shop2 = await shopWith([A], { [keyA]: answer([order()]) });
  const form2 = closeForm(await shop2.page());
  await Promise.all([shop2.browser.post('/orders/close', form2), shop2.browser.post('/orders/close', form2)]);
  const made = await exportsOf(shop2);
  assert.equal(made.length, 1);
  assert.equal(made[0].count, 1);
});

test('같은 날 두 번째로 만든 파일은 이름이 겹치지 않는다. 내보낸 주문은 다시 나가지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  await shop.close();
  // 마감 뒤에 다른 손님의 문자가 왔다
  await shop.hook(B);
  aiBy({ [keyB]: answer([orderB]) });
  await shop.browser.post('/orders/read');
  const res = await shop.close();
  assert.equal(res.headers.get('Location'), '/orders/done/2?new=1');
  const made = await exportsOf(shop);
  assert.deepEqual(made.map((e) => JSON.parse(e.lines).map((l) => l[1])), [['김영희'], ['박철수']], '두 번째 파일에 첫 번째 주문이 또 들어갔다');
  const day = made[0].day.replace(/-/g, '');
  const file = await shop.browser.get('/orders/file/2');
  assert.ok(file.headers.get('Content-Disposition').includes(encodeURIComponent(`대한통운_${day}_2.xlsx`)));
});

test('화면에서 보지 않은 줄은 파일로 나가지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  const form = closeForm(await shop.page());
  // 화면을 연 뒤에 다른 기기에서 주문을 하나 더 넣었다
  const other = server.browser();
  await other.post(await shop.newLink());
  await other.post('/orders/new', { items: '꽃게 3', name: '이민수', phone: '010-0000-0109', address: '대전시 가나구 다라로 9' });
  const res = await shop.browser.post('/orders/close', form);
  assert.equal(res.headers.get('Location'), '/orders?b=changed');
  assert.equal((await exportsOf(shop)).length, 0);
  assert.match(await text(await shop.browser.get('/orders?b=changed')), /파일을 만들지 않았어요\. 그사이 새 문자가 왔거나 주문 목록이 바뀌었어요/);
  // 다른 기기에서 줄을 고친 경우도 같다
  const form2 = closeForm(await shop.page());
  await other.post('/orders/1/edit', { items: '갈치 5' });
  assert.equal((await shop.browser.post('/orders/close', form2)).headers.get('Location'), '/orders?b=changed');
  // 다시 열어 보고 누르면 나간다
  assert.equal((await shop.close()).headers.get('Location'), '/orders/done/1?new=1');
  assert.deepEqual(JSON.parse((await exportsOf(shop))[0].lines).map((l) => l[0]), ['갈치 5', '꽃게 3']);
});

test('마감하는 사이에 도착한 문자의 주문은 빠지지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  const form = closeForm(await shop.page());
  // 화면을 보고 있는 사이에 새 손님의 문자가 왔다
  await shop.hook(B);
  const res = await shop.browser.post('/orders/close', form);
  assert.equal(res.headers.get('Location'), '/orders?b=unread#close');
  assert.equal((await exportsOf(shop)).length, 0);
  assert.deepEqual((await shop.stored()).map((m) => m.settled), [0, 0]);
  // 같은 손님이 문자를 더 보낸 경우도 막힌다 (고친 주문일 수 있다)
  aiBy({ [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  await shop.browser.post('/orders/read');
  const form2 = closeForm(await shop.page());
  await shop.hook({ MessageId: 'a2', From: A.From, Body: '아 갈치 3개로 바꿔 주세요' });
  assert.equal((await shop.browser.post('/orders/close', form2)).headers.get('Location'), '/orders?b=unread#close');
});

/* ---------- 마감을 막는 것 ---------- */

test('읽지 못한 문자가 있으면 마감이 막힌다. 다시 읽거나, 직접 보고 넘기면 풀린다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: new Error('AI가 이 문자의 읽기를 거절했어요.') });
  assert.equal(shop.readNote, '/orders?n=read&r=1&f=1&l=0#first');
  let page = await shop.page();
  const first = section(page, 'first');
  assert.ok(first.includes('이 손님의 문자를 읽지 못했어요.') && first.includes('읽지 못한 까닭: AI가 이 문자의 읽기를 거절했어요.'));
  assert.ok(first.includes(B.Body), '읽지 못한 문자의 원문이 보인다');
  assert.ok(page.includes('읽지 못한 문자 1명'));
  assert.equal(page.includes('name="seen"'), false, '막혀 있을 때는 마감 단추가 눌리지 않는다');
  // 단추를 거치지 않고 요청을 보내도 서버가 막는다
  // (화면이 실어 주는 이름표를 그대로 지어내서 보낸다)
  const { seenOf } = await import('../../src/worker/orders.js');
  const { loadShop } = await import('../../src/worker/store.js');
  const forced = await shop.browser.post('/orders/close', { at: '0', seen: seenOf((await loadShop(server.env, shop.id, Date.now())).state) });
  assert.equal(forced.headers.get('Location'), '/orders?b=failed#close');
  assert.equal((await exportsOf(shop)).length, 0);
  // 다시 읽기: 이번에는 읽힌다
  aiBy({ [keyB]: answer([orderB]) });
  const again = await shop.pressThread('reread', keyB);
  assert.equal(again.headers.get('Location'), '/orders?n=read&r=1&f=0&l=0');
  assert.deepEqual(server.aiCalls.map((c) => c.key), [keyB], '다시 읽기는 그 손님만 읽는다');
  page = await shop.page();
  assert.match(page, /대한통운 파일 만들기 \(2건\)/);

  // 넘기기: 끝내 못 읽는 문자는 사장이 직접 보고 넘긴다
  const shop2 = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: new Error('거절') });
  // 막던 것이 이것뿐이었으므로 "이제 파일을 만들 수 있어요"를 같이 알린다 (c=t)
  assert.equal((await shop2.pressThread('skip', keyB)).headers.get('Location'), '/orders?n=skipped&c=t');
  page = await shop2.page();
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);
  assert.ok(section(page, 'noorder').includes(B.Body), '넘긴 문자도 원문은 계속 보인다');
  assert.equal((await shop2.close()).headers.get('Location'), '/orders/done/1?new=1');
});

test('빈칸이 있는 주문은 채우거나 보류해야 나간다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order({ address: '' })]), [keyB]: answer([orderB]) });
  let page = await shop.page();
  const card = cardOf(page, '김영희');
  assert.ok(card.includes('주소 없음'));
  assert.ok(section(page, 'fix').includes('김영희'), '빈칸이 있는 주문은 확인할 주문에 먼저 나온다');
  assert.ok(page.includes('빈칸이 있는 주문 1건'));
  // 카드 안에 빈칸을 바로 채우는 칸이 있다. 빈 칸(주소)만 들어 있고, 채워진 칸은 들어 있지 않다.
  const rows = await orderRows(shop);
  const id = rows.find((r) => r.data.name === '김영희').id;
  const fill = (card.split(`action="/orders/${id}/edit" class="form fillin">`)[1] || '').split('</form>')[0];
  assert.ok(fill.includes('빈칸 저장'), '빈칸을 채우러 다른 화면으로 가지 않는다');
  assert.deepEqual([...fill.matchAll(/ name="([a-zA-Z]+)"/g)].map((m) => m[1]), ['only', 'st', 'address']); // st: 화면이 보여 준 줄의 상태 (옛 화면이 다른 기기에서 뺀 줄을 고치지 않게)
  assert.ok(fill.includes('name="only" value="blank"'), '빈칸만 채우는 폼이라는 표시가 실린다');
  // 빈칸이 없는 줄에는 그 칸이 없다
  assert.equal(cardOf(page, '박철수').includes('fillin'), false);
  // 주소를 채우면 나간다 (그 칸이 보내는 것과 같은 요청)
  assert.equal((await shop.browser.post(`/orders/${id}/edit`, { address: '서울시 가나구 다라로 12 301호' })).headers.get('Location'), `/orders?n=saved&c=${id}#close`);
  page = await shop.page();
  assert.equal(cardOf(page, '김영희').includes('fillin'), false, '다 채운 줄에서는 채우는 칸이 사라진다');
  assert.match(page, /대한통운 파일 만들기 \(2건\)/);
});

test('카드에서 빈칸만 채우면 다른 칸과 그 칸의 확인 표시는 그대로다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order({ recipient_name: '', address: '', flags: ['check_items'] })]) });
  let card = cardOf(await shop.page(), '갈치 2');
  const fill = (card.split('class="form fillin">')[1] || '').split('</form>')[0];
  assert.deepEqual([...fill.matchAll(/ name="([a-zA-Z]+)"/g)].map((m) => m[1]), ['only', 'st', 'name', 'address'], '빈 칸만 차례로 나온다');
  await shop.browser.post('/orders/1/edit', { only: 'blank', name: '김영희', address: '서울시 가나구 다라로 12 301호' });
  const row = (await orderRows(shop))[0].data;
  assert.deepEqual([row.name, row.address, row.items], ['김영희', '서울시 가나구 다라로 12 301호', '갈치 2']);
  assert.ok(row.marks.includes('check_items'), '보지 않은 품목의 표시는 남는다');
  card = cardOf(await shop.page(), '갈치 2');
  assert.ok(card.includes('품목 확인 필요') && !card.includes('fillin'));
  // 뺀 줄에는 빈칸이 있어도 채우는 칸이 없다 (되살린 뒤에 채운다)
  const gone = await shopWith([A], { [keyA]: answer([order({ recipient_name: '', address: '' })]) });
  assert.ok(cardOf(await gone.page(), '갈치 2').includes('fillin'));
  await gone.browser.post('/orders/1/drop');
  const dropped = await gone.page();
  assert.ok(dropped.includes('갈치 2') && dropped.includes('되살리기'), '뺀 줄은 접힌 칸에 보인다');
  assert.equal(dropped.includes('fillin'), false);
});

test('빨간 확인 표시가 남은 주문은 눌러서 확인해야 나간다. 가게 설정으로 끌 수 있다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order({ flags: ['addr_unclear', 'check_items'] })]) });
  let page = await shop.page();
  let card = cardOf(page, '김영희');
  assert.ok(card.includes('주소 확인 필요') && card.includes('주소가 맞아요') && card.includes('품목 확인 필요'));
  assert.ok(page.includes('확인할 표시가 남은 주문 1건'));
  // 표시 하나를 눌러 확인한다
  assert.equal((await shop.browser.post('/orders/1/ok', { mark: 'addr_unclear' })).headers.get('Location'), '/orders#r1');
  card = cardOf(await shop.page(), '김영희');
  assert.equal(card.includes('주소 확인 필요'), false);
  assert.ok(card.includes('품목 확인 필요'));
  // 품목을 고치면 품목 표시가 사라진다. 고치지 않은 칸의 표시는 남는다.
  await shop.browser.post('/orders/1/edit', { items: '갈치 3', name: '김영희', address: '서울시 가나구 다라로 12 301호' });
  page = await shop.page();
  assert.equal(cardOf(page, '김영희').includes('품목 확인 필요'), false);
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);

  // 가게 설정에서 막기를 끄면 표시가 남아도 나간다 (지금 판과 같은 동작)
  const loose = await shopWith([A], { [keyA]: answer([order({ flags: ['addr_unclear'] })]) });
  await loose.admin.post(`/admin/shops/${loose.id}/config`, { model: 'claude-haiku-5-5', products: '', keep_days: '7', book_days: '365' });
  assert.match(await loose.page(), /대한통운 파일 만들기 \(1건\)/);
  assert.equal((await loose.close()).headers.get('Location'), '/orders/done/1?new=1');
});

test('이미 받아 둔 주문과 겹치면 말없이 지우지 않고 표시해서 마감을 막는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  // 사장이 같은 주문을 손으로 한 번 더 넣었다
  await shop.browser.post('/orders/new', { items: '갈치 2', name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12 301호' });
  let page = await shop.page();
  const card = cardOf(page, '이미 받아 둔 주문일 수 있음');
  assert.ok(card.includes('다른 주문이에요') && card.includes('비슷한 주문 보기'));
  assert.ok(page.includes('같은 주문일 수 있는 주문 1건'));
  // 같은 주문이면 뺀다
  await shop.browser.post('/orders/2/drop');
  page = await shop.page();
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);
  assert.ok(section(page, 'dropped').includes('뺀 주문 1건'));
});

/* ---------- 고치기, 보류, 빼기, 되살리기 ---------- */

test('고치는 화면에는 손님 문자와 지금 값이 같이 보이고, 바꾼 칸만 바뀐다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order({ flags: ['addr_unclear'], reason: '주소가 짧아 보임' })]) });
  const form = await text(await shop.browser.get('/orders/1/edit'));
  assert.ok(form.includes(A.Body), '손님 문자 원문');
  assert.ok(form.includes('value="김영희"') && form.includes('>갈치 2</textarea>') && form.includes('value="010-0000-0101"'));
  assert.ok(form.includes('주소 확인 필요') && form.includes('읽은 방법: 주소가 짧아 보임'));
  // 이름만 바꿔 저장한다. 화면은 모든 칸을 같이 보낸다.
  await shop.browser.post('/orders/1/edit', { items: '갈치 2', boxes: '2', name: '김영자', phone: '010-0000-0101', address: '서울시 가나구 다라로 12 301호', shipDate: '' });
  const [row] = await orderRows(shop);
  assert.deepEqual([row.data.name, row.data.boxes, row.data.items], ['김영자', 2, '갈치 2']);
  assert.ok(row.data.marks.includes('addr_unclear'), '고치지 않은 주소의 표시가 사라졌다');
  assert.ok(row.data.marks.includes('phone_from_sender'), '고치지 않은 번호의 표시가 사라졌다');
  assert.equal(row.data.touched, true);
  // 사람이 고친 줄은 같은 문자를 다시 읽어도 바뀌지 않는다
  await shop.hook({ MessageId: 'a2', From: A.From, Body: '감사합니다' });
  aiBy({ [keyA]: answer([order()]) });
  await shop.browser.post('/orders/read');
  const after = await orderRows(shop);
  assert.equal(after.length, 1, '고친 주문이 두 벌이 됐다');
  assert.equal(after[0].data.name, '김영자');
});

test('보류한 주문은 이번 파일에서 빠지고 다음에 다시 나온다. 뺀 주문은 되살릴 수 있다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: answer([orderB]) });
  const idA = (await orderRows(shop)).find((r) => r.data.name === '김영희').id;
  const idB = (await orderRows(shop)).find((r) => r.data.name === '박철수').id;
  await shop.browser.post(`/orders/${idA}/hold`);
  await shop.browser.post(`/orders/${idB}/drop`);
  let page = await shop.page();
  assert.ok(section(page, 'held').includes('김영희') && section(page, 'held').includes('날짜 없이 보류했어요'));
  assert.ok(section(page, 'dropped').includes('박철수'));
  assert.match(page, /오늘 보낼 주문 0건/);
  // 잘못 뺐으면 되살린다
  await shop.browser.post(`/orders/${idB}/restore`);
  page = await shop.page();
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);
  assert.equal((await shop.close()).headers.get('Location'), '/orders/done/1?new=1');
  assert.deepEqual(JSON.parse((await exportsOf(shop))[0].lines).map((l) => l[1]), ['박철수']);
  // 보류한 주문은 마감 뒤에 오늘 보낼 주문으로 다시 나온다
  page = await shop.page();
  const card = cardOf(page, '김영희');
  assert.ok(section(page, 'today').includes('김영희') && card.includes('미리 받아 둔 주문'));
  assert.equal((await shop.close()).headers.get('Location'), '/orders/done/2?new=1');
  assert.deepEqual(JSON.parse((await exportsOf(shop))[1].lines).map((l) => l[1]), ['김영희']);
});

test('출고일이 뒤인 주문은 맡아 두고, 오늘 보내기를 누르면 오늘 나간다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order({ ship_date: '2099-01-05', ship_note: '1월 6일 도착' })]), [keyB]: answer([orderB]) });
  let page = await shop.page();
  const held = section(page, 'held');
  assert.ok(held.includes('김영희') && held.includes('출고일 1월 5일') && held.includes('손님 말: 1월 6일 도착'));
  assert.match(page, /대한통운 파일 만들기 \(1건\)/);
  const id = (await orderRows(shop)).find((r) => r.data.name === '김영희').id;
  await shop.browser.post(`/orders/${id}/today`);
  page = await shop.page();
  assert.match(page, /대한통운 파일 만들기 \(2건\)/);
  // 고치는 화면에서 출고일을 뒤로 넣으면 다시 맡아 둔다
  await shop.browser.post(`/orders/${id}/edit`, { shipDate: '2099-02-01' });
  assert.ok(section(await shop.page(), 'held').includes('출고일 2월 1일'));
  // 날짜 모양이 아닌 값은 받지 않는다
  await shop.browser.post(`/orders/${id}/edit`, { shipDate: '내일' });
  assert.equal((await orderRows(shop)).find((r) => r.id === id).data.shipDate, '2099-02-01');
});

test('주문 직접 넣기: 손님 문자를 보면서 넣으면 그 손님의 주문으로 이어진다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([]) });
  let page = await shop.page();
  // 링크에는 화면을 만들 때의 읽기 번호가 실린다 (12-14 다섯 번째 검증)
  assert.ok(section(page, 'noorder').includes(`href="/orders/new?from=${keyA}&amp;at=`));
  const form = await text(await shop.browser.get(`/orders/new?from=${keyA}`));
  assert.ok(form.includes(A.Body) && form.includes(`name="key" value="${keyA}"`) && form.includes('value="010-0000-0101"'));
  // 아무것도 안 적으면 넣지 않는다
  assert.equal((await shop.browser.post('/orders/new', { key: keyA, phone: '010-0000-0101' })).headers.get('Location'), '/orders?n=empty');
  const res = await shop.browser.post('/orders/new', { key: keyA, items: '갈치 2', name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12 301호', boxes: '1', shipDate: '' });
  assert.equal(res.headers.get('Location'), '/orders?n=added#r1');
  const [row] = await orderRows(shop);
  assert.deepEqual([row.data.source, row.data.threadKey, row.data.custKey], ['manual', keyA, keyA]);
  page = await shop.page();
  assert.equal(page.includes('주문이 없다고 읽은 문자'), false, '주문을 넣은 손님은 주문 없는 문자에서 빠진다');
  assert.ok(cardOf(page, '김영희').includes(A.Body));
  await shop.close();
  assert.equal(JSON.parse((await exportsOf(shop))[0].stats).manualRows, 1);
  // 내보낸 주소는 단골 주소록에 남는다
  const book = await server.rawDb.prepare('SELECT * FROM book WHERE shop_id = ?').bind(shop.id).all();
  assert.deepEqual(book.results.map((b) => [b.cust_key, JSON.parse(b.entries)[0].address]), [[keyA, '서울시 가나구 다라로 12 301호']]);
});

test('단골이 품목만 보내면 지난번 주소를 채워 두고 표시한다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  await shop.close();
  // 다음 문자: 주소 없이 품목만
  await shop.hook({ MessageId: 'a2', From: A.From, Body: '전복 2키로 보내주세요' });
  aiBy({ [keyA]: answer([order({ recipient_name: '', address: '', items: '전복 2' })]) });
  await shop.browser.post('/orders/read');
  const card = cardOf(await shop.page(), '전복 2');
  assert.ok(card.includes('서울시 가나구 다라로 12 301호') && card.includes('김영희') && card.includes('지난번 주소'));
});

/* ---------- 읽기가 안 될 때 ---------- */

test('AI 키가 없거나 틀리면 문자를 읽지 못한 것으로 굳히지 않는다. 사장은 직접 보고 넘길 수 있다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook(A);
  const fake = server.env.AI_CALL;
  try {
    // 키가 없다
    server.env.AI_CALL = null;
    let res = await shop.browser.post('/orders/read');
    assert.equal(res.headers.get('Location'), '/orders?n=nokey#first');
    let page = await text(await shop.browser.get('/orders?n=nokey'));
    assert.match(page, /서버에 AI 키가 없어 문자를 읽을 수 없어요/);
    assert.ok(section(page, 'first').includes(A.Body), '키가 없어도 문자 원문은 보인다');
    server.env.AI_CALL = fake;
    // 키가 틀렸다
    aiBy({ [keyA]: Object.assign(new Error('API 키가 맞지 않아요.'), { code: 'auth' }) });
    res = await shop.browser.post('/orders/read');
    assert.equal(res.headers.get('Location'), '/orders?n=badkey#first');
    const reads = await server.rawDb.prepare('SELECT * FROM reads WHERE shop_id = ?').bind(shop.id).all();
    assert.equal(reads.results.length, 0, '키 문제를 문자의 실패로 적었다');
    // 그래도 마감은 막혀 있다 (안 읽은 문자가 있다)
    page = await text(await shop.browser.get('/orders'));
    assert.ok(page.includes('아직 안 읽은 새 문자 1명'));
    // 사장이 직접 보고 주문을 넣은 뒤 넘기면 나간다
    await shop.browser.post('/orders/new', { key: keyA, items: '갈치 2', name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12 301호' });
    await shop.pressThread('skip', keyA);
    page = await text(await shop.browser.get('/orders'));
    assert.match(page, /대한통운 파일 만들기 \(1건\)/);
  } finally {
    server.env.AI_CALL = fake;
  }
});

test('예약 실행이 새 문자를 미리 읽어 둔다. 계속 실패하는 문자는 세 번까지만 다시 묻는다', opts, async () => {
  // 앞의 시험들이 만든 가게는 예약 실행에서 빼 둔다 (이 가게의 읽기만 세려고)
  await server.rawDb.prepare('DELETE FROM messages').run();
  const shop = await server.makeShop();
  await shop.hook(A);
  await shop.hook(B);
  server.outHandler = async () => Response.json({ data: [] });
  aiBy({ [keyA]: answer([order()]), [keyB]: new Error('거절') });
  const start = Date.now();
  await tick(server.env, start);
  // 사장이 누르지 않았는데 미리보기가 정리돼 있다
  let page = await text(await shop.browser.get('/orders'));
  assert.ok(cardOf(page, '김영희').includes('갈치 2'));
  assert.ok(section(page, 'first').includes('이 손님의 문자를 읽지 못했어요'));
  // 10분마다 여러 번 돌아도 실패한 손님은 세 번까지만 묻는다. 읽은 손님은 다시 묻지 않는다.
  for (let i = 1; i <= 8; i++) await tick(server.env, start + i * 25 * 60000);
  const asked = server.aiCalls.map((c) => c.key);
  assert.equal(asked.filter((k) => k === keyA).length, 1);
  assert.equal(asked.filter((k) => k === keyB).length, 3);
  // 사장이 화면에서 누르면 다시 읽는다
  aiBy({ [keyB]: answer([orderB]) });
  await shop.browser.post('/orders/read');
  page = await text(await shop.browser.get('/orders'));
  assert.match(page, /대한통운 파일 만들기 \(2건\)/);
});

/* ---------- 벽과 지킴 ---------- */

test('다른 가게의 주문은 보이지 않고, 고치거나 내려받을 수 없다', opts, async () => {
  const mine = await shopWith([A], { [keyA]: answer([order()]) });
  const other = await shopWith([{ ...B, MessageId: 'b9' }], { [keyB]: answer([orderB]) });
  await mine.close();
  // 다른 가게의 화면에 우리 손님이 없다
  const page = await other.page();
  assert.equal(page.includes('김영희') || page.includes(A.Body) || page.includes('010-0000-0101'), false);
  // 줄 번호가 같아도(둘 다 1번) 자기 가게의 줄만 건드린다
  await other.browser.post('/orders/1/edit', { name: '바뀐이름' });
  assert.equal((await orderRows(mine))[0].data.name, '김영희');
  assert.equal((await orderRows(other))[0].data.name, '바뀐이름');
  // 다른 가게의 파일과 결과 화면은 없는 주소다
  assert.equal((await other.browser.get('/orders/file/1')).status, 404);
  assert.equal((await other.browser.get('/orders/done/1')).status, 404);
  // 다른 가게 손님의 문자를 보며 주문을 넣으려 해도 문자가 보이지 않는다
  const form = await text(await other.browser.get(`/orders/new?from=${keyA}`));
  assert.equal(form.includes(A.Body), false);
});

test('로그인하지 않았거나 다른 사이트에서 보낸 요청은 받지 않는다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order()]) });
  const form = closeForm(await shop.page());
  const stranger = server.browser();
  assert.equal((await stranger.get('/orders')).status, 303);
  assert.equal((await stranger.get('/orders/file/1')).status, 303);
  assert.equal((await stranger.post('/orders/close', form)).status, 401);
  // 로그인한 브라우저라도 다른 사이트의 화면에서 보낸 요청은 받지 않는다
  assert.equal((await shop.browser.post('/orders/close', form, 'https://evil.test')).status, 403);
  assert.equal((await shop.browser.post('/orders/1/drop', {}, ORIGIN, 'cross-site')).status, 403);
  assert.equal((await exportsOf(shop)).length, 0);
  assert.equal((await orderRows(shop))[0].status, 'today');
});

test('손님 글과 AI가 적은 글에 섞인 코드는 글자로만 보인다', opts, async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const shop = await shopWith([{ ...A, Body: `${evil} 주문` }], { [keyA]: answer([order({ recipient_name: `${evil}이름`, address: `서울시 가나구 다라로 12 ${evil}`, items: `갈치 2 ${evil}`, reason: evil, ship_note: evil, nickname: evil })], { attention: evil, summary: evil }) });
  const pages = [await shop.page(), await text(await shop.browser.get('/orders/1/edit'))];
  await shop.browser.post('/orders/1/ok', { mark: 'check_date' });
  await shop.close();
  pages.push(await text(await shop.browser.get('/orders/done/1')), await shop.page());
  for (const page of pages) {
    assert.equal(page.includes('<img src=x'), false);
    assert.ok(page.includes('&lt;img src=x onerror=alert(1)&gt;'));
  }
  // 화면에 끼워 넣은 코드가 없고, 우리 서버의 파일만 불러오게 돼 있다
  const res = await shop.browser.get('/orders');
  assert.match(res.headers.get('Content-Security-Policy'), /script-src 'self'/);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(/<script(?![^>]*src="\/app\.js")/.test(pages[0]), false);
  assert.equal(/\son[a-z]+="/.test(pages[0]), false);
});

test('보낼 주문이 없는 날에도 문자를 정리할 수 있다. 빈 파일은 만들지 않는다', opts, async () => {
  const shop = await shopWith([{ MessageId: 'q2', From: '+821000000104', Body: '입금했습니다' }], {});
  const page = await shop.page();
  assert.match(page, /보낼 주문 없이 문자만 정리하기/);
  // 그냥 마감을 누른 것으로는 아무 일도 없다
  assert.equal((await shop.browser.post('/orders/close', closeForm(page))).headers.get('Location'), '/orders?b=nothing#close');
  assert.equal((await shop.close({ empty: '1' })).headers.get('Location'), '/orders/done/1?new=1');
  assert.match(await text(await shop.browser.get('/orders/done/1')), /보낼 주문 없이 문자만 정리했어요/);
  assert.equal((await shop.browser.get('/orders/file/1')).status, 410);
  assert.deepEqual((await shop.stored()).map((m) => m.settled), [1]);
});
