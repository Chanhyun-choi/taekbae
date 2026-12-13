// 캡처 올리기 시험: 카카오톡 같은 대화 화면을 캡처한 사진을 사장이 올려 주문으로 만드는 길.
// 지킬 것: 올린 사진이 그대로 남아 화면에 보인다, AI에는 그 캡처만 사진째 간다, 같은 사진을 또 올려도 주문이 두 번 생기지 않는다,
// 사진이 아닌 파일과 너무 큰 파일은 받지 않는다, 읽지 못한 캡처가 말없이 사라지지 않는다, 다른 가게에 보이지 않는다,
// 기한이 지나면 사진까지 지워진다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';
import { purge } from '../../src/worker/jobs.js';
import { mediaKey } from '../../src/worker/db.js';
import { imageTypeOf, base64Of, MAX_SHOTS, MAX_SHOT_BYTES } from '../../src/worker/shots.js';
import { dayOf, addDays } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const order = (o = {}) => ({ recipient_name: '이순자', recipient_phone: '010-0000-0302', address: '대전시 가나구 다라로 9', items: '갈치 2', box_count: 1, nickname: '순자네', ship_date: '', ship_note: '', flags: [], reason: '캡처 1에서 읽음', ...o });
const answer = (orders, extra = {}) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '', ...extra } }] });
// 가짜 AI: 올린 캡처에는 shots를, 손님 문자에는 sms를 답한다. 값이 Error면 실패한다.
function ai({ shots = answer([order()]), sms = answer([]) } = {}) {
  server.aiCalls.length = 0;
  server.ai = async (payload, thread) => {
    const a = thread.shots ? shots : sms;
    if (a instanceof Error) throw a;
    return a;
  };
}
// 지어낸 사진: 첫머리만 진짜 모양이고 나머지는 채운 값이다 (서버는 첫머리로 종류를 가린다). seed가 다르면 다른 사진이다.
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPG_HEAD = [0xff, 0xd8, 0xff, 0xe0];
const pic = (seed, size = 300, head = PNG_HEAD) => { const b = new Uint8Array(size).fill(seed % 251); b.set(head); b[size - 1] = seed % 256; return b; };
// 사진들을 폼에 실어 올린다 (브라우저가 파일 고르기 폼을 보내는 모양)
const upload = (browser, files, { origin = ORIGIN, name = 'shots' } = {}) => {
  const form = new FormData();
  files.forEach((bytes, i) => form.append(name, new File([bytes], `capture${i}.png`, { type: 'image/png' })));
  return browser.request('/orders/shots', { method: 'POST', headers: origin ? { Origin: origin } : {}, body: form });
};
const page = async (shop, path = '/orders') => (await shop.browser.get(path)).text();
const cards = (html) => html.split('<article class="order').slice(1).map((c) => c.split('</article>')[0]);
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT data FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => JSON.parse(r.data));
const mediaRows = async (shop) => (await server.rawDb.prepare('SELECT * FROM media WHERE shop_id = ? ORDER BY message_id, idx').bind(shop.id).all()).results;
const imagesIn = (payload) => (Array.isArray(payload.messages[0].content) ? payload.messages[0].content : []).filter((b) => b.type === 'image');
const textIn = (payload) => (Array.isArray(payload.messages[0].content) ? payload.messages[0].content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : payload.messages[0].content);

test('사진 종류는 파일의 첫머리로 가린다', () => {
  assert.equal(imageTypeOf(pic(1)), 'image/png');
  assert.equal(imageTypeOf(pic(1, 300, JPG_HEAD)), 'image/jpeg');
  assert.equal(imageTypeOf(new TextEncoder().encode('GIF89a 나머지는 아무 글자')), 'image/gif');
  assert.equal(imageTypeOf(new TextEncoder().encode('RIFF0000WEBP나머지')), 'image/webp');
  assert.equal(imageTypeOf(new TextEncoder().encode('<html><script>alert(1)</script></html>')), '');
  assert.equal(imageTypeOf(new Uint8Array(5)), '');
  // 글자로 바꾼 것이 Node의 것과 같다 (큰 사진도)
  const big = pic(7, 100000);
  assert.equal(base64Of(big), Buffer.from(big).toString('base64'));
});

test('올린 캡처가 주문으로 정리되고 사진이 같이 보인다. AI에는 그 캡처만 사진째 간다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 's1', From: '+821000000301', Body: '입금했어요 문자 손님' });
  ai();
  await shop.browser.post('/orders/read');
  server.aiCalls.length = 0;
  // 넣는 화면에 사진을 올리는 칸이 있다
  const form = await page(shop, '/orders/new');
  assert.ok(form.includes('action="/orders/shots"') && form.includes('enctype="multipart/form-data"') && form.includes('type="file" name="shots"'));
  // 화면 코드가 쓰는 표시: 올리기 전에 줄이기, 한 번에 올리는 한도, 담긴 사진 수를 알리는 자리
  assert.ok(form.includes('data-shrink data-max="10"') && form.includes('data-picked'));
  assert.ok(form.includes('붙여 넣거나(Ctrl+V)'));
  const a = pic(1), b = pic(2, 500, JPG_HEAD);
  const res = await upload(shop.browser, [a, b]);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/orders?n=shots');
  // 문자처럼 쌓였다: 종류는 shot, 사진 두 장은 처음부터 받은 것으로 적혀 있다
  const stored = (await shop.stored()).find((m) => m.type === 'shot');
  assert.ok(stored && stored.source === 'shot' && stored.num_media === 2 && /^s[0-9a-f]{24}$/.test(stored.from_no));
  const media = await mediaRows(shop);
  assert.deepEqual(media.map((m) => [m.message_id, m.idx, m.status, m.content_type, m.size]), [[stored.id, 0, 'stored', 'image/png', 300], [stored.id, 1, 'stored', 'image/jpeg', 500]]);
  // AI에게는 한 번, 그 캡처만 갔다. 사진 두 장이 번호와 함께 실렸고 문자 손님의 글은 없다
  assert.equal(server.aiCalls.length, 1);
  const payload = server.aiCalls[0].payload;
  assert.deepEqual(imagesIn(payload).map((i) => [i.source.media_type, i.source.data]), [['image/png', Buffer.from(a).toString('base64')], ['image/jpeg', Buffer.from(b).toString('base64')]]);
  const said = textIn(payload);
  assert.ok(said.includes('캡처 1') && said.includes('캡처 2') && said.includes('캡처해 올린 사진') && said.includes('손님 번호: 알 수 없음'));
  assert.equal(JSON.stringify(payload).includes('입금했어요'), false);
  // 주문 줄이 생기고, 줄에서 올린 캡처를 펼쳐 볼 수 있다
  const html = await page(shop, '/orders?n=shots');
  assert.ok(html.includes('올린 캡처를 읽었어요'));
  const card = cards(html).find((c) => c.includes('이순자'));
  assert.ok(card.includes('올린 캡처 보기') && card.includes(`src="/m/${stored.id}/0"`) && card.includes(`src="/m/${stored.id}/1"`));
  assert.equal(card.includes('href="sms:') || card.includes('href="tel:'), false);
  // 사진을 열면 올린 그대로 나온다
  const shown = await shop.browser.get(`/m/${stored.id}/1`);
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), b);
  // 문자함에는 '올린 캡처'로 보이고, 받은 문자 건수에는 넣지 않는다 (건수는 업체 목록과 맞아야 한다)
  const inbox = await page(shop, '/');
  assert.match(inbox, /받은 문자 1건 · 올린 캡처 1건/);
  const msg = inbox.split('<article class="msg">').slice(1).map((c) => c.split('</article>')[0]).find((c) => c.includes(`/m/${stored.id}/0`));
  assert.ok(msg.includes('<span class="phone">올린 캡처</span>'));
  assert.equal(msg.includes('href="sms:') || msg.includes('href="tel:') || msg.includes('data-copy'), false);
});

test('캡처를 읽었는데 주문이 하나도 안 나오면 "읽었어요"가 아니라 "찾지 못했어요"라고 알리고 그 캡처로 데려간다', opts, async () => {
  const shop = await server.makeShop();
  ai({ shots: answer([]) });
  const res = await upload(shop.browser, [pic(61)]);
  const key = (await server.rawDb.prepare("SELECT from_no FROM messages WHERE shop_id = ? AND source = 'shot'").bind(shop.id).first()).from_no;
  assert.equal(res.headers.get('Location'), `/orders?n=shotnone#t${key}`);
  assert.ok((await page(shop, '/orders?n=shotnone')).includes('올린 캡처를 읽었는데 주문을 찾지 못했어요'));
  // 주문이 나왔으면 읽었다고 알린다
  ai();
  assert.equal((await upload(shop.browser, [pic(62)])).headers.get('Location'), '/orders?n=shots');
});

test('캡처에서 번호를 읽지 못한 주문은 빈칸이라 파일을 만들 수 없다', opts, async () => {
  const shop = await server.makeShop();
  ai({ shots: answer([order({ recipient_phone: '' })]) });
  await upload(shop.browser, [pic(3)]);
  const rows = await orderRows(shop);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phone, '');
  assert.equal(rows[0].marks.includes('phone_from_sender'), false);
  const html = await page(shop);
  assert.ok(html.includes('전화번호 없음'));
  assert.equal(html.includes('action="/orders/close"'), false); // 막힌 화면에는 누를 단추가 없다
});

test('같은 캡처를 또 올려도 한 번만 들어간다 (고른 순서가 달라도)', opts, async () => {
  const shop = await server.makeShop();
  ai();
  const a = pic(4), b = pic(5);
  assert.equal((await upload(shop.browser, [a, b])).headers.get('Location'), '/orders?n=shots');
  assert.equal((await upload(shop.browser, [a, b])).headers.get('Location'), '/orders?n=shotdup');
  assert.equal((await upload(shop.browser, [b, a])).headers.get('Location'), '/orders?n=shotdup');
  assert.equal((await shop.stored()).length, 1);
  assert.equal((await orderRows(shop)).length, 1);
  assert.equal(server.aiCalls.length, 1);
  assert.ok((await page(shop, '/orders?n=shotdup')).includes('같은 캡처가 오늘 이미 올라와 있어요'));
  // 사진이 하나라도 다르면 다른 캡처다
  assert.equal((await upload(shop.browser, [a, pic(6)])).headers.get('Location'), '/orders?n=shots');
  assert.equal((await shop.stored()).length, 2);
});

test('사진이 아닌 파일, 너무 큰 사진, 너무 많은 사진, 빈 올리기는 받지 않는다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  const to = async (files, o) => (await upload(shop.browser, files, o)).headers.get('Location');
  // 이름과 종류를 사진이라고 적어 보내도, 내용이 사진이 아니면 받지 않는다
  assert.equal(await to([pic(1), new TextEncoder().encode('<html><script>alert(1)</script></html> 사진인 척하는 글')]), '/orders?n=shotkind');
  assert.equal(await to([]), '/orders?n=shotempty');
  assert.equal(await to([new Uint8Array(0)]), '/orders?n=shotempty');
  assert.equal(await to([pic(1)], { name: 'other' }), '/orders?n=shotempty');
  assert.equal(await to(Array.from({ length: MAX_SHOTS + 1 }, (_, i) => pic(i + 10))), '/orders?n=shotmany');
  assert.equal(await to([pic(1, MAX_SHOT_BYTES + 1)]), '/orders?n=shotbig');
  // 한 장씩은 괜찮아도 모두 더해 너무 크면 받지 않는다 (조금 넘는 것도, 많이 넘는 것도)
  assert.equal(await to([pic(1, 3400 * 1024), pic(2, 3400 * 1024), pic(3, 1500 * 1024)]), '/orders?n=shotbig');
  assert.equal(await to([pic(1, 3000 * 1024), pic(2, 3000 * 1024), pic(3, 3000 * 1024)]), '/orders?n=shotbig');
  // 폼이 아닌 내용
  const odd = await shop.browser.request('/orders/shots', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: '폼이 아님' });
  assert.equal(odd.headers.get('Location'), '/orders?n=shotempty');
  // 아무것도 쌓이지 않았고 AI도 부르지 않았다. 사진 보관소에도 남은 것이 없다
  assert.equal((await shop.stored()).length, 0);
  assert.equal(server.aiCalls.length, 0);
  assert.equal((await server.env.MEDIA.list({ prefix: `${shop.id}/` })).objects.length, 0);
  // 알림마다 사장이 읽을 글이 있다
  const said = { shotkind: '읽을 수 없는 파일이 섞여 있어요', shotempty: '올린 사진이 없어요', shotmany: `한 번에 ${MAX_SHOTS}장까지`, shotbig: '사진이 너무 커요' };
  for (const [n, text] of Object.entries(said)) assert.ok((await page(shop, `/orders?n=${n}`)).includes(text), n);
  // 한 장의 한도까지는 받는다
  assert.equal(await to([pic(9, MAX_SHOT_BYTES)]), '/orders?n=shots');
});

test('읽지 못한 캡처는 먼저 볼 것에 남고, 다시 읽히거나 사진을 보면서 직접 넣거나 넘길 수 있다', opts, async () => {
  const shop = await server.makeShop();
  ai({ shots: new Error('시험용 오류') });
  const a = pic(21);
  const res = await upload(shop.browser, [a]);
  assert.equal(res.headers.get('Location'), '/orders?n=shotfail#first');
  const stored = (await shop.stored())[0];
  let html = await page(shop, '/orders?n=shotfail');
  assert.ok(html.includes('올린 캡처를 읽지 못했어요') && html.includes(`src="/m/${stored.id}/0"`));
  assert.equal(html.includes('action="/orders/close"'), false);
  // 사진을 보면서 직접 넣는 화면
  const manual = await page(shop, `/orders/new?from=${stored.from_no}`);
  assert.ok(manual.includes('<h2>올린 캡처</h2>') && manual.includes(`src="/m/${stored.id}/0"`) && manual.includes(`name="key" value="${stored.from_no}"`));
  // 다시 읽기: 이번에는 사진을 보관소에서 꺼내 AI에게 보낸다
  ai();
  const again = await shop.pressThread('reread', stored.from_no);
  assert.match(again.headers.get('Location'), /^\/orders\?n=read&r=1&f=0/);
  assert.deepEqual(imagesIn(server.aiCalls[0].payload).map((i) => [i.source.media_type, i.source.data]), [['image/png', Buffer.from(a).toString('base64')]]);
  assert.equal((await orderRows(shop)).length, 1);
  // 넘기기: 다른 캡처를 못 읽은 채 넘기면 먼저 볼 것에서 빠지고, 캡처는 문자함에 그대로 남는다
  ai({ shots: new Error('시험용 오류') });
  await upload(shop.browser, [pic(22)]);
  const second = (await shop.stored()).find((m) => m.id !== stored.id);
  assert.equal((await shop.pressThread('skip', second.from_no)).headers.get('Location'), '/orders?n=skipped&c=t');
  html = await page(shop);
  assert.equal(html.includes('올린 캡처를 읽지 못했어요'), false);
  assert.ok((await page(shop, '/')).includes(`/m/${second.id}/0`));
});

test('보관소에서 사진이 사라진 캡처는 주문 없음으로 넘어가지 않고 읽지 못한 것으로 남는다', opts, async () => {
  const shop = await server.makeShop();
  ai({ shots: new Error('시험용 오류') });
  await upload(shop.browser, [pic(31), pic(32)]);
  const stored = (await shop.stored())[0];
  // 두 장 가운데 한 장만 사라져도 같다 (남은 한 장만 읽히면 주문이 빠질 수 있다)
  await server.env.MEDIA.delete(mediaKey(shop.id, stored.id, 1));
  ai({ shots: answer([]) });
  await shop.pressThread('reread', stored.from_no);
  assert.equal(server.aiCalls.length, 0); // 사진 없이 AI에게 묻지 않는다
  const html = await page(shop);
  assert.ok(html.includes('올린 캡처를 읽지 못했어요') && html.includes('캡처를 다시 올려 주세요'));
  assert.equal(html.includes('action="/orders/close"'), false);
});

test('올린 캡처는 다른 가게에 보이지 않는다. 로그인 없이, 또는 다른 사이트에서는 올릴 수 없다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  ai();
  await upload(a.browser, [pic(41)]);
  const stored = (await a.stored())[0];
  assert.equal((await a.browser.get(`/m/${stored.id}/0`)).status, 200);
  // 다른 가게는 사진 주소와 이름표를 알아도 볼 수도 건드릴 수도 없다
  assert.equal((await b.browser.get(`/m/${stored.id}/0`)).status, 404);
  for (const path of ['/', '/orders']) assert.equal((await page(b, path)).includes(stored.id), false);
  assert.equal((await b.pressThread('skip', stored.from_no)).headers.get('Location'), '/orders?n=gone');
  assert.equal((await page(b, `/orders/new?from=${stored.from_no}`)).includes(stored.id), false);
  // 로그인 없이 사진을 열 수 없다
  assert.notEqual((await server.browser().get(`/m/${stored.id}/0`)).status, 200);
  // 로그인 없이, 다른 사이트에서 올릴 수 없다
  assert.equal((await upload(server.browser(), [pic(42)])).status, 401);
  assert.equal((await upload(a.browser, [pic(43)], { origin: 'https://evil.example' })).status, 403);
  assert.equal((await a.stored()).length, 1);
  assert.equal((await b.stored()).length, 0);
});

test('기한이 지나면 올린 캡처의 사진까지 지워진다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  await upload(shop.browser, [pic(51), pic(52)]);
  const stored = (await shop.stored())[0];
  assert.equal((await server.env.MEDIA.list({ prefix: `${shop.id}/` })).objects.length, 2);
  // 마감이 끝난 지 오래된 것으로 만든다
  const now = Date.now();
  await server.rawDb.prepare('UPDATE messages SET settled = 1, settled_on = ? WHERE shop_id = ?').bind(addDays(dayOf(now), -30), shop.id).run();
  await purge(server.env, now);
  assert.equal((await shop.stored()).length, 0);
  assert.equal((await mediaRows(shop)).length, 0);
  assert.equal((await server.env.MEDIA.list({ prefix: `${shop.id}/` })).objects.length, 0);
  assert.equal((await shop.browser.get(`/m/${stored.id}/0`)).status, 404);
});

test('서버에 AI 키가 없으면 캡처는 쌓이기만 하고, 읽지 못한 것으로 적히지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const call = server.env.AI_CALL;
  delete server.env.AI_CALL;
  try {
    const res = await upload(shop.browser, [pic(61)]);
    assert.equal(res.headers.get('Location'), '/orders?n=nokey#first');
    assert.equal((await shop.stored()).length, 1);
    const reads = (await server.rawDb.prepare('SELECT * FROM reads WHERE shop_id = ?').bind(shop.id).all()).results;
    assert.equal(reads.length, 0);
    assert.ok((await page(shop)).includes('올린 캡처'));
  } finally {
    server.env.AI_CALL = call;
  }
});

test('통신 업체가 종류를 shot이라고 적어 보내도 손님 문자로 쌓인다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ MessageId: 'odd1', From: '+821000000701', Type: 'shot', Body: '종류가 이상한 문자' });
  const stored = (await shop.stored())[0];
  assert.equal(stored.type, 'sms');
  assert.equal(stored.from_no, '01000000701');
  assert.match(await page(shop, '/'), /받은 문자 1건(?! · 올린 캡처)/);
});
