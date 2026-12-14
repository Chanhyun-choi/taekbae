// 세 번째 검증(12-14, 두 번째 검증을 반영한 수정을 다른 에이전트가 다시 본 것)에서 나온 지적의 서버(화면과 요청) 쪽 시험.
// 화면이 내는 폼을 그대로 눌러서 본다. 지킬 것:
//   손으로 넣은 주문과 AI가 읽은 주문이, 한쪽을 뺐다 되살린 뒤에 둘 다 표시 없이 나가지 않는다
//   뺀 주문이 표시 없이 나가지 않는다 (되살렸다 다시 뺐을 때, 손으로 넣었다가 뺀 주문을 AI가 다시 읽어 냈을 때)
//   넣는 화면에 없던 새 문자가 그사이 읽혔어도 넣은 주문에 표시가 붙는다
//   '봤어요'를 누르지 않은 알림이 읽기 실패와 넘기기를 거쳐도 화면에 남는다
// AI는 가짜가 답한다. 진짜 AI에는 닿지 않는다. 규칙 쪽 시험은 tests/verify.test.js의 맨 아래에 있다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { tick } from '../../src/worker/jobs.js';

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
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const cardOf = (page, word) => cards(page).find((c) => c.includes(word)) || '';
// 주문 줄의 카드 (손님 문자 카드에도 같은 글이 들어 있을 때는 줄 번호로 찾는다)
const rowCard = (page, id) => cards(page).find((c) => c.includes(`id="r${id}"`)) || '';
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
const canClose = (page) => page.includes('action="/orders/close"');
// 파일 만들기 칸에 적힌 글
const closeBox = (page) => strip(((page.split('id="close"')[1] || '').split('</section>')[0]));
// 폼 하나에 실린 값들 (숨긴 칸 포함)
const fieldsIn = (form) => Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
// 줄 카드의 표시 확인 단추에 실린 값
const markFields = (card, mark) => {
  const form = card.split('<form ').find((f) => f.includes('/ok"') && f.includes(`name="mark" value="${mark}"`));
  return form ? fieldsIn(form) : null;
};
const rowsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ id: r.id, status: r.status, exported: r.exported, ...JSON.parse(r.data) }));
const linesOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM exports WHERE shop_id = ? ORDER BY close_no').bind(shop.id).all()).results.map((e) => JSON.parse(e.lines || '[]').map((l) => l[0]));
const readsOf = async (shop) => (await server.rawDb.prepare('SELECT thread_key, sig, failed, summary, attention, carry FROM reads WHERE shop_id = ?').bind(shop.id).all()).results;
// 줄들의 모습을 한 줄로 (실패했을 때 무엇이 어땠는지 보이게)
const marksOf = async (shop) => (await rowsOf(shop)).map((r) => `#${r.id} ${r.source} ${r.status} [${r.marks}] ${r.items}`).join(' / ');

async function shopWith(messages, answers) {
  const shop = await server.makeShop();
  for (const m of messages) await shop.hook(m);
  aiBy(answers);
  assert.equal((await shop.browser.post('/orders/read')).status, 303);
  shop.page = async () => text(await shop.browser.get('/orders'));
  // 화면에 파일 만들기 폼이 있으면 그 폼으로 마감한다. 없으면(막혀 있으면) null.
  shop.close = async () => { const page = await shop.page(); return canClose(page) ? shop.browser.post('/orders/close', closeForm(page)) : null; };
  // 문자를 보면서 넣는 화면을 열어, 화면이 싣는 숨은 칸(key, sig, tag)을 꺼낸다
  shop.openAdd = async (key) => fieldsIn((await text(await shop.browser.get(`/orders/new?from=${key}`))).split('action="/orders/new"')[1]);
  return shop;
}
const FROM = '+821000000101';
const KEY = '01000000101';
const SHRIMP = { MessageId: 'wa1', From: FROM, Body: '대하 1키로 김영희 서울시 가나구 다라로 12 301호' };
const FISH = { MessageId: 'wa1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' };
const full = { name: '김영희', phone: '010-0000-0101', address: '서울시 가나구 다라로 12, 301호' };
const later = () => Date.now() + 10 * 60000;

/* ---------- 겹친다던 짝을 뺐다 되살리기 ---------- */

test('손으로 넣은 줄을 뺐다가 되살리면 AI가 읽은 같은 주문과의 겹침 표시가 돌아와 파일이 막힌다', opts, async () => {
  const shop = await shopWith([SHRIMP], { [KEY]: new Error('거절') });
  assert.equal(loc(await shop.browser.post('/orders/new', { ...(await shop.openAdd(KEY)), finish: 'done', items: '새우 1', ...full })), '/orders?n=addeddone#r1');
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' })]) });
  await tick(server.env, later()); // 예약 실행이 새 문자 때문에 그 손님을 다시 읽는다
  let rows = await rowsOf(shop);
  assert.ok(rows[1].marks.includes('maybe_same') && rows[1].maybeOf === 1, await marksOf(shop));
  assert.equal(canClose(await shop.page()), false);
  // 손으로 넣은 줄을 뺐다: 겹친 둘 가운데 하나를 고른 것이라 파일이 열린다
  await shop.browser.post('/orders/1/drop');
  assert.equal(canClose(await shop.page()), true);
  assert.ok((await shop.page()).includes('action="/orders/1/restore"'), '화면에 그 줄의 되살리기 단추가 있다');
  // 잘못 눌러서 되살렸다: 처음 모습으로 돌아가 다시 막힌다
  await shop.browser.post('/orders/1/restore');
  rows = await rowsOf(shop);
  assert.ok(rows[1].marks.includes('maybe_same') && rows[1].maybeOf === 1, `표시가 돌아와야 한다: ${await marksOf(shop)}`);
  const page = await shop.page();
  assert.equal(canClose(page), false);
  assert.ok(closeBox(page).includes('같은 주문일 수 있는 주문 1건'));
  assert.ok(strip(cardOf(page, '대하 1kg')).includes('손으로 넣어 둔 주문이 있어요'), '까닭이 카드에 보인다');
  assert.equal(await shop.close(), null);
  assert.deepEqual(await linesOf(shop), []);
  // 사람이 "다른 주문이에요"를 누르면 둘 다 나간다 (손으로 넣은 줄의 노란 표시는 막지 않는다)
  await shop.browser.post('/orders/2/ok', markFields(cardOf(page, '대하 1kg'), 'maybe_same'));
  assert.equal((await shop.close()).status, 303);
  assert.deepEqual(await linesOf(shop), [['새우 1', '대하 1kg']]);
});

/* ---------- 뺀 주문 ---------- */

test('뺀 줄을 되살렸다 다시 빼면 "뺀 주문과 비슷함"이 돌아오고, 끝났다고 알리지 않는다', opts, async () => {
  const shop = await shopWith([FISH], { [KEY]: answer([order()]) });
  await shop.browser.post('/orders/1/drop'); // 손님이 전화로 취소했다
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order()]) });
  await shop.browser.post('/orders/read');
  assert.ok((await rowsOf(shop))[1].marks.includes('maybe_dropped'), await marksOf(shop));
  assert.equal(canClose(await shop.page()), false);
  await shop.browser.post('/orders/1/restore');                 // 잘못 눌렀다
  assert.ok((await rowsOf(shop))[1].marks.includes('maybe_same'), await marksOf(shop));
  const back = loc(await shop.browser.post('/orders/1/drop')); // 바로 되돌렸다
  assert.equal(back.includes('c='), false, `막던 것이 풀렸다고 알리면 안 된다: ${back}`);
  const page = await text(await shop.browser.get(back.split('#')[0]));
  assert.equal(strip(page).includes('확인할 것이 모두 끝났어요'), false);
  const again = (await rowsOf(shop))[1];
  assert.deepEqual([again.marks.includes('maybe_dropped'), again.marks.includes('maybe_same'), again.droppedOf], [true, false, 1], await marksOf(shop));
  assert.equal(await shop.close(), null, `사람이 확인한 적 없는 줄이 나갔다: ${JSON.stringify(await linesOf(shop))}`);
  // "새 주문이에요"를 누르면 나간다
  await shop.browser.post('/orders/2/ok', { mark: 'maybe_dropped' });
  assert.equal((await shop.close()).status, 303);
  assert.deepEqual(await linesOf(shop), [['갈치 2']]);
});

test('손으로 넣었다가 뺀 주문을 AI가 다른 글자로 다시 읽어 내면 "뺀 주문과 비슷함"이 붙어 파일이 막힌다', opts, async () => {
  const shop = await shopWith([SHRIMP], { [KEY]: new Error('거절') });
  await shop.browser.post('/orders/new', { ...(await shop.openAdd(KEY)), finish: 'done', items: '새우 1', ...full });
  await shop.browser.post('/orders/1/drop'); // 손님이 전화로 취소했다
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '입금했어요' });
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' })]) });
  await tick(server.env, later());
  const row = (await rowsOf(shop))[1];
  assert.deepEqual([row.marks.includes('maybe_dropped'), row.droppedOf], [true, 1], await marksOf(shop));
  const page = await shop.page();
  assert.ok(strip(cardOf(page, '대하 1kg')).includes('손으로 넣었다가 빼 둔 주문이 있어요'), '까닭이 카드에 보인다');
  assert.equal(await shop.close(), null, `뺀 주문이 표시 없이 나갔다: ${JSON.stringify(await linesOf(shop))}`);
});

/* ---------- 넣는 화면을 연 뒤에 온 문자 ---------- */

test('넣는 화면을 연 뒤에 온 취소 문자가 먼저 읽혔으면, 넣은 줄에 "이 손님의 새 문자 있음"이 붙고 그렇게 알린다', opts, async () => {
  const shop = await shopWith([SHRIMP], { [KEY]: answer([]) }); // 주문이 없다고 읽혔다. 사장이 보고 직접 넣으려 한다
  const hidden = await shop.openAdd(KEY);                        // 넣는 화면을 열었다 (wa1만 보인다)
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '아 죄송해요 취소할게요' });
  aiBy({ [KEY]: answer([], { attention: '취소한다고 해요' }) });
  await tick(server.env, later());                               // 그사이 예약 실행이 읽었다
  const back = loc(await shop.browser.post('/orders/new', { ...hidden, items: '대하 1', ...full }));
  assert.equal(back, '/orders?n=addedlate#r1');
  const row = (await rowsOf(shop))[0];
  assert.deepEqual(row.marks, ['new_msg'], await marksOf(shop));
  const page = await text(await shop.browser.get(back.split('#')[0]));
  assert.ok(strip(page).includes('적는 사이에 이 손님의 새 문자가 왔어요'));
  // 그 줄의 카드에 새 문자가 펼쳐져 보이고, 표시를 누르면 거둬진다
  const card = rowCard(page, 1);
  assert.ok(card.includes('<details class="src" open>') && card.includes('취소할게요'));
  assert.equal(loc(await shop.browser.post('/orders/1/ok', markFields(card, 'new_msg'))).startsWith('/orders'), true);
  assert.deepEqual((await rowsOf(shop))[0].marks, []);
});

test('넣는 화면에 보인 문자 그대로면 그냥 넣었다고 알린다 (표시가 붙지 않는다)', opts, async () => {
  const shop = await shopWith([SHRIMP], { [KEY]: answer([]) });
  const back = loc(await shop.browser.post('/orders/new', { ...(await shop.openAdd(KEY)), items: '대하 1', ...full }));
  assert.equal(back, '/orders?n=added#r1');
  assert.deepEqual((await rowsOf(shop))[0].marks, []);
});

/* ---------- 알림 ---------- */

test('안 본 알림은 그 손님의 새 문자를 읽지 못하는 동안에도 보이고, 그 문자를 넘겨도 남는다', opts, async () => {
  const Q = '+821000000103'; const keyQ = '01000000103';
  const shop = await shopWith([{ MessageId: 'wq1', From: Q, Body: '어제 받은 꽃게가 녹아서 왔어요 전화 주세요' }], { [keyQ]: answer([], { attention: '받은 꽃게가 녹았다고 해요' }) });
  assert.ok((await shop.page()).includes('꼭 봐 주세요: 받은 꽃게가 녹았다고 해요'));
  await shop.hook({ MessageId: 'wq2', From: Q, Body: '네' });
  aiBy({ [keyQ]: new Error('거절') });
  await shop.browser.post('/orders/read');
  assert.ok((await shop.page()).includes('받은 꽃게가 녹았다고 해요'), '읽지 못한 동안에도 보인다');
  assert.ok(loc(await shop.pressThread('skip', keyQ)).startsWith('/orders?n=skipped'));
  const page = await shop.page();
  assert.ok(page.includes('받은 꽃게가 녹았다고 해요'), `넘긴 뒤에도 보인다. 읽기 기록 ${JSON.stringify(await readsOf(shop))}`);
  // '봤어요'를 누르면 사라진다
  await shop.pressThread('seen', keyQ);
  assert.equal((await shop.page()).includes('받은 꽃게가 녹았다고 해요'), false);
});

test('이어 온 알림이 길어도 글자가 깨져 실리지 않는다', opts, async () => {
  // 알림 하나는 받을 때 280자에서 잘리므로(read.js의 ATTENTION_MAX), 마감 세 번에 걸친 알림 셋이 이어져 600자를 넘게 한다
  const says = ['😀'.repeat(270), '😀'.repeat(270), `${'가'.repeat(260)}😀끝까지 봐 주세요`];
  const shop = await shopWith([{ MessageId: 'c1', From: FROM, Body: '환불해 주세요' }], { [KEY]: answer([], { attention: says[0] }) });
  for (const [i, attention] of says.entries()) {
    if (i) {
      await shop.hook({ MessageId: `c${i + 1}`, From: FROM, Body: '환불해 주세요' });
      aiBy({ [KEY]: answer([], { attention }) });
      await shop.browser.post('/orders/read');
    }
    await shop.browser.post('/orders/close', { ...closeForm(await shop.page()), empty: '1' }); // 문자만 정리하기
  }
  await shop.hook({ MessageId: 'c9', From: FROM, Body: '네' });
  aiBy({ [KEY]: answer([]) });
  await shop.browser.post('/orders/read');
  assert.ok((await shop.page()).includes('끝까지 봐 주세요'));
  // 알림 하나씩 줄을 바꿔 이어 둔다. 넘치면 가장 긴 알림의 뒤를 덜어 내고, 알림마다 첫머리는 남는다 (12-14 다섯 번째 검증)
  const carry = (await readsOf(shop))[0].carry;
  const notes = carry.split('\n');
  assert.equal(notes.length, 3, JSON.stringify(carry.slice(0, 12)));
  assert.ok(notes[0].startsWith('😀') && notes[0].endsWith('…'), JSON.stringify(notes[0].slice(-4)));
  assert.ok(notes[2].endsWith('😀끝까지 봐 주세요'), JSON.stringify(carry.slice(-12)));
  assert.ok(Array.from(carry).length <= 600);
  assert.equal(/�|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(carry), false);
});

/* ---------- 줄의 새 문자 표시와 글귀 ---------- */

test('줄의 "이대로 보내요"는 이름표(sig)가 실리지 않은 요청이면 받지 않는다', opts, async () => {
  const shop = await shopWith([FISH], { [KEY]: answer([order()]) });
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '입금했어요' });
  assert.equal(loc(await shop.pressThread('skip', KEY)), '/orders?n=skippedrow#r1');
  assert.equal(loc(await shop.browser.post('/orders/1/ok', { mark: 'new_unread' })), '/orders?n=newmsg#r1');
  assert.ok((await rowsOf(shop))[0].marks.includes('new_unread'), await marksOf(shop));
  // 화면의 단추(이름표가 실려 있다)로 누르면 거둬진다
  const fields = markFields(cardOf(await shop.page(), '갈치 2'), 'new_unread');
  assert.ok(fields && fields.sig);
  await shop.browser.post('/orders/1/ok', fields);
  assert.equal((await rowsOf(shop))[0].marks.includes('new_unread'), false);
});

test('"새 문자 확인 필요"로 막힌 줄을 파일 만들기 칸이 맞는 말로 알린다', opts, async () => {
  const shop = await shopWith([FISH], { [KEY]: answer([order()]) });
  await shop.hook({ MessageId: 'wa2', From: FROM, Body: '취소할게요' });
  await shop.pressThread('skip', KEY);
  const box = closeBox(await shop.page());
  assert.ok(box.includes('손님의 새 문자를 확인해야 하는 주문 1건'), box.slice(0, 200));
  assert.equal(box.includes('같은 주문일 수 있는 주문'), false);
});

/* ---------- 세 번째 검증(캡처 쪽): 한 번의 읽기에서 같은 주문이 두 줄, 끝났다는 알림 ---------- */

test('한 번에 읽은 문자에서 받는 곳과 품목이 같은 주문이 두 줄 나오면 파일이 막히고, 까닭이 카드에 보인다', opts, async () => {
  // 손님이 같은 문자를 두 번 보냈고 AI가 두 줄로 읽었다
  const shop = await shopWith([FISH, { ...FISH, MessageId: 'wa2' }], { [KEY]: answer([order(), order({ items: '갈치 2박스' })]) });
  const rows = await rowsOf(shop);
  assert.deepEqual(rows.map((r) => [r.marks.includes('maybe_same'), r.maybeOf]), [[false, 0], [true, 1]], await marksOf(shop));
  const page = await shop.page();
  assert.equal(canClose(page), false);
  assert.ok(closeBox(page).includes('같은 주문일 수 있는 주문 1건'));
  const card = rowCard(page, 2);
  assert.ok(strip(card).includes('이 손님의 문자에서 받는 곳과 품목이 같은 주문이 두 줄 읽혔어요'), strip(card).slice(0, 300));
  assert.ok(card.includes('href="#r1"'), '짝이 된 줄로 가는 링크가 있다');
  assert.equal(await shop.close(), null);
  // 같은 주문이라 한쪽을 뺀다: 한 번만 나간다
  assert.equal(loc(await shop.browser.post('/orders/2/drop')), '/orders?c=2#close');
  assert.equal((await shop.close()).status, 303);
  assert.deepEqual(await linesOf(shop), [['갈치 2']]);
});

test('빨간 표시를 막지 않는 가게에서 빨간 표시가 남아 있으면 "확인할 것이 모두 끝났어요"라고 하지 않는다', opts, async () => {
  // 한 줄은 이름이 비어 파일을 막고, 다른 줄은 AI가 주소에 확인 표시를 붙였다
  const other = '+821000000102';
  const shop = await shopWith([FISH, { MessageId: 'wb1', From: other, Body: '대하 1 서울시 가나구 다라로 99' }], {
    [KEY]: answer([order({ recipient_name: '' })]),
    '01000000102': answer([order({ recipient_name: '박철수', items: '대하 1', address: '서울시 가나구 다라로 99', flags: ['addr_unclear'] })]),
  });
  await server.rawDb.prepare('UPDATE shops SET strict_marks = 0 WHERE id = ?').bind(shop.id).run();
  const blank = (await rowsOf(shop)).find((r) => !r.name);
  const where = loc(await shop.browser.post(`/orders/${blank.id}/edit`, { only: 'blank', name: '김영희' }));
  assert.equal(where, `/orders?n=saved&c=${blank.id}#close`);
  const page = await text(await shop.browser.get(where.split('#')[0]));
  assert.equal(canClose(page), true, '막지 않는 설정이라 파일은 만들 수 있다');
  assert.equal(strip(page).includes('확인할 것이 모두 끝났어요'), false, '빨간 표시가 남았는데 끝났다고 하면 안 본 채 넘어간다');
  assert.ok(closeBox(page).includes('이제 파일을 만들 수 있어요. 다만 빨간 표시가 남은 주문 1건'), closeBox(page).slice(0, 200));
  assert.ok(page.includes('<a href="#fix">빨간 표시가 남은 주문 1건</a>'), '남은 줄로 가는 링크가 있다');
  // 빨간 표시를 확인하고 나면 끝났다고 알린다
  const red = (await rowsOf(shop)).find((r) => r.marks.includes('addr_unclear'));
  await shop.browser.post(`/orders/${red.id}/ok`, markFields(rowCard(page, red.id), 'addr_unclear'));
  assert.ok(closeBox(await text(await shop.browser.get(`/orders?c=${red.id}`))).includes('확인할 것이 모두 끝났어요'));
});
