// 붙여넣기 시험: 카카오톡 같은 곳에서 받은 주문 글을 사장이 붙여 넣어 주문으로 만드는 길.
// 지킬 것: 붙여 넣은 글이 원문 그대로 남는다, AI에는 그 글만 간다, 같은 글을 두 번 넣어도 주문이 두 번 생기지 않는다,
// 읽지 못한 글이 말없이 사라지지 않는다, 다른 가게에 보이지 않는다, 글에 섞인 코드가 돌지 않는다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const order = (o = {}) => ({ recipient_name: '이순자', recipient_phone: '010-0000-0302', address: '대전시 가나구 다라로 9', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
// 가짜 AI: 붙여 넣은 글에는 pasted를, 손님 문자에는 sms를 답한다. 값이 Error면 실패한다.
function ai({ pasted = answer([order()]), sms = answer([]) } = {}) {
  server.aiCalls.length = 0;
  server.ai = async (payload, thread) => {
    const a = thread.pasted ? pasted : sms;
    if (a instanceof Error) throw a;
    return a;
  };
}
const TALK = '이순자 오후 2:31\n갈치 2박스 보내주세요\n대전시 가나구 다라로 9 이순자 010-0000-0302';
const page = async (shop, path = '/orders') => (await shop.browser.get(path)).text();
const cards = (html) => html.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const section = (html, id) => (html.split(`id="${id}"`)[1] || '').split(/<section|<details class="fold"/)[0];
const closeForm = (html) => ({ at: (html.match(/name="at" value="([^"]*)"/) || [])[1], seen: (html.match(/name="seen" value="([^"]*)"/) || [])[1] });
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT data FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => JSON.parse(r.data));

test('붙여 넣은 글이 주문으로 정리되고 원문이 같이 보인다. AI에는 그 글만 간다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 's1', From: '+821000000301', Body: '입금했어요 문자 손님' });
  ai();
  await shop.browser.post('/orders/read');
  server.aiCalls.length = 0;
  // 넣는 화면에 붙여 넣는 칸이 있다
  const form = await page(shop, '/orders/new');
  assert.ok(form.includes('action="/orders/paste"') && form.includes('name="text"'));
  const res = await shop.browser.post('/orders/paste', { text: TALK });
  assert.equal(res.headers.get('Location'), '/orders?n=pasted');
  const html = await page(shop, '/orders?n=pasted');
  assert.match(html, /붙여 넣은 글을 읽었어요/);
  const card = cards(html).find((c) => c.includes('이순자'));
  assert.ok(card.includes('갈치 2') && card.includes('대전시 가나구 다라로 9') && card.includes('010-0000-0302'));
  assert.ok(card.includes('붙여 넣은 글 보기'), '붙여 넣은 글의 원문을 카드에서 볼 수 있어야 한다');
  assert.ok(card.includes('갈치 2박스 보내주세요'), '원문이 그대로 보여야 한다');
  assert.equal(card.includes('보낸 번호로 채움'), false, '보낸 번호가 없는 글이다');
  assert.equal(card.includes('href="sms:') || card.includes('href="tel:'), false, '번호가 없는 글에는 문자·전화 단추를 달지 않는다');
  assert.match(html, /대한통운 파일 만들기 \(1건\)/);
  // AI에는 붙여 넣은 글만, 붙여 넣은 글이라는 안내와 함께 간다
  assert.equal(server.aiCalls.length, 1);
  const sent = JSON.stringify(server.aiCalls[0].payload);
  assert.ok(sent.includes('갈치 2박스 보내주세요'));
  assert.ok(sent.includes('복사해 붙여 넣은 글'), '붙여 넣은 글이라고 AI에게 알려야 한다');
  assert.ok(sent.includes('손님 번호: 알 수 없음'));
  assert.equal(sent.includes('입금했어요 문자 손님'), false, '다른 손님의 문자가 같이 갔다');
  assert.equal(sent.includes(shop.apiKey) || sent.includes(shop.signing), false);
  // DB에는 원문 그대로, 종류는 paste로 쌓인다
  const stored = (await shop.stored()).find((m) => m.type === 'paste');
  assert.equal(stored.body, TALK);
  assert.equal(stored.source, 'paste');
  assert.match(stored.from_no, /^p[a-z0-9]+$/);
});

test('글에 전화번호가 없으면 번호를 지어내지 않고 빈칸으로 둔다. 채우기 전에는 파일을 만들 수 없다', opts, async () => {
  const shop = await server.makeShop();
  ai({ pasted: answer([order({ recipient_phone: '' })]) });
  await shop.browser.post('/orders/paste', { text: '갈치 2박스 대전시 가나구 다라로 9 이순자' });
  const html = await page(shop);
  const card = cards(html).find((c) => c.includes('이순자'));
  assert.ok(card.includes('전화번호 없음'));
  assert.match(html, /빈칸이 있는 주문 1건/);
  assert.equal(closeForm(html).seen, undefined, '막힌 화면에는 누를 수 있는 마감 단추가 없다');
  // 번호를 채우면 나간다
  const id = (await orderRows(shop))[0].id;
  await shop.browser.post(`/orders/${id}/edit`, { phone: '010-0000-0302' });
  const res = await shop.browser.post('/orders/close', closeForm(await page(shop)));
  assert.equal(res.headers.get('Location'), '/orders/done/1?new=1');
  assert.ok((await page(shop, '/orders/done/1')).includes('010-0000-0302'));
  // 붙여 넣은 글도 정리가 끝난 것으로 넘어간다
  assert.ok((await shop.stored()).every((m) => m.settled === 1));
});

test('같은 글을 두 번 넣어도 한 번만 들어간다 (주문이 두 번 생기지 않게)', opts, async () => {
  const shop = await server.makeShop();
  ai();
  await shop.browser.post('/orders/paste', { text: TALK });
  // 단추를 두 번 눌렀거나, 같은 글을 또 붙여 넣었다. 줄 끝의 빈칸이나 줄바꿈 모양이 달라도 같은 글이다.
  const again = await shop.browser.post('/orders/paste', { text: `${TALK.replace(/\n/g, '\r\n')}  \n` });
  assert.equal(again.headers.get('Location'), '/orders?n=pastedup');
  assert.match(await page(shop, '/orders?n=pastedup'), /같은 글이 오늘 이미 들어와 있어요/);
  assert.equal((await shop.stored()).length, 1);
  assert.equal((await orderRows(shop)).length, 1);
  assert.equal(server.aiCalls.length, 1, '같은 글을 AI에게 두 번 물었다');
  // 내용이 다른 글은 따로 들어간다
  ai({ pasted: answer([order({ recipient_name: '박민수', recipient_phone: '010-0000-0306', address: '부산시 마바구 사아로 7', items: '대하 1' })]) });
  await shop.browser.post('/orders/paste', { text: '대하 1키로 부산시 마바구 사아로 7 박민수 010-0000-0306' });
  assert.equal((await shop.stored()).length, 2);
  assert.deepEqual((await orderRows(shop)).map((r) => r.name).sort(), ['박민수', '이순자']);
});

test('글을 읽지 못하면 먼저 볼 것에 남는다. 다시 읽거나, 글을 보면서 직접 넣거나, 넘길 수 있다', opts, async () => {
  const shop = await server.makeShop();
  ai({ pasted: new Error('잠깐 밀림') });
  const res = await shop.browser.post('/orders/paste', { text: TALK });
  assert.equal(res.headers.get('Location'), '/orders?n=pastefail#first');
  let html = await page(shop, '/orders?n=pastefail');
  assert.match(html, /붙여 넣은 글을 읽지 못했어요\. 글은 먼저 볼 것에 남겨 두었어요/);
  const first = section(html, 'first');
  assert.ok(first.includes('붙여 넣은 글') && first.includes('갈치 2박스 보내주세요'), '읽지 못한 글의 원문이 보여야 한다');
  assert.match(html, /읽지 못한 문자 1명/, '읽지 못한 글이 남아 있으면 파일을 만들 수 없다');
  const key = first.match(/name="key" value="(p[a-z0-9]+)"/)[1];
  // 글을 보면서 직접 넣는 화면
  const manual = await page(shop, `/orders/new?from=${key}`);
  assert.ok(manual.includes('갈치 2박스 보내주세요') && manual.includes(`name="key" value="${key}"`));
  // 다시 읽기
  ai();
  const reread = await shop.pressThread('reread', key);
  assert.match(reread.headers.get('Location'), /n=read&r=1&f=0/);
  html = await page(shop);
  assert.ok(cards(html).some((c) => c.includes('이순자') && c.includes('갈치 2')));
  assert.match(html, /대한통운 파일 만들기 \(1건\)/);

  // 넘기기: 다른 가게에서, 읽지 못한 글을 사람이 보고 넘긴다
  const other = await server.makeShop();
  ai({ pasted: new Error('읽기 거절') });
  await other.browser.post('/orders/paste', { text: '저번이랑 같게 하나 더요' });
  const otherKey = section(await page(other), 'first').match(/name="key" value="(p[a-z0-9]+)"/)[1];
  assert.equal((await other.pressThread('skip', otherKey)).headers.get('Location'), '/orders?n=skipped');
  assert.equal((await page(other)).includes('읽지 못한 문자 1명'), false);
});

test('빈 글은 받지 않는다. 너무 긴 글은 잘라서 받지 않고, 아무것도 넣지 않았다고 알린다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  assert.equal((await shop.browser.post('/orders/paste', { text: '   \n  ' })).headers.get('Location'), '/orders?n=pasteempty');
  assert.equal((await shop.browser.post('/orders/paste', {})).headers.get('Location'), '/orders?n=pasteempty');
  assert.equal((await shop.stored()).length, 0);
  // 정해 둔 길이(4000자)까지는 그대로 받는다
  await shop.browser.post('/orders/paste', { text: '가'.repeat(4000) });
  assert.equal((await shop.stored())[0].body.length, 4000);
  // 그보다 길면 잘라서 받지 않는다. 자르면 뒤쪽의 주문이 말없이 빠진다.
  const long = await shop.browser.post('/orders/paste', { text: `${'갈치 2 김영희 서울시 가나구 다라로 12\n'.repeat(200)}맨 끝 주문: 전복 1 박철수 부산시 마바구 사아로 7` });
  assert.equal(long.headers.get('Location'), '/orders?n=pastelong');
  assert.equal((await shop.stored()).length, 1, '긴 글은 한 글자도 넣지 않는다');
  assert.equal(server.aiCalls.length, 1, '넣지 않은 글은 AI에게 보내지도 않는다');
  const page = await (await shop.browser.get('/orders?n=pastelong')).text();
  assert.ok(page.includes('붙여 넣은 글이 너무 길어요. 한 번에 4,000자까지 넣을 수 있어요. 아무것도 넣지 않았어요.'));
  // 붙여 넣는 칸이 브라우저에서 글을 잘라 버리지 않는다 (maxlength가 있으면 붙여 넣을 때 말없이 잘린다)
  const form = await (await shop.browser.get('/orders/new')).text();
  assert.match(form, /<textarea name="text" rows="7" required>/);
  assert.ok(form.includes('한 번에 4,000자까지 넣을 수 있어요'));
  // 터무니없이 긴 글은 아무것도 하지 않고 그렇다고 알린다
  const huge = await shop.browser.post('/orders/paste', { text: '가'.repeat(30000) });
  assert.equal(huge.status, 413);
  assert.equal((await shop.stored()).length, 1);
});

test('붙여 넣은 글은 문자함에도 원문으로 보인다. 받은 문자 건수에는 넣지 않는다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 's1', From: '+821000000301', Body: '문자로 온 주문' });
  ai();
  await shop.browser.post('/orders/paste', { text: TALK });
  const html = await page(shop, '/');
  assert.match(html, /받은 문자 1건 · 붙여 넣은 글 1건/);
  const msgs = html.split('<article class="msg">').slice(1).map((c) => c.split('</article>')[0]);
  const pasted = msgs.find((c) => c.includes('갈치 2박스 보내주세요'));
  assert.ok(pasted.includes('<span class="phone">붙여 넣은 글</span>'));
  assert.equal(pasted.includes('href="sms:') || pasted.includes('href="tel:') || pasted.includes('data-copy'), false);
  assert.ok(msgs.find((c) => c.includes('문자로 온 주문')).includes('href="sms:01000000301"'));
});

test('붙여 넣은 글은 다른 가게에 보이지 않는다. 로그인 없이, 또는 다른 사이트에서는 넣을 수 없다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  ai();
  await a.browser.post('/orders/paste', { text: TALK });
  for (const path of ['/', '/orders']) assert.equal((await page(b, path)).includes('갈치 2박스 보내주세요'), false);
  assert.equal((await b.stored()).length, 0);
  // 다른 가게가 그 글의 이름표를 알아도 건드릴 수 없다
  const key = (await a.stored())[0].from_no;
  assert.equal((await b.pressThread('skip', key)).headers.get('Location'), '/orders?n=gone');
  assert.equal((await page(b, `/orders/new?from=${key}`)).includes('갈치 2박스'), false);
  // 로그인 없이, 다른 사이트에서
  assert.equal((await server.browser().post('/orders/paste', { text: '몰래 넣는 글' })).status, 401);
  assert.equal((await a.browser.post('/orders/paste', { text: '몰래 넣는 글' }, 'https://evil.example')).status, 403);
  assert.equal((await a.stored()).length, 1);
});

test('붙여 넣은 글에 섞인 코드는 글자로만 보인다', opts, async () => {
  const shop = await server.makeShop();
  const evil = '<script>alert(1)</script><img src=x onerror=alert(2)> 갈치 1';
  ai({ pasted: answer([order({ items: '<b>갈치</b> 1', recipient_name: '<i>이순자</i>' })]) });
  await shop.browser.post('/orders/paste', { text: evil });
  for (const path of ['/', '/orders']) {
    const html = await page(shop, path);
    assert.equal(html.includes('<script>alert(1)') || html.includes('<img src=x') || html.includes('<b>갈치</b>') || html.includes('<i>이순자</i>'), false, `${path}에 코드가 그대로 들어갔다`);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  }
});

test('AI 키가 없어도 붙여 넣은 글은 남는다. 직접 보고 주문을 넣을 수 있다', opts, async () => {
  const shop = await server.makeShop();
  const call = server.env.AI_CALL;
  delete server.env.AI_CALL;
  try {
    const res = await shop.browser.post('/orders/paste', { text: TALK });
    assert.equal(res.headers.get('Location'), '/orders?n=nokey#first');
    const html = await page(shop);
    assert.ok(section(html, 'first').includes('갈치 2박스 보내주세요'));
    assert.equal((await shop.stored()).length, 1);
    assert.equal((await server.rawDb.prepare('SELECT COUNT(*) AS n FROM reads WHERE shop_id = ?').bind(shop.id).first()).n, 0, '읽지 못한 것으로 굳히면 안 된다');
  } finally {
    server.env.AI_CALL = call;
  }
});

test('통신 업체가 문자의 종류를 paste라고 적어 보내도 붙여 넣은 글로 치지 않는다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'odd', From: '+821000000311', Type: 'paste', Body: '종류가 이상한 문자' });
  const stored = (await shop.stored())[0];
  assert.deepEqual([stored.type, stored.from_no, stored.source], ['sms', '01000000311', 'hook']);
  assert.ok((await page(shop, '/')).includes('href="sms:01000000311"'));
});
