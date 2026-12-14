// 12-14 다섯 번째 검증(주문 흐름 쪽, 서버)에서 찾은 것의 재현 시험. 검증한 에이전트가 화면이 내는 폼을 그대로 보내서 찾았다.
// 지어낸 손님과 가짜 AI만 쓴다. 진짜 AI와 통신 업체에는 닿지 않는다.
// 고치기 전에는 실패했다. 제목은 고친 뒤의 기대다. 규칙 쪽 재현은 tests/verify5.test.js에 있다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const order = (o = {}) => ({ recipient_name: '김영희', recipient_phone: '', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
function aiBy(map) {
  server.ai = async (payload, thread) => {
    const a = map[thread.key];
    if (a instanceof Error) throw a;
    return a || answer([]);
  };
}
const text = async (res) => res.text();
const cards = (page) => page.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const rowCard = (page, id) => cards(page).find((c) => c.includes(`id="r${id}"`)) || '';
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
const canClose = (page) => page.includes('action="/orders/close"');
const fieldsIn = (form) => Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const rowsOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => ({ id: r.id, status: r.status, exported: r.exported, ...JSON.parse(r.data) }));
const linesOf = async (shop) => (await server.rawDb.prepare('SELECT * FROM exports WHERE shop_id = ? ORDER BY close_no').bind(shop.id).all()).results.map((e) => JSON.parse(e.lines || '[]').map((l) => l[0]));
const marksOf = async (shop) => (await rowsOf(shop)).map((r) => `#${r.id} ${r.source} ${r.status}${r.exported ? ' 내보냄' : ''} [${r.marks}] ${r.items} 짝=${JSON.stringify(r.pairs)}`).join(' / ');

const FROM = '+821000000601';
const KEY = '01000000601';
const full = { name: '김영희', phone: '010-0000-0601', address: '서울시 가나구 다라로 12 301호' };

async function newShop() {
  const shop = await server.makeShop();
  shop.page = async () => text(await shop.browser.get('/orders'));
  shop.closeNow = async () => { const page = await shop.page(); return canClose(page) ? shop.browser.post('/orders/close', closeForm(page)) : null; };
  shop.openAdd = async (key) => fieldsIn((await text(await shop.browser.get(`/orders/new?from=${key}`))).split('action="/orders/new"')[1]);
  return shop;
}

/* ---------- H. 주문 화면을 본 뒤, 넣는 화면을 열기 전에 AI가 읽음 ---------- */

test('H: 주문 화면에서 안 읽은 문자를 보고 "직접 넣기"를 누르기 직전에 AI가 읽어 두면, 넣는 화면이 알리고 손으로 넣은 줄과 AI 줄이 서로 막는다', opts, async () => {
  const shop = await newShop();
  await shop.hook({ MessageId: 'h6a1', From: FROM, Body: '대하 1키로 김영희 서울시 가나구 다라로 12 301호' });
  const before = await shop.page();
  assert.ok(before.includes(`/orders/new?from=${KEY}`), '안 읽은 문자에 직접 넣기 링크가 있다');
  // 사장이 문자를 읽는 사이에 예약 실행(또는 다른 기기의 '지금 읽기')이 먼저 읽었다
  aiBy({ [KEY]: answer([order({ items: '대하 1kg' })]) });
  await shop.browser.post('/orders/read');
  // 사장은 아까 본 화면에서 '직접 넣기'를 누른다 (링크에는 그 화면을 만들 때의 읽기 번호가 실려 있다)
  const link = (before.match(new RegExp(`href="(/orders/new\\?from=${KEY}[^"]*)"`)) || [])[1].replace(/&amp;/g, '&');
  assert.match(link, /&at=\d+$/);
  const form = await text(await shop.browser.get(link));
  // 넣는 화면이 그사이 AI가 읽어 둔 주문을 알린다
  assert.ok(form.includes('그사이 AI가 이 문자를 읽어서 주문 1건을 만들어 두었어요: 대하 1kg'), form.slice(0, 300));
  const add = fieldsIn(form.split('action="/orders/new"')[1]);
  await shop.browser.post('/orders/new', { ...add, items: '새우 1', ...full });
  const page = await shop.page();
  // 기대: 손으로 넣은 줄이 AI 줄과 같은 주문일 수 있다고 막힌다. 실제: 둘 다 표시 없이 나간다.
  assert.equal(canClose(page), false, `둘 다 나갈 수 있다: ${await marksOf(shop)}`);
});

/* ---------- E. 옛 화면의 '보류'가 뺀 줄을 되살림 ---------- */

test('E: 다른 기기에서 뺀(취소한) 줄에 옛 화면의 "보류"를 누르면 줄은 뺀 채로 남고, 화면이 다시 보게 알린다', opts, async () => {
  const shop = await newShop();
  await shop.hook({ MessageId: 'h6e1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([order()]) });
  await shop.browser.post('/orders/read');
  const stale = await shop.page();
  assert.ok(rowCard(stale, 1).includes('action="/orders/1/hold"'), '옛 화면에 보류 단추가 있다');
  await shop.browser.post('/orders/1/drop'); // 폰에서: 손님이 전화로 취소했다
  // PC의 옛 화면에서: 보류를 눌렀다 (단추에는 화면이 보여 준 상태가 실려 있다)
  const holdForm = fieldsIn(rowCard(stale, 1).split('action="/orders/1/hold"')[1]);
  assert.equal(holdForm.st, 'today');
  const res = await shop.browser.post('/orders/1/hold', holdForm);
  assert.match(res.headers.get('location') || '', /n=moved/);
  await shop.browser.post('/orders/1/hold'); // 상태가 실리지 않은 요청도 뺀 줄을 보류하지 않는다
  await shop.browser.post('/orders/1/today'); // '오늘 보내기'도 뺀 줄을 되살리지 않는다
  const rows = await rowsOf(shop);
  // 기대: 뺀 줄은 '보류'로 되살아나지 않는다(되살리기만 되살린다). 실제: 맡아 둔 주문이 된다.
  assert.equal(rows[0].status, 'drop', `뺀 줄이 ${rows[0].status}가 됐다: ${await marksOf(shop)}`);
});

/* ---------- B. 옛 화면의 '다시 읽기'가 겹침 처리로 남긴 주문을 지운다 ---------- */

test('B: 읽지 못했던 문자가 같은 주문 두 줄로 읽혀 한 줄을 뺀 뒤, 옛 화면의 "다시 읽기"를 누르면 다시 읽지 않고 남은 주문이 그대로다', opts, async () => {
  const shop = await newShop();
  await shop.hook({ MessageId: 'h6b1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: new Error('잠깐 멈춤') });
  await shop.browser.post('/orders/read');
  const stale = await shop.page(); // PC에 열어 둔 화면: 읽지 못한 카드에 '다시 읽기'가 있다
  const form = stale.split('<form ').find((f) => f.startsWith('method="post" action="/orders/thread/reread"') && f.includes(`value="${KEY}"`));
  assert.ok(form, '옛 화면에 다시 읽기 단추가 있다');
  const fields = fieldsIn(form);
  // 그사이 폰에서: AI가 같은 주문을 두 줄로 읽었고, 사장이 안내대로 한 줄을 뺐다
  aiBy({ [KEY]: answer([order(), order()]) });
  await shop.browser.post('/orders/read');
  assert.ok((await marksOf(shop)).includes('maybe_same'), await marksOf(shop));
  await shop.browser.post('/orders/2/drop');
  assert.ok(canClose(await shop.page()), '이제 한 줄이 나갈 수 있다');
  // PC의 옛 화면에서 '다시 읽기'. AI는 이번에 한 줄로 읽었다
  aiBy({ [KEY]: answer([order()]) });
  const res = await shop.browser.post('/orders/thread/reread', fields);
  assert.match(res.headers.get('location') || '', /n=readagain/, '화면을 연 뒤에 다시 읽혔으니 지금 모습을 보게 한다');
  const rows = await rowsOf(shop);
  const alive = rows.filter((r) => r.status !== 'drop');
  // 기대: 주문 하나가 남는다(또는 다시 읽기가 이름표로 막힌다). 실제: 손대지 않은 줄이 지워지고 새 줄은 뺀 줄이 가져가 아무것도 남지 않는다.
  assert.equal(alive.length, 1, `남은 주문이 ${alive.length}건: ${await marksOf(shop)}`);
});

/* ---------- 고친 뒤에 더한 시험 ---------- */

test('지금 화면의 "다시 읽기"는 바로 읽는다. 옛 화면의 "다시 읽기"만 막힌다', opts, async () => {
  const shop = await newShop();
  await shop.hook({ MessageId: 'h6r1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([]) }); // 주문이 없다고 읽었다
  await shop.browser.post('/orders/read');
  const page = await shop.page();
  const form = page.split('<form ').find((f) => f.startsWith('method="post" action="/orders/thread/reread"') && f.includes(`value="${KEY}"`));
  aiBy({ [KEY]: answer([order()]) });
  const res = await shop.browser.post('/orders/thread/reread', fieldsIn(form));
  assert.match(res.headers.get('location') || '', /n=read&r=1/);
  assert.equal((await rowsOf(shop)).filter((r) => r.status !== 'drop').length, 1);
});

test('넣는 화면의 읽기 번호: 링크에 실린 번호가 지금보다 크거나 이상하면 지금 번호를 쓴다', opts, async () => {
  const shop = await newShop();
  await shop.hook({ MessageId: 'h6n1', From: FROM, Body: '대하 1키로 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: new Error('잠깐 멈춤') });
  await shop.browser.post('/orders/read');
  aiBy({ [KEY]: answer([order()]) });
  await shop.browser.post('/orders/thread/reread', { key: KEY }); // 이제 읽혔다 (읽기 번호가 하나 올라간다)
  const plain = fieldsIn((await text(await shop.browser.get(`/orders/new?from=${KEY}`))).split('action="/orders/new"')[1]).readat;
  assert.match(plain, /^[1-9]\d*$/);
  for (const at of ['999999', 'x', '']) {
    const form = await text(await shop.browser.get(`/orders/new?from=${KEY}&at=${at}`));
    assert.equal(fieldsIn(form.split('action="/orders/new"')[1]).readat, plain, at);
    assert.equal(form.includes('그사이 AI가'), false);
  }
});

test('"새 주문이에요" 단추에는 화면이 보여 준 뺀 주문들이 실리고, 카드는 뺀 주문을 모두 보여 준다', opts, async () => {
  // 뺀 줄이 겹쳐서 뺀 것인지 취소로 뺀 것인지는 프로그램이 가르지 않는다 (가르려다 취소한 주문이 나간 적이 있다. CLAUDE.md의 다섯 번째 검증).
  // 그래서 비슷한 뺀 줄은 모두 보여 주고, 사장이 본 목록 그대로를 단추에 싣는다.
  const shop = await newShop();
  await shop.hook({ MessageId: 'h6g1', From: FROM, Body: '갈치 2 서울로, 갈치 2 부산으로' });
  aiBy({ [KEY]: answer([order(), order({ address: '서울시 가나구 다라로 12' })]) });
  await shop.browser.post('/orders/read');
  // 두 줄 다 같은 곳이라 서로 짝이다. 하나는 겹쳐서 빼고(짝이 살아 있음), 남은 하나는 취소로 뺀다
  await shop.browser.post('/orders/2/drop');
  await shop.browser.post('/orders/1/drop');
  await shop.hook({ MessageId: 'h6g2', From: FROM, Body: '그냥 보내주세요' });
  aiBy({ [KEY]: answer([order()]) });
  await shop.browser.post('/orders/read');
  const page = await shop.page();
  const card = rowCard(page, 3);
  assert.ok(card.includes('뺀 주문 보기'), card);
  assert.equal((card.match(/뺀 주문 보기:/g) || []).length, 2, '비슷한 뺀 줄 둘을 모두 보여 준다');
  const okForm = card.split('action="/orders/3/ok"').find((f) => f.includes('value="maybe_dropped"'));
  const fields = fieldsIn(okForm);
  assert.deepEqual(fields.gone.split(',').sort(), ['1', '2']);
  // 화면을 연 뒤에 다른 뺀 주문과 짝이 생긴 것처럼, 실린 목록이 지금과 다르면 바꾸지 않는다
  const res = await shop.browser.post('/orders/3/ok', { ...fields, gone: '2' });
  assert.match(res.headers.get('location') || '', /n=twinchanged/);
  assert.ok((await marksOf(shop)).includes('maybe_dropped'));
  await shop.browser.post('/orders/3/ok', fields);
  const r3 = (await rowsOf(shop)).find((r) => r.id === 3);
  assert.deepEqual([r3.marks.includes('maybe_dropped'), r3.pairs], [false, [[1, 's'], [2, 's']]]);
});

test('옛 화면의 "되살리기"와 "오늘 보내기"도 줄의 상태가 바뀌었으면 하지 않는다', opts, async () => {
  const shop = await newShop();
  await shop.hook({ MessageId: 'h6s1', From: FROM, Body: '갈치 2 김영희 서울시 가나구 다라로 12 301호' });
  aiBy({ [KEY]: answer([order()]) });
  await shop.browser.post('/orders/read');
  await shop.browser.post('/orders/1/hold', { st: 'today' });
  const heldPage = await shop.page();
  const todayForm = fieldsIn(rowCard(heldPage, 1).split('action="/orders/1/today"')[1]);
  assert.equal(todayForm.st, 'hold');
  await shop.browser.post('/orders/1/drop', { st: 'hold' }); // 폰에서 뺐다
  const res = await shop.browser.post('/orders/1/today', todayForm); // PC의 옛 화면에서 오늘 보내기
  assert.match(res.headers.get('location') || '', /n=moved/);
  assert.equal((await rowsOf(shop))[0].status, 'drop');
  const dropped = await shop.page();
  const restore = fieldsIn(rowCard(dropped, 1).split('action="/orders/1/restore"')[1]);
  assert.equal(restore.st, 'drop');
  await shop.browser.post('/orders/1/restore', restore); // 폰에서 되살렸다
  assert.match((await shop.browser.post('/orders/1/restore', restore)).headers.get('location') || '', /n=moved/, 'PC의 옛 화면에서 또 누름');
  assert.equal((await rowsOf(shop))[0].status, 'today');
});
