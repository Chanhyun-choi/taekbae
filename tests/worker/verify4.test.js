// 네 번째 검증(12-14, 세 번째 검증을 반영한 수정을 다른 에이전트가 다시 본 것)에서 나온 지적의 서버(화면과 요청) 쪽 시험.
// 화면이 내는 폼을 그대로 눌러서 본다. 지킬 것:
//   같은 주문 세 줄 가운데 한 줄을 빼도 남은 두 줄이 표시 없이 나가지 않는다
//   손으로 넣은 두 주문 가운데 뺀 쪽을 AI가 다시 읽어도 취소된 주문이 나가지 않는다
//   넣는 화면을 연 사이에 AI가 같은 주문을 읽었으면 넣은 주문이 빨간 표시로 막힌다
//   뺀 줄을 되살렸다 다시 빼는 사이에 다시 읽혀도 '뺀 주문과 비슷함'이 돌아온다
//   '다른 주문이에요'는 화면이 보여 준 비슷한 주문과의 짝만 지운다
// AI는 가짜가 답한다. 진짜 AI에는 닿지 않는다. 규칙 쪽 시험은 tests/verify4.test.js에 있다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { tick } from '../../src/worker/jobs.js';
import { blockersOf } from '../../src/worker/orders.js';
import { newShop, receive, readAll } from '../../src/core/shop.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

/* ---------- 시험 도구 ---------- */

const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
// 손님 이름표별로 답을 정해 둔다. 값이 Error면 그 손님의 읽기는 실패한다.
function aiBy(map) {
  server.ai = async (payload, thread) => {
    const a = map[thread.key];
    if (a instanceof Error) throw a;
    return a || answer([]);
  };
}
const text = async (res) => res.text();
const loc = (res) => res.headers.get('Location');
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const rowCard = (page, id) => cards(page).find((c) => c.includes(`id="r${id}"`)) || '';
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
const canClose = (page) => page.includes('action="/orders/close"');
const closeBox = (page) => strip(((page.split('id="close"')[1] || '').split('</section>')[0]));
const fieldsIn = (form) => Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const markFields = (card, mark) => {
  const form = card.split('<form ').find((f) => f.includes('/ok"') && f.includes(`name="mark" value="${mark}"`));
  return form ? fieldsIn(form) : null;
};
// 카드의 '비슷한 주문 보기' 링크가 가리키는 줄 번호들
const twinLinks = (card) => [...card.matchAll(/<a href="#r(\d+)">비슷한 주문 보기/g)].map((m) => Number(m[1]));
const rowsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ id: r.id, status: r.status, exported: r.exported, ...JSON.parse(r.data) }));
const linesOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM exports WHERE shop_id = ? ORDER BY close_no').bind(shop.id).all()).results.map((e) => JSON.parse(e.lines || '[]').map((l) => l[0]));
const marksOf = async (shop) => (await rowsOf(shop)).map((r) => `#${r.id} ${r.source} ${r.status}${r.exported ? ' 내보냄' : ''} [${r.marks}] ${r.items} 짝=${JSON.stringify(r.pairs)}`).join(' / ');

async function shopWith(messages, answers) {
  const shop = await server.makeShop();
  for (const m of messages) await shop.hook(m);
  aiBy(answers);
  assert.equal((await shop.browser.post('/orders/read')).status, 303);
  shop.page = async () => text(await shop.browser.get('/orders'));
  shop.close = async () => { const page = await shop.page(); return canClose(page) ? shop.browser.post('/orders/close', closeForm(page)) : null; };
  // 문자를 보면서 넣는 화면을 열어, 화면이 싣는 숨은 칸(key, sig, readat, tag)을 꺼낸다
  shop.openAdd = async (key) => fieldsIn((await text(await shop.browser.get(`/orders/new?from=${key}`))).split('action="/orders/new"')[1]);
  return shop;
}
const FROM = '+821000000101';
const KEY = '01000000101';
const FISH = (id = 'wa1') => ({ MessageId: id, From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
const full = { name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12, 301호' };
let clock = Date.now();
const later = () => (clock += 25 * 60000);

/* ---------- 같은 주문 세 줄 ---------- */

test('같은 문자가 세 번 와 같은 주문 세 줄로 읽히면, 셋째 줄이 앞의 두 줄을 모두 보여 주고 앞 줄을 빼도 파일이 막힌다', opts, async () => {
  const shop = await shopWith([FISH('wa1'), FISH('wa2'), FISH('wa3')], { [KEY]: answer([order(), order(), order()]) });
  let page = await shop.page();
  assert.equal(canClose(page), false);
  assert.deepEqual(twinLinks(rowCard(page, 3)), [1, 2], '셋째 줄은 비슷한 주문 둘을 모두 보여 준다');
  assert.equal(markFields(rowCard(page, 3), 'maybe_same').twins, '1,2', "'다른 주문이에요'에 보여 준 줄이 실린다");
  assert.ok(strip(rowCard(page, 2)).includes('두 줄 읽혔어요'));
  const back = loc(await shop.browser.post('/orders/1/drop'));
  assert.equal(back.includes('c='), false, `막던 것이 풀렸다고 알리면 안 된다: ${back}`);
  page = await shop.page();
  assert.equal(canClose(page), false, await marksOf(shop));
  assert.deepEqual(twinLinks(rowCard(page, 3)), [2]);
  assert.ok(closeBox(page).includes('같은 주문일 수 있는 주문'), closeBox(page));
  assert.equal(await shop.close(), null);
  await shop.browser.post('/orders/3/drop');
  assert.equal((await shop.close()).status, 303);
  assert.deepEqual(await linesOf(shop), [['갈치 2']]);
});

test("'다른 주문이에요'를 누른 사이에 보여 준 줄이 빠지고 다른 줄이 되살아났으면 아무것도 지우지 않고 다시 보게 한다", opts, async () => {
  const shop = await shopWith([FISH('wa1'), FISH('wa2'), FISH('wa3')], { [KEY]: answer([order(), order(), order()]) });
  await shop.browser.post('/orders/2/drop');
  const page = await shop.page();                        // 이 화면에서 셋째 줄의 비슷한 주문은 첫 줄 하나다
  const form = markFields(rowCard(page, 3), 'maybe_same');
  assert.equal(form.twins, '1');
  await shop.browser.post('/orders/2/restore');           // 다른 기기에서 둘째 줄을 되살리고
  await shop.browser.post('/orders/1/drop');              // 첫 줄을 뺐다
  const back = loc(await shop.browser.post('/orders/3/ok', form));
  assert.equal(back, '/orders?n=twinchanged#r3');
  const now = await text(await shop.browser.get(back.split('#')[0]));
  assert.ok(strip(now).includes('그사이 비슷한 주문이 바뀌었어요'));
  assert.equal(canClose(now), false, await marksOf(shop));
  assert.deepEqual(twinLinks(rowCard(now, 3)), [2]);
  // 다시 보고 누르면 지워진다
  await shop.browser.post('/orders/3/ok', markFields(rowCard(now, 3), 'maybe_same'));
  assert.equal(canClose(await shop.page()), true, await marksOf(shop));
});

/* ---------- 손 줄 둘 가운데 하나를 뺐을 때 ---------- */

test('손으로 두 건 넣고 부산 것을 전화로 취소해 뺀 손님: 다시 읽힌 부산 줄은 뺀 손 줄을 가리키고 취소된 주문이 나가지 않는다', opts, async () => {
  const shop = await shopWith([{ MessageId: 'wa1', From: FROM, Body: '새우 1 서울로, 병어 2 부산으로 보내주세요' }], { [KEY]: new Error('거절') });
  await shop.browser.post('/orders/new', { ...(await shop.openAdd(KEY)), finish: 'more', items: '새우 1', ...full });
  await shop.browser.post('/orders/new', { ...(await shop.openAdd(KEY)), finish: 'done', items: '병어 2', ...full, address: '부산시 마바구 사아로 7' });
  await shop.browser.post('/orders/2/drop'); // 부산 것을 전화로 취소했다
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ items: '대하 1' }), order({ items: '덕자 2', address: '부산시 마바구 사아로 7' })]) });
  await tick(server.env, later());
  const rows = await rowsOf(shop);
  const busan = rows.find((r) => r.source === 'ai' && r.address.startsWith('부산'));
  const seoul = rows.find((r) => r.source === 'ai' && r.address.startsWith('서울'));
  let page = await shop.page();
  const card = rowCard(page, busan.id);
  assert.ok(card.includes('<a href="#r2">뺀 주문 보기'), strip(card));
  assert.ok(strip(card).includes('손으로 넣었다가 빼 둔 주문이 있어요'));
  assert.deepEqual(twinLinks(card), [], '부산 줄은 서울 손 줄을 비슷한 주문으로 보여 주지 않는다');
  assert.deepEqual(twinLinks(rowCard(page, seoul.id)), [1]);
  // 서울은 손 줄을 빼고 AI 줄을 남긴다
  await shop.browser.post('/orders/1/drop');
  page = await shop.page();
  const f = markFields(rowCard(page, seoul.id), 'new_msg');
  if (f) await shop.browser.post(`/orders/${seoul.id}/ok`, f);
  assert.equal(await shop.close(), null, await marksOf(shop));
  await shop.browser.post(`/orders/${busan.id}/drop`); // 부산 줄도 뺀다
  assert.equal((await shop.close()).status, 303);
  assert.deepEqual(await linesOf(shop), [['대하 1']]);
});

/* ---------- 넣는 사이에 AI가 같은 주문을 읽음 ---------- */

test('주문이 없다고 읽힌 문자를 보며 넣는 사이에 새 문자가 와 AI가 같은 주문을 읽으면, 넣은 주문이 빨간 표시로 막히고 알림이 그렇게 말한다', opts, async () => {
  const shop = await shopWith([{ MessageId: 'wa1', From: FROM, Body: '대하 1키로 보내주세요' }], { [KEY]: answer([]) });
  const hidden = await shop.openAdd(KEY);
  assert.match(hidden.readat, /^\d+$/, '넣는 화면이 읽기 번호를 싣는다');
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' })]) });
  await tick(server.env, later());
  const back = loc(await shop.browser.post('/orders/new', { ...hidden, items: '새우 1', ...full }));
  assert.equal(back, '/orders?n=addedlatetwin#r2');
  const page = await text(await shop.browser.get(back.split('#')[0]));
  assert.ok(strip(page).includes('넣은 주문이 AI가 만든 주문과 같은 주문일 수 있어서 빨간 표시를 붙였어요'));
  assert.deepEqual(twinLinks(rowCard(page, 2)), [1]);
  assert.ok(strip(rowCard(page, 2)).includes('이 주문을 적는 사이에 AI가 같은 문자를 읽어 주문을 만들어 두었어요'));
  assert.equal(canClose(page), false, await marksOf(shop));
});

test('읽지 못한 문자를 보며 넣는 사이에 AI가 읽고 다른 기기가 파일까지 만들었으면, 넣은 주문에 "이미 내보낸 주문"이 붙고 알린다', opts, async () => {
  const shop = await shopWith([{ MessageId: 'wa1', From: FROM, Body: '대하 1키로 김영희 서울시 가나구 다라로 12 301호' }], { [KEY]: new Error('거절') });
  const hidden = await shop.openAdd(KEY);
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' })]) });
  await shop.browser.post('/orders/read');
  assert.equal((await shop.close()).status, 303); // 다른 기기에서 파일을 만들었다
  const back = loc(await shop.browser.post('/orders/new', { ...hidden, finish: 'done', items: '새우 1', ...full }));
  assert.equal(back, '/orders?n=addedtwin#r2');
  const page = await text(await shop.browser.get(back.split('#')[0]));
  assert.ok(strip(page).includes('이미 받아 두었거나 내보낸 주문과 같은 주문일 수 있어서 빨간 표시를 붙였어요'));
  assert.ok(strip(rowCard(page, 2)).includes("아래 '오늘 내보낸 주문'에서 보고"), strip(rowCard(page, 2)));
  assert.equal(canClose(page), false);
});

test('주문이 없다고 읽힌 문자를 보며 넣는 사이에 다른 기기에서 "다시 읽기"로 주문이 읽혔으면(문자는 그대로), 넣은 주문이 빨간 표시로 막힌다', opts, async () => {
  // 문자가 그대로라 '어느 문자까지 보고 넣었는지'로는 알 수 없다. 넣는 화면이 실은 읽기 번호로 알아본다.
  const shop = await shopWith([{ MessageId: 'wa1', From: FROM, Body: '대하 1키로 김영희 서울시 가나구 다라로 12 301호' }], { [KEY]: answer([]) });
  const hidden = await shop.openAdd(KEY);
  assert.equal('tag' in hidden, false, '읽힌 문자라 넣으면서 끝낼 문자가 없다');
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' })]) });
  assert.equal((await shop.browser.post('/orders/thread/reread', { key: KEY })).status, 303); // 다른 기기에서 다시 읽기 (누르면 바로 읽는다)
  const back = loc(await shop.browser.post('/orders/new', { ...hidden, items: '새우 1', ...full }));
  assert.equal(back, '/orders?n=addedtwin#r2', await marksOf(shop));
  const page = await text(await shop.browser.get(back.split('#')[0]));
  assert.deepEqual(twinLinks(rowCard(page, 2)), [1]);
  assert.equal(canClose(page), false, await marksOf(shop));
});

/* ---------- 되살렸다 다시 빼기 ---------- */

test('뺀 줄을 잘못 되살렸다 다시 빼는 사이에 새 문자가 읽혀도 "뺀 주문과 비슷함"이 돌아와 취소된 주문이 나가지 않는다', opts, async () => {
  const shop = await shopWith([FISH()], { [KEY]: answer([order()]) });
  await shop.browser.post('/orders/1/drop');
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ items: '갈치 2마리' })]) });
  await shop.browser.post('/orders/read');
  assert.ok((await rowsOf(shop))[1].marks.includes('maybe_dropped'));
  await shop.browser.post('/orders/1/restore');
  await shop.hook({ MessageId: 'wa3', From: FROM, Body: '감사합니다' });
  await tick(server.env, later());
  const back = loc(await shop.browser.post('/orders/1/drop'));
  assert.equal(back.includes('c='), false, back);
  const page = await shop.page();
  assert.equal(canClose(page), false, await marksOf(shop));
  const fresh = (await rowsOf(shop)).find((r) => r.id > 2);
  assert.ok(rowCard(page, fresh.id).includes('<a href="#r1">뺀 주문 보기'));
});

/* ---------- 화면이 까닭을 맞게 적는지 ---------- */

test('서로 다른 읽기에서 나온 두 줄이 겹치면 "두 줄 읽혔어요"라고 적지 않는다', opts, async () => {
  const shop = await shopWith([FISH()], { [KEY]: answer([order()]) });
  await shop.browser.post('/orders/1/edit', { items: '갈치 2', name: '김영희님', phone: '', address: '서울시 가나구 다라로 12 301호', boxes: '1', shipDate: '' });
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '갈치 2마리 또 보내주세요' });
  aiBy({ [KEY]: answer([order({ items: '갈치 2마리' })]) });
  await shop.browser.post('/orders/read');
  const page = await shop.page();
  const fresh = (await rowsOf(shop)).find((r) => r.id > 1);
  assert.ok(fresh.marks.includes('maybe_same'), await marksOf(shop));
  assert.equal(strip(rowCard(page, fresh.id)).includes('두 줄 읽혔어요'), false);
  assert.deepEqual(twinLinks(rowCard(page, fresh.id)), [1]);
});

test('빈칸과 겹침 표시가 같이 있는 줄은 파일 칸에서 빈칸으로만 센다', async () => {
  const shop = newShop({ strictMarks: true });
  const t = Date.parse('2026-12-14T10:00:00+09:00');
  receive(shop, { id: 'A1', from: '010-0000-0101', to: '070-0000-0001', type: 'sms', body: '갈치 2', media: [], at: t });
  await readAll(shop, t, async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { orders: [order({ address: '' }), order({ address: '' })], summary: '', attention: '' } }] }));
  assert.ok(shop.rows[1].marks.includes('maybe_same'));
  const b = blockersOf(shop);
  assert.deepEqual([b.blank, b.maybe], [2, 0]);
});
