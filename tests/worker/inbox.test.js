// 문자함 화면과 사진 시험.
// 지킬 것: 받은 문자가 원문 그대로, 빠짐없이, 순서대로 보인다. 문자에 섞여 온 코드가 돌지 않는다.
// 사진을 받을 때 API 키가 모르는 곳으로 가지 않는다.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/server.js';
import { storeMessages } from '../../src/worker/db.js';
import { dayOf, addDays } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };

// 오늘(한국 날짜) 안의 시각을 만든다. 자정 바로 뒤에 돌려도 어제로 넘어가지 않게 한다.
const todayStart = () => Date.parse(`${dayOf(Date.now())}T00:00:00+09:00`);
const at = (secAgo) => new Date(Math.max(todayStart(), Date.now() - secAgo * 1000)).toISOString();
// 화면에서 문자 카드만 잘라 낸다
const cards = (page) => page.split('<article class="msg">').slice(1).map((c) => c.split('</article>')[0]);
// 작은 그림 파일 흉내 (내용은 아무 바이트)
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);

after(() => server && server.stop());

/* ---------- 화면 ---------- */

test('받은 문자가 원문 그대로, 온 순서대로 보이고 건수가 맞는다', opts, async () => {
  const shop = await server.makeShop();
  const bodies = ['첫째 문자: 갈치 2박스', '둘째 문자:\n줄이 바뀐 주소\n가나시 다라로 12', '셋째 문자  빈칸  두 개'];
  // 일부러 늦게 온 것을 먼저 보낸다. 화면은 적힌 시각 순서여야 한다.
  await shop.hook({ Body: bodies[2], From: '+821000000033', Timestamp: at(10) });
  await shop.hook({ Body: bodies[0], From: '+821000000031', Timestamp: at(300) });
  await shop.hook({ Body: bodies[1], From: '+821000000032', Timestamp: at(120) });
  const page = await (await shop.browser.get('/')).text();
  const list = cards(page);
  assert.equal(list.length, 3);
  assert.match(page, /받은 문자 3건/);
  bodies.forEach((b, i) => assert.ok(list[i].includes(`<p class="body">${b}</p>`), `${i + 1}번째 카드가 다르다`));
  assert.ok(list[0].includes('010-0000-0031'));
});

test('문자마다 손님 번호가 채워진 문자 보내기와 전화 걸기 단추가 있다', opts, async () => {
  const shop = await server.makeShop();
  await shop.hook({ From: '+821000000041' });
  const [card] = cards(await (await shop.browser.get('/')).text());
  assert.match(card, /<a class="btn touch" href="sms:01000000041">문자 보내기<\/a>/);
  assert.match(card, /<a class="btn touch" href="tel:01000000041">전화 걸기<\/a>/);
  // PC에서는 번호를 보여 주고 복사할 수 있다
  assert.match(card, /data-copy="010-0000-0041">번호 복사/);
});

test('문자에 섞여 온 코드는 글자로만 보이고 돌지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const evil = '<script>alert(1)</script><img src=x onerror="alert(2)">"\'&';
  await shop.hook({ Body: evil, Subject: '<b>제목</b>', Type: 'lms', From: '"><script>alert(3)</script>' });
  const page = await (await shop.browser.get('/')).text();
  assert.equal(page.includes('<script>alert'), false);
  assert.equal(page.includes('<img src=x'), false);
  assert.equal(page.includes('<b>제목</b>'), false);
  assert.ok(page.includes('&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=&quot;alert(2)&quot;&gt;&quot;&#39;&amp;'));
  assert.ok(page.includes('&lt;b&gt;제목&lt;/b&gt;'));
  // 보낸 번호 자리에 글자가 와도 단추의 주소가 깨지지 않는다. 번호가 아니면 문자·전화 단추를 달지 않는다.
  assert.equal(/href="(sms|tel):[^"]*[^0-9"]/.test(page), false);
  assert.equal(page.includes('href="sms:'), false);
});

test('쪼개져 온 긴 문자는 한 통으로 이어 보이고, 나뉜 그대로도 볼 수 있다. 건수는 받은 그대로 센다', opts, async () => {
  const shop = await server.makeShop();
  const first = '안녕하세요 전복 2박스 주문합니다 받는사람 한지수 010-0000-0051 주소는 가나시 다라구 마바로 12';
  const second = '3번길 45 하늘아파트 301호입니다';
  // 뒤 조각이 먼저 도착해도 적힌 시각으로 줄을 세운다
  await shop.hook({ Body: second, From: '+821000000051', Timestamp: at(59) });
  await shop.hook({ Body: first, From: '+821000000051', Timestamp: at(60) });
  const page = await (await shop.browser.get('/')).text();
  const list = cards(page);
  assert.equal(list.length, 1, '두 조각이 한 통으로 이어지지 않았다');
  assert.ok(list[0].includes(`<p class="body">${first}${second}</p>`));
  assert.match(list[0], /2건으로 나뉘어 온 문자를 이어 붙였어요/);
  assert.ok(list[0].includes(`<p class="piece">${first}</p><p class="piece">${second}</p>`));
  assert.match(page, /받은 문자 2건/);
});

test('사장이 서버에 쌓인 문자 수와 화면에 보이는 문자 수가 같다 (조각을 이은 것까지 세어)', opts, async () => {
  const shop = await server.makeShop();
  for (let i = 0; i < 12; i++) await shop.hook({ Body: `문자 ${i}`, From: `+8210000001${String(i).padStart(2, '0')}`, Timestamp: at(600 - i * 20) });
  const page = await (await shop.browser.get('/')).text();
  const stored = (await shop.stored()).length;
  assert.equal(stored, 12);
  assert.match(page, /받은 문자 12건/);
  // 화면의 조각(이어 붙이기 전) 수를 세면 받은 수와 같다
  const shown = cards(page).reduce((n, c) => n + Math.max(1, (c.match(/<p class="piece">/g) || []).length), 0);
  assert.equal(shown, 12);
});

test('어제 문자는 전날 화면에 보이고, 오늘 화면에는 섞이지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const yesterday = addDays(dayOf(now), -1);
  await storeMessages(server.env, shop.id, [
    { id: 'y-1', from: '01000000061', to: '', type: 'sms', body: '어제 온 문자', media: [], at: Date.parse(`${yesterday}T15:00:00+09:00`) },
    { id: 'y-2', from: '01000000061', to: '', type: 'sms', body: '어제 밤 문자', media: [], at: Date.parse(`${yesterday}T23:59:59+09:00`) },
  ], now);
  await shop.hook({ Body: '오늘 온 문자', Timestamp: at(0) });
  const today = await (await shop.browser.get('/')).text();
  assert.equal(today.includes('어제 온 문자'), false);
  assert.match(today, /오늘 온 문자/);
  assert.match(today, /\(오늘\)/);
  assert.ok(today.includes(`href="/?day=${yesterday}">전날`));
  const prev = await (await shop.browser.get(`/?day=${yesterday}`)).text();
  assert.match(prev, /어제 온 문자/);
  assert.match(prev, /어제 밤 문자/);
  assert.match(prev, /받은 문자 2건/);
  assert.equal(prev.includes('오늘 온 문자'), false);
  // 이상한 날짜나 앞날을 넣으면 오늘을 보여 준다
  for (const day of ['2999-01-01', 'abc', '2026-13-45', "'; DROP TABLE messages; --"]) {
    const page = await (await shop.browser.get(`/?day=${encodeURIComponent(day)}`)).text();
    assert.match(page, /\(오늘\)/, day);
  }
  assert.equal((await shop.stored()).length, 3);
});

test('온 문자가 없으면 없다고 알려 준다', opts, async () => {
  const shop = await server.makeShop();
  const page = await (await shop.browser.get('/')).text();
  assert.match(page, /오늘은 아직 온 문자가 없어요/);
  assert.match(page, /받은 문자 0건/);
});

test('문자 100건이 있는 화면도 DB 질의 몇 번으로 그린다 (무료 한도 50번)', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  await storeMessages(server.env, shop.id, Array.from({ length: 100 }, (_, i) => ({
    id: `bulk-${i}`, from: `0100000${String(1000 + i)}`, to: '', type: 'sms', body: `주문 ${i} 전복 1박스 가나시 다라로 ${i}`, media: [], at: Math.max(todayStart(), now - i * 30000),
  })), now);
  server.counter.db = 0;
  const started = performance.now();
  const page = await (await shop.browser.get('/')).text();
  const ms = performance.now() - started;
  assert.match(page, /받은 문자 100건/);
  assert.ok(server.counter.db <= 5, `질의 ${server.counter.db}번`);
  // 참고로 찍어 둔다: 로컬에서 화면 하나를 그리는 데 걸린 시간 (DB 기다린 시간 포함)
  console.log(`문자 100건 화면: ${ms.toFixed(1)}ms, 질의 ${server.counter.db}번, 글자 ${page.length}`);
});

/* ---------- 사진 ---------- */

test('사진 문자는 사진을 받아 두었다가 문자와 함께 보여 준다', opts, async () => {
  const shop = await server.makeShop();
  server.outCalls.length = 0;
  server.outHandler = async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
  const url = 'https://api.koreaaitel.com/v1/media/abc/0';
  const { params } = await shop.hook({ Type: 'mms', Body: '사진 보내요', NumMedia: '2', MediaUrl0: url, MediaUrl1: 'https://api.claw-ops.com/v1/media/abc/1' });
  // 사진을 받을 때 가게의 API 키를 붙였다
  assert.equal(server.outCalls.length, 2);
  assert.equal(server.outCalls[0].url, url);
  assert.equal(server.outCalls[0].headers.Authorization, `Bearer ${shop.apiKey}`);
  const page = await (await shop.browser.get('/')).text();
  const src = `/m/${params.MessageId}/0`;
  assert.ok(page.includes(`<img src="${src}"`));
  assert.ok(page.includes(`<img src="/m/${params.MessageId}/1"`));
  const img = await shop.browser.get(src);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(img.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(img.headers.get('Cache-Control'), /private/);
  assert.deepEqual(new Uint8Array(await img.arrayBuffer()), JPEG);
  // 화면을 다시 열어도 업체에 사진을 또 받으러 가지 않는다 (1시간에 10번 한도)
  await shop.browser.get('/');
  await shop.browser.get(src);
  assert.equal(server.outCalls.length, 2);
});

test('다른 가게는 사진 주소를 알아도 볼 수 없다', opts, async () => {
  const shop = await server.makeShop();
  const other = await server.makeShop();
  server.outHandler = async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
  const { params } = await shop.hook({ Type: 'mms', NumMedia: '1', MediaUrl0: 'https://api.koreaaitel.com/v1/media/p/0' });
  const src = `/m/${params.MessageId}/0`;
  assert.equal((await shop.browser.get(src)).status, 200);
  assert.equal((await other.browser.get(src)).status, 404);
  assert.equal((await server.fetch(src)).status, 303);
  // 주소에 다른 가게의 보관 위치를 끼워 넣어도 안 된다
  assert.equal((await other.browser.get(`/m/${encodeURIComponent(`../${shop.id}/${params.MessageId}`)}/0`)).status, 404);
  assert.equal((await other.browser.get(`/m/${params.MessageId}/99`)).status, 404);
});

test('모르는 곳을 가리키는 사진 주소에는 API 키를 보내지 않는다', opts, async () => {
  const shop = await server.makeShop();
  server.outCalls.length = 0;
  server.outHandler = async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
  await shop.hook({
    Type: 'mms', NumMedia: '4',
    MediaUrl0: 'https://evil.test/steal', MediaUrl1: 'http://api.koreaaitel.com/v1/media/x/1',
    MediaUrl2: 'https://api.koreaaitel.com.evil.test/x', MediaUrl3: 'not a url',
  });
  assert.equal(server.outCalls.length, 0, '모르는 주소로 요청이 나갔다');
  const page = await (await shop.browser.get('/')).text();
  // 받지 못한 사진을 '받는 중'이라고 하지 않는다
  assert.match(page, /사진을 아직 받지 못했어요/);
  assert.equal(page.includes('사진을 받는 중이에요'), false);
  // 모르는 주소는 우리가 주소 목록을 고치면 풀리는 것이라, 다시 받는 횟수를 쓰지 않고 기다려 둔다
  const kept = (await server.rawDb.prepare('SELECT status, tries, last_error FROM media WHERE shop_id = ? ORDER BY idx').bind(shop.id).all()).results;
  // (주소 모양조차 아닌 마지막 것은 고쳐도 받을 수 없으니 횟수를 쓴다)
  assert.deepEqual(kept.map((m) => [m.status, m.tries]), [['pending', 0], ['pending', 0], ['pending', 0], ['pending', 1]]);
  assert.equal(page.includes('evil.test'), false);
});

test('업체가 사진을 다른 보관소로 넘겨주면 키를 떼고 따라간다', opts, async () => {
  const shop = await server.makeShop();
  server.outCalls.length = 0;
  server.outHandler = async (url) => (url.startsWith('https://api.koreaaitel.com/')
    ? new Response(null, { status: 302, headers: { Location: 'https://storage.example.test/signed/abc' } })
    : new Response(JPEG, { headers: { 'Content-Type': 'image/png' } }));
  const { params } = await shop.hook({ Type: 'mms', NumMedia: '1', MediaUrl0: 'https://api.koreaaitel.com/v1/media/r/0' });
  assert.equal(server.outCalls.length, 2);
  assert.equal(server.outCalls[0].headers.Authorization, `Bearer ${shop.apiKey}`);
  assert.equal(server.outCalls[1].url, 'https://storage.example.test/signed/abc');
  assert.equal(server.outCalls[1].headers.Authorization, undefined, '키가 다른 곳으로 갔다');
  assert.equal((await shop.browser.get(`/m/${params.MessageId}/0`)).headers.get('Content-Type'), 'image/png');
});

test('그림이 아닌 첨부는 화면에서 열리지 않고 내려받기로만 나간다', opts, async () => {
  const shop = await server.makeShop();
  server.outHandler = async () => new Response('<script>alert(1)</script>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  const { params } = await shop.hook({ Type: 'mms', NumMedia: '1', MediaUrl0: 'https://api.koreaaitel.com/v1/media/h/0' });
  const res = await shop.browser.get(`/m/${params.MessageId}/0`);
  assert.equal(res.headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(res.headers.get('Content-Disposition'), 'attachment');
  assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'/);
});

test('사진을 못 받으면 나중에 다시 받고, 여러 번 실패하면 못 받았다고 알려 준다', opts, async () => {
  const { fetchMedia } = await import('../../src/worker/provider.js');
  const shop = await server.makeShop();
  server.outCalls.length = 0;
  server.outHandler = async () => new Response('too many', { status: 429 });
  const { params } = await shop.hook({ Type: 'mms', Body: '사진이 안 받아지는 문자', NumMedia: '1', MediaUrl0: 'https://api.koreaaitel.com/v1/media/f/0' });
  assert.equal(server.outCalls.length, 1);
  const row = () => server.rawDb.prepare('SELECT * FROM media WHERE shop_id = ? AND message_id = ?').bind(shop.id, params.MessageId).first();
  const shopRow = await server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
  assert.equal((await row()).status, 'pending');
  // 문자는 사진이 없어도 바로 보인다
  let page = await (await shop.browser.get('/')).text();
  assert.match(page, /사진이 안 받아지는 문자/);
  assert.match(page, /사진을 아직 받지 못했어요/);
  // 바로 다시 불러도 기다리는 시간 안이면 업체에 가지 않는다
  await fetchMedia(server.env, shopRow, Date.now());
  assert.equal(server.outCalls.length, 1);
  // 시간이 지나 예약 실행이 다시 받는다. 이번에는 된다.
  server.outHandler = async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
  await fetchMedia(server.env, shopRow, Date.now() + 11 * 60 * 1000);
  assert.equal((await row()).status, 'stored');
  assert.equal((await shop.browser.get(`/m/${params.MessageId}/0`)).status, 200);

  // 계속 실패하는 사진은 여섯 번에서 그만둔다 (같은 첨부는 1시간에 10번까지만 받을 수 있다)
  server.outHandler = async () => new Response('gone', { status: 404 });
  const bad = await shop.hook({ Type: 'mms', NumMedia: '1', MediaUrl0: 'https://api.koreaaitel.com/v1/media/g/0' });
  let t = Date.now();
  for (let i = 0; i < 10; i++) { t += 2 * 3600 * 1000; await fetchMedia(server.env, shopRow, t); }
  const failed = await server.rawDb.prepare('SELECT * FROM media WHERE shop_id = ? AND message_id = ?').bind(shop.id, bad.params.MessageId).first();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.tries, 6);
  page = await (await shop.browser.get('/')).text();
  assert.match(page, /사진을 받지 못했어요\. 통신 업체/);
});

test('글 없이 사진만 온 문자도 카드로 보인다', opts, async () => {
  const shop = await server.makeShop();
  server.outHandler = async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
  await shop.hook({ Type: 'mms', Body: '', NumMedia: '1', MediaUrl0: 'https://api.koreaaitel.com/v1/media/o/0', From: '+821000000071' });
  const list = cards(await (await shop.browser.get('/')).text());
  assert.equal(list.length, 1);
  assert.match(list[0], /<img src="\/m\//);
  assert.match(list[0], /010-0000-0071/);
});
