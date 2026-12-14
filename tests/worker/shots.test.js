// 캡처 올리기 시험: 카카오톡 같은 대화 화면을 캡처한 사진을 사장이 올려 주문으로 만드는 길.
// 지킬 것: 올린 사진이 그대로 남아 화면에 보인다, AI에는 그 캡처만 사진째 간다, 같은 사진을 또 올려도 주문이 두 번 생기지 않는다,
// 사진이 아닌 파일과 너무 큰 파일은 받지 않는다, 읽지 못한 캡처가 말없이 사라지지 않는다, 다른 가게에 보이지 않는다,
// 기한이 지나면 사진까지 지워진다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';
import { purge } from '../../src/worker/jobs.js';
import { mediaKey } from '../../src/worker/db.js';
import { imageTypeOf, imageSizeOf, base64Of, MAX_SHOTS, MAX_SHOT_BYTES, MAX_SHOT_TALL } from '../../src/worker/shots.js';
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

// 크기가 적힌 지어낸 사진 (첫머리만 진짜 모양). 서버는 첫머리에서 가로와 세로를 읽는다.
const be = (n, bytes) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * (bytes - 1 - i))) & 255);
const le = (n, bytes) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * i)) & 255);
const chars = (s) => [...s].map((c) => c.charCodeAt(0));
const padded = (head, size = 300, seed = 7) => { const b = new Uint8Array(size).fill(seed); b.set(head); return b; };
const sized = {
  png: (w, h, seed) => padded([...PNG_HEAD, ...be(13, 4), ...chars('IHDR'), ...be(w, 4), ...be(h, 4)], 300, seed),
  gif: (w, h) => padded([...chars('GIF89a'), ...le(w, 2), ...le(h, 2)]),
  // 앞에 다른 조각(APP0, 16바이트)이 하나 있고 그 뒤에 크기가 적힌 조각(SOF0)이 온다
  jpeg: (w, h, sof = 0xc0) => padded([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, sof, 0, 17, 8, ...be(h, 2), ...be(w, 2)]),
  webpX: (w, h) => padded([...chars('RIFF'), 0, 0, 0, 0, ...chars('WEBPVP8X'), 10, 0, 0, 0, 0, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3)]),
  webpLossy: (w, h) => padded([...chars('RIFF'), 0, 0, 0, 0, ...chars('WEBPVP8 '), 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, ...le(w, 2), ...le(h, 2)]),
  webpLossless: (w, h) => padded([...chars('RIFF'), 0, 0, 0, 0, ...chars('WEBPVP8L'), 0, 0, 0, 0, 0x2f, ...le(((w - 1) | ((h - 1) << 14)) >>> 0, 4)]),
};

test('사진의 가로와 세로를 파일의 첫머리에서 읽는다. 못 읽으면 모른다고 한다', () => {
  const size = (b) => imageSizeOf(b, imageTypeOf(b));
  assert.deepEqual(size(sized.png(1080, 9000)), { w: 1080, h: 9000 });
  assert.deepEqual(size(sized.gif(640, 480)), { w: 640, h: 480 });
  assert.deepEqual(size(sized.jpeg(725, 1568)), { w: 725, h: 1568 });
  assert.deepEqual(size(sized.jpeg(725, 1568, 0xc2)), { w: 725, h: 1568 }); // 차츰 또렷해지는 JPEG
  assert.deepEqual(size(sized.webpX(1170, 2532)), { w: 1170, h: 2532 });
  assert.deepEqual(size(sized.webpLossy(360, 780)), { w: 360, h: 780 });
  assert.deepEqual(size(sized.webpLossless(1080, 2400)), { w: 1080, h: 2400 });
  // 크기가 적힌 조각이 없는 JPEG, 크기가 0인 사진, 너무 짧은 것, 모르는 종류
  assert.equal(size(pic(2, 500, JPG_HEAD)), null);
  assert.equal(size(sized.jpeg(725, 1568, 0xc4)), null); // 크기 조각이 아닌 조각(표)
  assert.equal(size(sized.png(0, 100)), null);
  assert.equal(imageSizeOf(new Uint8Array(12), 'image/png'), null);
  assert.equal(imageSizeOf(sized.png(10, 10), 'text/plain'), null);
});

test('길게 이어 찍은 캡처는 받지 않고 한 장씩 올리라고 알린다 (줄이면 글자가 뭉개진다)', opts, async () => {
  const shop = await server.makeShop();
  ai();
  const to = async (files) => (await upload(shop.browser, files)).headers.get('Location');
  assert.equal(await to([sized.png(1080, 9000)]), '/orders?n=shottall');
  assert.equal(await to([pic(1), sized.jpeg(1080, 9000)]), '/orders?n=shottall'); // 한 장만 길어도
  assert.equal(await to([sized.png(1000, 1000 * MAX_SHOT_TALL + 1)]), '/orders?n=shottall');
  assert.equal((await shop.stored()).length, 0);
  assert.equal(server.aiCalls.length, 0);
  assert.equal((await server.env.MEDIA.list({ prefix: `${shop.id}/` })).objects.length, 0);
  assert.ok((await page(shop, '/orders?n=shottall')).includes('길게 이어 찍은 캡처는 글자가 작아져서 읽을 수 없어요. 화면 한 장씩 캡처해서 올려 주세요. 아무것도 넣지 않았어요.'));
  // 기준까지는 받는다. 화면 코드가 나눈 조각(가로의 2배)과 가장 긴 폰 화면(2.6배쯤)도, 가로로 넓은 사진도 받는다
  assert.equal(await to([sized.png(1000, 1000 * MAX_SHOT_TALL, 11)]), '/orders?n=shots');
  assert.equal(await to([sized.png(784, 1568, 12), sized.png(1080, 2808, 13), sized.png(3000, 500, 14)]), '/orders?n=shots');
  // 넣는 화면이 길게 찍은 캡처는 나눠서 올라간다고 알린다
  assert.ok((await page(shop, '/orders/new')).includes('길게 이어 찍은 캡처는 글자가 보이게 여러 장으로 나눠서 올라가요'));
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

test('사진이 사라져 읽지 못한 캡처는 같은 캡처를 다시 올리면 되살아나고 바로 다시 읽힌다 (고른 순서가 달라도)', opts, async () => {
  const shop = await server.makeShop();
  ai({ shots: new Error('시험용 오류') });
  const a = pic(71), b = pic(72, 500, JPG_HEAD);
  await upload(shop.browser, [a, b]);
  const stored = (await shop.stored())[0];
  await server.env.MEDIA.delete(mediaKey(shop.id, stored.id, 1));
  ai();
  await shop.pressThread('reread', stored.from_no);
  assert.ok((await page(shop)).includes('캡처를 다시 올려 주세요'));
  assert.equal(server.aiCalls.length, 0);
  // 안내대로 같은 캡처를 다시 올린다. 이번에는 순서를 바꿔 골랐다.
  // 비어 있는 자리(둘째)에 그 자리의 사진(b)만 다시 둔다. 남아 있는 첫째 자리는 건드리지 않는다.
  // (묶음째 새 순서로 다시 두면, 먼저 올린 쪽이 아직 사진을 두는 중일 때 두 순서가 섞여 한 장이 빠질 수 있다. 12-14 세 번째 검증)
  const puts = [];
  const res = await withMedia((real, key, bytes, o) => {
    puts.push(`${key.split('/').pop()}=${new Uint8Array(bytes)[299] === 71 ? 'a' : 'b'}`);
    return real.put(key, bytes, o);
  }, () => upload(shop.browser, [b, a]));
  assert.equal(res.headers.get('Location'), '/orders?n=shots');
  assert.deepEqual(puts, ['1=b']);
  // 캡처는 여전히 하나이고, 사진 두 장이 다시 있고, 주문은 한 번만 생겼다
  assert.equal((await shop.stored()).length, 1);
  assert.equal((await server.env.MEDIA.list({ prefix: `${shop.id}/` })).objects.length, 2);
  assert.equal((await orderRows(shop)).length, 1);
  // AI에게는 한 번, 사진 두 장이 다 갔다
  assert.equal(server.aiCalls.length, 1);
  // 처음 올린 순서(a, b)로 간다. 길게 이어 찍은 캡처를 나눈 장들은 차례가 바뀌면 안 된다.
  const sent = imagesIn(server.aiCalls[0].payload).map((i) => i.source.data);
  assert.deepEqual(sent, [Buffer.from(a).toString('base64'), Buffer.from(b).toString('base64')]);
  // 보관소의 자리와 사진 줄(종류, 크기)은 처음 올린 순서 그대로다. 화면에서 열면 그 사진이 그 종류로 나온다
  assert.deepEqual((await mediaRows(shop)).map((m) => [m.idx, m.status, m.content_type, m.size]), [[0, 'stored', 'image/png', 300], [1, 'stored', 'image/jpeg', 500]]);
  for (const [i, bytes, type] of [[0, a, 'image/png'], [1, b, 'image/jpeg']]) {
    const shown = await shop.browser.get(`/m/${stored.id}/${i}`);
    assert.equal(shown.headers.get('Content-Type'), type);
    assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), bytes);
  }
  const html = await page(shop);
  assert.equal(html.includes('올린 캡처를 읽지 못했어요'), false);
  // 또 올리면 이번에는 이미 있는 캡처다
  assert.equal((await upload(shop.browser, [a, b])).headers.get('Location'), '/orders?n=shotdup');
  assert.equal(server.aiCalls.length, 1);
});

test('읽지 못하고 있는 캡처만 되살린다. 이미 읽힌 캡처, 정리 끝난 캡처는 다시 올려도 건드리지 않는다. 읽지 못하고 있는 캡처는 사진이 멀쩡해도 다시 읽는다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  const a = pic(73), b = pic(74);
  await upload(shop.browser, [a, b]);
  const stored = (await shop.stored())[0];
  const before = JSON.stringify(await orderRows(shop));
  // 이미 읽힌 캡처: 사진이 없어져도 다시 올린 것으로 덮어쓰지 않는다 (먼저 올린 쪽이 사진을 두는 중일 때 끼어들지 않으려고, 읽지 못한 캡처만 되살린다)
  await server.env.MEDIA.delete(mediaKey(shop.id, stored.id, 0));
  server.aiCalls.length = 0;
  assert.equal((await upload(shop.browser, [b, a])).headers.get('Location'), '/orders?n=shotdup');
  assert.equal(server.aiCalls.length, 0);
  assert.equal(JSON.stringify(await orderRows(shop)), before);
  assert.equal(await server.env.MEDIA.head(mediaKey(shop.id, stored.id, 0)), null);
  assert.deepEqual(new Uint8Array(await (await server.env.MEDIA.get(mediaKey(shop.id, stored.id, 1))).arrayBuffer()), b);
  // 읽기가 실패 중인 캡처는 사진이 멀쩡해도 다시 올리면 다시 읽는다. 사진은 새로 두지 않는다 (12-14 여섯 번째 검증.
  // 전에는 "같은 캡처가 오늘 이미 올라와 있어요"라고만 알려서, 다시 올린 사장이 무엇을 해야 할지 몰랐다)
  ai({ shots: new Error('시험용 오류') });
  const c = pic(75);
  await upload(shop.browser, [c]);
  server.aiCalls.length = 0;
  let puts = 0;
  await withMedia((real, ...x) => { puts += 1; return real.put(...x); }, async () => {
    assert.equal((await upload(shop.browser, [c])).headers.get('Location'), '/orders?n=shotfail#first');
  });
  assert.equal(server.aiCalls.length, 1);
  assert.equal(puts, 0);
  // 정리가 끝난 캡처는 읽지 못한 채 끝났고 사진이 없어도 되살리지 않고 다시 읽지도 않는다 (끝난 것이 다시 살아나지 않게)
  const failed = (await shop.stored()).find((m) => m.id !== stored.id);
  await server.rawDb.prepare('UPDATE messages SET settled = 1, settled_on = ? WHERE shop_id = ? AND id = ?').bind(dayOf(Date.now()), shop.id, failed.id).run();
  await server.env.MEDIA.delete(mediaKey(shop.id, failed.id, 0));
  ai();
  assert.equal((await upload(shop.browser, [c])).headers.get('Location'), '/orders?n=shotdup');
  assert.equal(server.aiCalls.length, 0);
  assert.equal(await server.env.MEDIA.head(mediaKey(shop.id, failed.id, 0)), null);
  assert.equal(JSON.stringify(await orderRows(shop)), before);
});

// 사진 보관소를 감싸서 사진을 두는 일(put)을 엿보거나 실패시킨다. fn이 끝나면 되돌린다.
async function withMedia(put, fn) {
  const real = server.env.MEDIA;
  server.env.MEDIA = { get: (...x) => real.get(...x), head: (...x) => real.head(...x), delete: (...x) => real.delete(...x), list: (...x) => real.list(...x), put: (...x) => put(real, ...x) };
  try { return await fn(); } finally { server.env.MEDIA = real; }
}

test('같은 사진을 순서만 바꿔 두 기기에서 같이 올려도 사진이 섞이지 않는다 (들어간 쪽만 사진을 둔다)', opts, async () => {
  const shop = await server.makeShop();
  ai({ shots: new Error('시험용 오류') }); // 올린 직후의 읽기가 실패해야 나중에 보관소의 사진으로 다시 읽는다
  const a = pic(81), b = pic(82);
  // 두 번째 기기도 같은 가게로 들어와 있다
  const second = server.browser();
  await second.post(await shop.newLink());
  const puts = [];
  const locs = await withMedia(async (real, key, bytes, o) => {
    // 사진 두기를 조금 늦춰 두 요청이 엇갈리게 한다
    await new Promise((r) => setTimeout(r, 30));
    puts.push(`${key.split('/').pop()}=${new Uint8Array(bytes)[299] === 81 ? 'a' : 'b'}`);
    return real.put(key, bytes, o);
  }, async () => (await Promise.all([upload(shop.browser, [a, b]), upload(second, [b, a])])).map((r) => r.headers.get('Location')));
  assert.equal((await shop.stored()).length, 1);
  // 한 요청만 사진을 뒀다 (두 장). 다른 요청은 이미 있는 캡처라는 답을 받았다
  assert.equal(puts.length, 2, puts.join(' '));
  assert.deepEqual([...locs].sort(), ['/orders?n=shotdup', '/orders?n=shotfail#first']);
  const stored = (await shop.stored())[0];
  const kept = [];
  for (const i of [0, 1]) kept.push(new Uint8Array(await (await server.env.MEDIA.get(mediaKey(shop.id, stored.id, i))).arrayBuffer())[299]);
  assert.deepEqual([...kept].sort(), [81, 82], '보관소에 두 사진이 한 장씩 있다');
  // 나중에 다시 읽을 때 AI가 두 사진을 다 받는다
  ai();
  await shop.pressThread('reread', stored.from_no);
  assert.deepEqual(imagesIn(server.aiCalls[0].payload).map((i) => i.source.data).sort(), [Buffer.from(a).toString('base64'), Buffer.from(b).toString('base64')].sort());
});

test('이미 있는 캡처를 또 올리면 보관소에 아무것도 두지 않는다. 받지 않은 올리기는 사진을 남기지 않는다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  const a = pic(83);
  await upload(shop.browser, [a]);
  let puts = 0;
  await withMedia((real, ...x) => { puts += 1; return real.put(...x); }, async () => {
    assert.equal((await upload(shop.browser, [a])).headers.get('Location'), '/orders?n=shotdup');
    assert.equal((await upload(shop.browser, [pic(84), sized.png(1080, 9000)])).headers.get('Location'), '/orders?n=shottall');
  });
  assert.equal(puts, 0);
  assert.equal((await server.env.MEDIA.list({ prefix: `${shop.id}/` })).objects.length, 1);
});

test('사진을 보관소에 두지 못하면 주문 줄을 만들지 않고 읽지 못한 캡처로 남긴다. 다시 올리면 되살아나 읽힌다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  const a = pic(85), b = pic(86);
  // 둘째 사진을 두다가 실패한다
  const res = await withMedia((real, key, ...x) => { if (key.endsWith('/1')) throw new Error('시험용 보관소 오류'); return real.put(key, ...x); }, () => upload(shop.browser, [a, b]));
  assert.equal(res.headers.get('Location'), '/orders?n=shotfail#first');
  // AI에게 묻지 않았고 주문 줄도 없다 (원문 사진 없이 주문만 생기지 않는다). 캡처는 읽지 못한 것으로 남아 파일을 막는다
  assert.equal(server.aiCalls.length, 0);
  assert.equal((await orderRows(shop)).length, 0);
  let html = await page(shop);
  assert.ok(html.includes('올린 캡처를 읽지 못했어요') && html.includes('캡처를 다시 올려 주세요'));
  assert.equal(html.includes('action="/orders/close"'), false);
  // 안내대로 다시 올리면 사진이 다 들어가고 바로 읽힌다
  assert.equal((await upload(shop.browser, [a, b])).headers.get('Location'), '/orders?n=shots');
  assert.equal((await shop.stored()).length, 1);
  assert.equal((await server.env.MEDIA.list({ prefix: `${shop.id}/` })).objects.length, 2);
  assert.equal(server.aiCalls.length, 1);
  assert.equal(imagesIn(server.aiCalls[0].payload).length, 2);
  assert.equal((await orderRows(shop)).length, 1);
});

test('캡처를 보면서 손으로 넣은 줄이 며칠 전에 내보낸 주문과 같으면 표시가 붙어 막힌다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  await upload(shop.browser, [pic(76)]);
  const first = await page(shop);
  const field = (html, name) => (html.match(new RegExp(`name="${name}" value="([^"]*)"`)) || [])[1];
  assert.equal((await shop.browser.post('/orders/close', { at: field(first, 'at'), seen: field(first, 'seen') })).headers.get('Location'), '/orders/done/1?new=1');
  // 내보낸 날을 나흘 전으로 돌린다 (어제와 오늘만 보는 좁은 견주기 밖)
  const old = addDays(dayOf(Date.now()), -4);
  for (const r of (await server.rawDb.prepare('SELECT id, data FROM orders WHERE shop_id = ?').bind(shop.id).all()).results) {
    await server.rawDb.prepare('UPDATE orders SET exported_on = ?, data = ? WHERE shop_id = ? AND id = ?').bind(old, JSON.stringify({ ...JSON.parse(r.data), exportedOn: old }), shop.id, r.id).run();
  }
  // 같은 주문이 든 다른 캡처를 AI가 읽지 못해서, 사장이 사진을 보면서 그대로 적는다
  ai({ shots: new Error('시험용 오류') });
  await upload(shop.browser, [pic(77)]);
  const key = (await shop.stored()).find((m) => !m.settled).from_no;
  const tag = field(await page(shop, `/orders/new?from=${key}`), 'tag');
  await shop.browser.post('/orders/new', { key, items: '갈치 2', name: '이순자', phone: '010-0000-0302', address: '대전시 가나구 다라로 9', boxes: '1', finish: 'done', tag });
  const row = (await orderRows(shop)).find((r) => !r.exported);
  assert.ok(row.marks.includes('maybe_sent'), JSON.stringify(row.marks));
  const html = await page(shop);
  assert.ok(html.includes('이미 내보낸 주문일 수 있음'));
  assert.equal(html.includes('action="/orders/close"'), false);
});

test('사진은 브라우저에 남아도 열 때마다 서버에 다시 묻는다. 나간 뒤에는 열리지 않는다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  const a = pic(78);
  await upload(shop.browser, [a]);
  const stored = (await shop.stored())[0];
  const path = `/m/${stored.id}/0`;
  const shown = await shop.browser.get(path);
  assert.equal(shown.status, 200);
  // 저장은 그 기기에만, 쓰기 전에 꼭 서버에 묻게 한다
  assert.equal(shown.headers.get('Cache-Control'), 'private, no-cache');
  const etag = shown.headers.get('ETag');
  assert.ok(etag && etag.length > 4);
  // 같은 사진을 가지고 있다고 하면 사진을 다시 보내지 않는다
  const same = await shop.browser.request(path, { headers: { 'If-None-Match': etag } });
  assert.equal(same.status, 304);
  assert.equal((await same.arrayBuffer()).byteLength, 0);
  assert.equal(same.headers.get('Cache-Control'), 'private, no-cache');
  // 다른 것을 가지고 있으면 사진을 통째로 보낸다
  const other = await shop.browser.request(path, { headers: { 'If-None-Match': '"abc"' } });
  assert.equal(other.status, 200);
  assert.deepEqual(new Uint8Array(await other.arrayBuffer()), a);
  // 로그인하지 않은 브라우저, 다른 가게는 같은 것을 가지고 있다고 해도 304를 받지 못한다
  assert.notEqual((await server.browser().request(path, { headers: { 'If-None-Match': etag } })).status, 304);
  const stranger = await server.makeShop();
  assert.equal((await stranger.browser.request(path, { headers: { 'If-None-Match': etag } })).status, 404);
  // 보관소에서 사라진 사진은 가지고 있다고 해도 없다고 답한다
  await server.env.MEDIA.delete(mediaKey(shop.id, stored.id, 0));
  assert.equal((await shop.browser.request(path, { headers: { 'If-None-Match': etag } })).status, 404);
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

test('사진 줄의 지문과 맞지 않는 사진으로는 되살리지 않는다 (다른 사진이 제자리가 아닌 곳에 들어가지 않는다)', opts, async () => {
  const shop = await server.makeShop();
  ai({ shots: new Error('시험용 오류') });
  const a = pic(91), b = pic(92);
  await upload(shop.browser, [a, b]);
  const stored = (await shop.stored())[0];
  // 사진 줄에는 사진 내용의 지문이 적혀 있다
  const rows = await mediaRows(shop);
  assert.deepEqual(rows.map((m) => /^[0-9a-f]{64}$/.test(m.url)), [true, true]);
  assert.notEqual(rows[0].url, rows[1].url);
  await server.env.MEDIA.delete(mediaKey(shop.id, stored.id, 0));
  await shop.pressThread('reread', stored.from_no);
  // 지문이 지워진 줄이면 어느 자리의 사진인지 알 수 없다. 아무것도 두지 않는다. 다시 읽어도 빈 자리의 사진이 없어 읽지 못한 채로 남는다.
  await server.rawDb.prepare("UPDATE media SET url = '' WHERE shop_id = ? AND idx = 0").bind(shop.id).run();
  let puts = 0;
  await withMedia((real, ...x) => { puts += 1; return real.put(...x); }, async () => {
    assert.equal((await upload(shop.browser, [b, a])).headers.get('Location'), '/orders?n=shotfail#first');
  });
  assert.equal(puts, 0);
  // 지문이 있으면 빈 자리(첫째)에 첫째 사진(a)이 들어간다
  await server.rawDb.prepare('UPDATE media SET url = ? WHERE shop_id = ? AND idx = 0').bind(rows[0].url, shop.id).run();
  ai();
  assert.equal((await upload(shop.browser, [b, a])).headers.get('Location'), '/orders?n=shots');
  assert.deepEqual(new Uint8Array(await (await server.env.MEDIA.get(mediaKey(shop.id, stored.id, 0))).arrayBuffer()), a);
});
