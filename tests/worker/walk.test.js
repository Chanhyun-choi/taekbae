// 처음 보는 사람에게 써 보게 한 뒤(12-14) 찾은 것들의 시험.
// 직접 넣은 뒤에도 "읽지 못했어요"만 남던 것, 꼭 봐야 할 문자가 파일을 만들면 사라지던 것,
// 확인 표시에 까닭이 없던 것, 표시를 누른 뒤 화면이 엉뚱한 곳으로 가던 것을 지킨다.
// AI는 가짜가 답한다. 진짜 AI에는 닿지 않는다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { dayOf } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

/* ---------- 시험 도구 ---------- */

const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
function aiBy(map) {
  server.aiCalls.length = 0;
  server.ai = async (payload, thread) => {
    const a = map[thread.key];
    if (a instanceof Error) throw a;
    return a || answer([]);
  };
}
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const cardOf = (page, text) => cards(page).find((c) => c.includes(text)) || '';
const section = (page, id) => (page.split(`id="${id}"`)[1] || '').split(/<section|<details class="fold"/)[0];
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
const text = async (res) => res.text();
// 오늘(한국 날짜) 안의 시각. 자정 바로 뒤에 돌려도 어제로 넘어가지 않게 한다.
const todayStart = () => Date.parse(`${dayOf(Date.now())}T00:00:00+09:00`);
const at = (secAgo) => new Date(Math.max(todayStart(), Date.now() - secAgo * 1000)).toISOString();

async function shopWith(messages, answers) {
  const shop = await server.makeShop();
  for (const m of messages) await shop.hook(m);
  aiBy(answers);
  assert.equal((await shop.browser.post('/orders/read')).status, 303);
  shop.page = async () => text(await shop.browser.get('/orders'));
  shop.close = async () => shop.browser.post('/orders/close', closeForm(await shop.page()));
  return shop;
}
const A = { MessageId: 'wa1', From: '+821000000101', Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' };
const B = { MessageId: 'wb1', From: '+821000000102', Body: '전복 1키로 박철수 부산시 마바구 사아로 7' };
const Q = { MessageId: 'wq1', From: '+821000000103', Body: '어제 받은 꽃게가 녹아서 왔어요 전화 주세요' };
const keyA = '01000000101', keyB = '01000000102', keyQ = '01000000103';

/* ---------- 읽지 못한 문자를 보면서 직접 넣기 ---------- */

test('읽지 못한 문자를 보면서 주문을 넣으면, 그 문자 카드가 넣은 주문을 알려 주고 "다 넣었어요"를 눌러야 풀린다', opts, async () => {
  const shop = await shopWith([A, B], { [keyA]: answer([order()]), [keyB]: new Error('AI가 이 문자를 읽지 않겠다고 했어요.') });
  let page = await shop.page();
  let card = cardOf(section(page, 'first'), B.Body);
  // 무엇을 하면 되는지 먼저 알려 주고, 읽지 못한 까닭은 따로 작게 적는다
  assert.ok(card.includes('이 손님의 문자를 읽지 못했어요. 문자를 보고, 주문이 있으면 직접 넣어 주세요.'));
  assert.ok(card.includes('읽지 못한 까닭: AI가 이 문자를 읽지 않겠다고 했어요.'));
  assert.ok(card.includes('주문이 없는 문자예요') && card.includes('다시 읽기'));
  assert.ok(page.includes(`id="t${keyB}"`));

  // 문자를 보면서 주문을 넣는다. 넣은 뒤에는 그 문자 카드로 돌아온다 (줄이 생긴 것과 남은 일을 같이 보게)
  const res = await shop.browser.post('/orders/new', { key: keyB, items: '전복 1', name: '박철수', phone: '010-0000-0102', address: '부산시 마바구 사아로 7', boxes: '1' });
  assert.equal(res.headers.get('Location'), `/orders?n=addedopen#t${keyB}`);
  page = await shop.page();
  card = cardOf(section(page, 'first'), B.Body);
  assert.ok(card.includes('이 문자를 보고 넣은 주문이 1건 있어요'), '직접 넣은 뒤에도 "읽지 못했어요"만 남으면 안 된다');
  assert.equal(card.includes('읽지 못했어요'), false);
  assert.ok(card.includes('다 넣었어요') && card.includes('주문 하나 더 넣기'));
  // 손으로 넣은 뒤에 다시 읽히면 같은 주문이 두 번 생긴다. 그래서 다시 읽기 단추는 거둔다.
  assert.equal(card.includes('다시 읽기'), false);
  // 사람이 다 넣었다고 하기 전에는 파일이 막혀 있다 (그 문자에 주문이 더 있을 수 있다)
  assert.equal(page.includes('name="seen"'), false);
  assert.ok(page.includes('읽지 못한 문자 1명'));

  // 다 넣었어요
  assert.equal((await shop.pressThread('skip', keyB)).headers.get('Location'), '/orders?n=skipped');
  page = await shop.page();
  assert.equal(section(page, 'first').includes(B.Body), false);
  assert.equal(page.includes('주문이 없다고 읽은 문자'), false, '주문을 넣은 문자는 주문 없는 문자로 가지 않는다');
  assert.match(page, /대한통운 파일 만들기 \(2건\)/);
});

test('보고 넣은 주문을 빼면 그 문자는 다시 읽지 못한 문자로 보인다 (넣은 주문이 있다고 잘못 알리지 않는다)', opts, async () => {
  const shop = await shopWith([B], { [keyB]: new Error('거절') });
  await shop.browser.post('/orders/new', { key: keyB, items: '전복 1', name: '박철수', phone: '010-0000-0102', address: '부산시 마바구 사아로 7' });
  assert.ok(cardOf(section(await shop.page(), 'first'), B.Body).includes('넣은 주문이 1건 있어요'));
  await shop.browser.post('/orders/1/drop');
  const card = cardOf(section(await shop.page(), 'first'), B.Body);
  assert.ok(card.includes('이 손님의 문자를 읽지 못했어요') && card.includes('다시 읽기'));
});

test('아직 안 읽은 문자를 보면서 넣어도 같다. "다 넣었어요"를 누르면 AI에게 묻지 않고 정리된다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook(B);
  aiBy({});
  const page = async () => text(await shop.browser.get('/orders'));
  assert.ok(cardOf(section(await page(), 'first'), B.Body).includes('주문이 없는 문자예요'));
  const res = await shop.browser.post('/orders/new', { key: keyB, items: '전복 1', name: '박철수', phone: '010-0000-0102', address: '부산시 마바구 사아로 7' });
  assert.equal(res.headers.get('Location'), `/orders?n=addedopen#t${keyB}`);
  const card = cardOf(section(await page(), 'first'), B.Body);
  assert.ok(card.includes('이 문자를 보고 넣은 주문이 1건 있어요') && card.includes('다 넣었어요'));
  assert.equal((await shop.pressThread('skip', keyB)).headers.get('Location'), '/orders?n=skipped');
  assert.match(await page(), /대한통운 파일 만들기 \(1건\)/);
  assert.equal(server.aiCalls.length, 0);
});

test('이미 읽힌 손님의 문자를 보면서 넣은 주문은 그 줄로 돌아온다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([]) });
  const res = await shop.browser.post('/orders/new', { key: keyA, items: '갈치 2', name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12 301호' });
  assert.equal(res.headers.get('Location'), '/orders?n=added#r1');
});

/* ---------- 꼭 봐야 할 문자 ---------- */

test('꼭 봐야 할 문자는 "봤어요"를 누를 때까지 남는다. 파일을 만든 뒤에도 남는다', opts, async () => {
  const shop = await shopWith([A, Q], { [keyA]: answer([order()]), [keyQ]: answer([], { attention: '받은 꽃게가 녹았다고 해요' }) });
  let page = await shop.page();
  assert.ok(cardOf(section(page, 'first'), Q.Body).includes('꼭 봐 주세요: 받은 꽃게가 녹았다고 해요'));
  assert.ok(cardOf(section(page, 'first'), Q.Body).includes('action="/orders/thread/seen"'), '봤어요 단추가 있다');
  // 파일 만들기 칸에서도 한 번 더 알린다. 파일을 막지는 않는다.
  assert.ok(section(page, 'close').includes('사장님이 봐야 할 문자 1건'));
  assert.equal((await shop.close()).headers.get('Location'), '/orders/done/1?new=1');

  // 파일을 만든 뒤에도 그대로 있다 (지난 문자로 보인다)
  page = await shop.page();
  let card = cardOf(section(page, 'first'), Q.Body);
  assert.ok(card.includes('꼭 봐 주세요: 받은 꽃게가 녹았다고 해요'), '파일을 만들었다고 답이 필요한 문자가 사라지면 안 된다');
  assert.ok(card.includes('지난 문자') && card.includes('href="sms:01000000103"'));
  assert.ok(card.includes('action="/orders/thread/seen"'), '파일을 만든 뒤에도 봤어요 단추가 있다');
  assert.match(page, /먼저 볼 것 <b>1<\/b>/);

  // 다른 가게가 같은 번호로 눌러도 이 가게의 알림은 그대로다
  const other = await shopWith([{ ...A, MessageId: 'wa9' }], { [keyA]: answer([order()]) });
  assert.equal((await other.pressThread('seen', keyQ)).headers.get('Location'), '/orders?n=gone');
  assert.ok((await shop.page()).includes('꼭 봐 주세요'));

  // 봤어요
  assert.equal((await shop.pressThread('seen', keyQ)).headers.get('Location'), '/orders?n=seen');
  page = await shop.page();
  assert.equal(page.includes('꼭 봐 주세요'), false);
  assert.equal(page.includes('먼저 볼 것'), false);
  // 문자 원문은 문자함에 그대로 남아 있다
  assert.ok((await text(await shop.browser.get('/'))).includes(Q.Body));
});

test('꼭 봐야 할 문자의 손님이 새 문자를 보내면 옛 알림은 거두고 새로 읽는다', opts, async () => {
  const shop = await shopWith([Q], { [keyQ]: answer([], { attention: '받은 꽃게가 녹았다고 해요' }) });
  await shop.hook({ MessageId: 'wq2', From: Q.From, Body: '아까 문자는 잘못 보냈어요 죄송합니다' });
  let page = await shop.page();
  assert.equal(page.includes('꼭 봐 주세요'), false, '읽은 뒤에 문자가 더 왔으면 그 알림은 지금 문자와 맞지 않는다');
  assert.ok(page.includes('아직 안 읽은 새 문자가 손님 1명'));
  aiBy({ [keyQ]: answer([], { summary: '잘못 보낸 문자라고 함' }) });
  await shop.browser.post('/orders/read');
  page = await shop.page();
  assert.equal(page.includes('꼭 봐 주세요'), false);
  assert.ok(section(page, 'noorder').includes('아까 문자는 잘못 보냈어요'));
});

test('파일을 만들기 전에 "봤어요"를 누른 문자는 주문이 없다고 읽은 문자로 내려간다 (원문은 계속 보인다)', opts, async () => {
  const shop = await shopWith([Q], { [keyQ]: answer([], { attention: '받은 꽃게가 녹았다고 해요' }) });
  assert.equal((await shop.pressThread('seen', keyQ)).headers.get('Location'), '/orders?n=seen');
  const page = await shop.page();
  assert.equal(page.includes('꼭 봐 주세요'), false);
  assert.ok(section(page, 'noorder').includes(Q.Body));
  // 파일 만들기 칸은 주문이 없다고 읽은 문자를 한 번 보라고 알린다
  assert.ok(section(page, 'close').includes('주문이 없다고 읽은 문자'));
  // 알릴 것이 없는 문자에 눌러도 아무 일도 없다
  assert.equal((await shop.pressThread('seen', keyQ)).headers.get('Location'), '/orders?n=gone');
});

/* ---------- 확인 표시의 까닭 ---------- */

test('나뉘어 온 자리가 주소 안에 있으면 그 자리를 보여 준다. 사람이 확인하면 설명도 거둔다', opts, async () => {
  const shop = await server.makeShop();
  const first = '안녕하세요 전복 2박스 주문합니다 받는사람 한지수 010-0000-0051 주소는 가나시 다라구 마바로 12';
  const second = '3번길 45 하늘아파트 301호입니다';
  await shop.hook({ MessageId: 'ws1', Body: first, From: '+821000000051', Timestamp: at(60) });
  await shop.hook({ MessageId: 'ws2', Body: second, From: '+821000000051', Timestamp: at(59) });
  aiBy({ '01000000051': answer([order({ recipient_name: '한지수', recipient_phone: '010-0000-0051', address: '가나시 다라구 마바로 123번길 45 하늘아파트 301호', items: '전복 2', reason: '긴 문자 한 통으로 읽음' })]) });
  await shop.browser.post('/orders/read');
  let card = cardOf(await text(await shop.browser.get('/orders')), '한지수');
  assert.ok(card.includes('주소 확인 필요') && card.includes('주소가 맞아요'));
  // 어디를 봐야 하는지: 나뉜 자리의 앞뒤 글자를 보여 준다
  assert.ok(card.includes('나뉜 자리가 주소 안에 있어요'), '주소 확인 표시의 까닭이 적혀 있지 않다');
  assert.match(card, /마바로 12(&quot;|") 다음이 (&quot;|")3번길 45 하늘아…/, '나뉜 자리의 앞 글과 뒤 글을 차례로 보여 준다');
  assert.ok(card.includes('읽은 방법: 긴 문자 한 통으로 읽음'));
  // 맞다고 확인하면 표시도, 까닭도, 읽은 방법도 거둔다 (아직 덜 된 줄처럼 보이지 않게)
  await shop.browser.post('/orders/1/ok', { mark: 'addr_unclear' });
  card = cardOf(await text(await shop.browser.get('/orders')), '한지수');
  assert.equal(card.includes('주소 확인 필요'), false);
  assert.equal(card.includes('나뉜 자리가 주소 안에 있어요'), false);
  assert.equal(card.includes('읽은 방법'), false);
});

test('프로그램이 붙인 출고일 표시에는 까닭이 적힌다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order({ ship_date: '2020-01-03', ship_note: '금요일에 받게' })]) });
  const card = cardOf(await shop.page(), '김영희');
  assert.ok(card.includes('출고일 확인 필요') && card.includes('출고일이 이미 지난 날이에요'));
  // 일요일 출고 (2099-02-01은 일요일이다)
  const sun = await shopWith([A], { [keyA]: answer([order({ ship_date: '2099-02-01' })]) });
  assert.ok(cardOf(await sun.page(), '김영희').includes('출고일이 일요일이에요'));
  // 표시가 없는 줄에는 까닭도 없다
  const plain = await shopWith([A], { [keyA]: answer([order()]) });
  assert.equal(/출고일이|나뉜 자리|주소가 짧거나/.test(cardOf(await plain.page(), '김영희')), false);
});

/* ---------- 표시를 누른 뒤 가는 곳 ---------- */

test('확인할 주문이 더 남아 있으면 표시를 누른 뒤 확인할 주문으로 돌아온다. 다 끝나면 그 줄로 간다', opts, async () => {
  const C = { MessageId: 'wc1', From: '+821000000105', Body: '대하 1 최가을 대전시 가나구 다라로 9' };
  const shop = await shopWith([A, B, C], {
    [keyA]: answer([order({ flags: ['check_items'] })]),
    [keyB]: answer([order({ recipient_name: '박철수', address: '부산시 마바구 사아로 7', items: '전복 1', flags: ['addr_unclear', 'check_items'], reason: '주소와 수량이 분명하지 않음' })]),
    '01000000105': answer([order({ recipient_name: '최가을', address: '대전시 가나구 다라로 9', items: '대하 1' })]),
  });
  const page = await shop.page();
  assert.ok(section(page, 'fix').includes("맞으면 표시 옆의 '맞아요' 단추를"), '무엇을 누르면 되는지 적혀 있다');
  const idOf = (name) => Number(cardOf(page, name).match(/id="r(\d+)"/)[1]);
  const idA = idOf('김영희'), idB = idOf('박철수'), idC = idOf('최가을');
  // 표시가 없던 줄을 고쳤을 때는 확인할 주문이 남아 있어도 그 줄로 돌아온다
  assert.equal((await shop.browser.post(`/orders/${idC}/edit`, { boxes: '2' })).headers.get('Location'), `/orders?n=saved#r${idC}`);
  // 줄에 표시가 아직 남았으면 그 줄에 머문다. 사람이 손댔어도 표시가 남은 동안은 읽은 방법을 계속 보여 준다.
  assert.equal((await shop.browser.post(`/orders/${idB}/ok`, { mark: 'addr_unclear' })).headers.get('Location'), `/orders#r${idB}`);
  assert.ok(cardOf(await shop.page(), '박철수').includes('읽은 방법: 주소와 수량이 분명하지 않음'));
  // 이 줄은 끝났고 확인할 주문이 더 있으면 확인할 주문으로 간다
  assert.equal((await shop.browser.post(`/orders/${idB}/ok`, { mark: 'check_items' })).headers.get('Location'), '/orders#fix');
  assert.equal(cardOf(await shop.page(), '박철수').includes('읽은 방법'), false);
  // 마지막 줄까지 끝나면 그 줄을 보여 준다
  assert.equal((await shop.browser.post(`/orders/${idA}/ok`, { mark: 'check_items' })).headers.get('Location'), `/orders#r${idA}`);
  assert.match(await shop.page(), /대한통운 파일 만들기 \(3건\)/);
});

/* ---------- 줄과 결과 화면의 글 ---------- */

test('박스수량이 어디에 들어가는 값인지 적혀 있고, 결과 표는 폰에서 칸 이름과 같이 보인다', opts, async () => {
  const shop = await shopWith([A], { [keyA]: answer([order({ box_count: 2 })]) });
  const page = await shop.page();
  assert.ok(cardOf(page, '김영희').includes('박스수량 2'));
  const form = await text(await shop.browser.get('/orders/1/edit'));
  assert.ok(form.includes('엑셀의 박스수량 칸') && form.includes('placeholder="예: 갈치 2, 대하 1"'));
  await shop.close();
  const done = await text(await shop.browser.get('/orders/done/1'));
  assert.ok(done.includes('<td data-th="받는분성명">김영희</td>') && done.includes('<td data-th="박스수량">2</td>'));
});

/* ---------- 문자함 ---------- */

test('문자함: 이어 붙인 문자가 있으면 건수 옆에 알리고, 지난 문자 알림은 오늘 화면에 오늘 문자만 보인다고 말해 준다', opts, async () => {
  const shop = await server.makeShop();
  const first = '안녕하세요 전복 2박스 주문합니다 받는사람 한지수 010-0000-0051 주소는 가나시 다라구 마바로 12';
  await shop.hook({ Body: first, From: '+821000000051', Timestamp: at(60) });
  await shop.hook({ Body: '3번길 45 하늘아파트 301호입니다', From: '+821000000051', Timestamp: at(59) });
  await shop.hook({ Body: '입금했습니다', From: '+821000000052', Timestamp: at(30) });
  let page = await text(await shop.browser.get('/'));
  assert.match(page, /받은 문자 3건 \(길어서 나뉘어 온 문자는 이어 붙여서 2통으로 보여요\)/);
  assert.ok(page.includes('빠진 문자가 없는지 통신 업체와 맞춰 본 때: 아직 맞춰 보지 않았어요'));
  // 붙여 넣은 글은 받은 문자가 아니다. 글이 하나 들어와도 이어 붙인 알림의 통 수는 그대로다.
  aiBy({});
  await shop.browser.post('/orders/paste', { text: '카톡 주문: 대하 1키로 최가을 대전시 가나구 다라로 9' });
  assert.match(await text(await shop.browser.get('/')), /받은 문자 3건 \(길어서 나뉘어 온 문자는 이어 붙여서 2통으로 보여요\)/);
  // 이어 붙인 문자가 없으면 건수만 적는다
  const plain = await server.makeShop();
  await plain.hook({ Body: '입금했습니다', Timestamp: at(30) });
  assert.match(await text(await plain.browser.get('/')), /받은 문자 1건(?! \()/);
  // 어제 온 문자가 정리 전이면 오늘 화면 맨 위에서 알린다
  const old = await server.makeShop();
  await old.hook({ Body: '어젯밤 주문이에요', Timestamp: new Date(todayStart() - 3 * 3600 * 1000).toISOString() });
  page = await text(await old.browser.get('/'));
  assert.match(page, /아직 정리하지 않은 지난 문자가 1건 있어요\. 이 화면에는 오늘 온 문자만 보여요\./);
  assert.ok(page.includes('주문 정리에서 모아 보기'));
});
