// 네 번째 검증(12-14)의 캡처와 주소록 쪽 지적을 서버(화면과 요청)로 본다. 지킬 것:
//   지난 엑셀의 칸을 잘못 골라, 주문한 사람의 번호에 다른 사람의 주소를 기억하지 않는다
//   올리는 순서가 달라도 주소록의 결과가 같다
//   +82 모양으로 적힌 받는 분 번호의 주소도 찾고 지울 수 있다
//   사라진 캡처를 되살리다 보관소가 실패해도 오류 화면이 아니라 알림으로 답한다. 두 기기에서 같이 되살려도 주문은 한 번이다
//   업체 목록을 끝까지 봤으면 "끝까지 보지 못함"이라고 적지 않고, 끝까지 못 봤으면 문자함 맨 위에 알린다
// 자료는 모두 지어낸 것이다. AI와 통신 업체는 가짜가 답한다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';
import { exportXlsx } from '../../src/core/xlsx.js';
import { EXPORT_HEADERS } from '../../src/core/rows.js';
import { dayOf, addDays } from '../../src/core/util.js';
import { mediaKey } from '../../src/worker/db.js';
import { reconcile } from '../../src/worker/provider.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

/* ---------- 시험 도구 ---------- */

const TODAY = dayOf(Date.now());
const compact = (day) => day.replace(/-/g, '');
const xlsxFile = (name, bytes) => new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
// 줄들을 그대로 한 장의 엑셀로 (첫 줄이 꼭 제목 줄이 아니어도 된다)
const sheet = (rows) => exportXlsx(rows[0], rows.slice(1), 0);
const sendBook = (browser, files) => { const form = new FormData(); for (const f of files) form.append('files', f); return browser.request('/settings/book', { method: 'POST', headers: { Origin: ORIGIN }, body: form }); };
const noticeOf = (html) => { const m = /<p class="notice">([^<]*)<\/p>/.exec(html); return m ? m[1] : ''; };
const upload = async (shop, files) => noticeOf(await (await sendBook(shop.browser, files)).text());
const book = async (shop) => Object.fromEntries((await server.rawDb.prepare('SELECT cust_key, entries FROM book WHERE shop_id = ? ORDER BY cust_key').bind(shop.id).all())
  .results.map((b) => [b.cust_key, JSON.parse(b.entries)]));
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT data FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => JSON.parse(r.data));
const answer = (orders) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '' } }] });
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });

const GIVER = ['박민수', '010-0000-0306'];                         // 주문한 사람 (선물을 보낸 쪽)
const TAKER = ['김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호']; // 받는 사람

/* ---------- 지난 엑셀로 주소록 채우기 ---------- */

for (const [label, rows] of [
  ['큰 제목 "12/1 발송분 | 총 1건"과 빈 줄 아래의 주문자/받는분 표', [['12/1 발송분', '총 1건'], [], ['주문자', '연락처', '받는분', '연락처', '주소', '품목'], [...GIVER, ...TAKER, '갈치 2']]],
  ['큰 제목 "12월 1일 배송 명단 | 날짜" 아래의 보내는분/받는분 표', [['12월 1일 배송 명단', '2026-12-01'], [], ['보내는분', '연락처', '받는분', '연락처', '주소'], [...GIVER, ...TAKER]]],
  ['보낸분 | 연락처 | 수령자 | 연락처 | 주소', [['보낸분', '연락처', '수령자', '연락처', '주소'], [...GIVER, ...TAKER]]],
]) {
  test(`${label}: 주문한 사람의 번호에 받는 사람의 주소를 기억하지 않는다`, opts, async () => {
    const shop = await server.makeShop();
    const notice = await upload(shop, [xlsxFile(`주문서_${compact(addDays(TODAY, -3))}.xlsx`, sheet(rows))]);
    const got = await book(shop);
    assert.equal(got['01000000306'], undefined, `주문한 사람의 번호 아래에 주소가 들어감 · 알림 "${notice}"`);
    assert.deepEqual(Object.keys(got), ['01000000201'], notice);
    assert.equal(got['01000000201'][0].address, TAKER[2]);
    // 주문한 사람이 품목만 보내면 주소가 비어 있어 파일이 막힌다 (받는 사람의 주소가 채워져 나가지 않는다)
    server.ai = async () => answer([{ recipient_name: '', recipient_phone: '', address: '', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '' }]);
    await shop.hook({ MessageId: `g${label.length}`, From: '+821000000306', Body: '갈치 2마리 보내주세요' });
    await shop.browser.post('/orders/read');
    assert.equal((await orderRows(shop))[0].address, '');
  });
}

test('날짜 있는 파일을 옛 것부터 하나씩 올려도 한 번에 올린 것과 주소록이 같다', opts, async () => {
  const line = (addr) => ['갈치 2', '김영희', '010-0000-0201', addr, 1];
  const [A, B, C, D] = [1, 2, 3, 4].map((n) => `서울시 가나구 다라로 ${n}번지`);
  const f = (ago, addr) => xlsxFile(`대한통운_${compact(addDays(TODAY, -ago))}.xlsx`, exportXlsx(EXPORT_HEADERS, [line(addr)], 0));
  // 주소 A는 180일 전에도, 10일 전에도 보냈다 (가장 최근에 보낸 주소). C는 120일 전, B는 90일 전, D는 60일 전.
  const files = [f(180, A), f(120, C), f(90, B), f(10, A), f(60, D)];
  const once = await server.makeShop();
  await upload(once, files);
  const oneByOne = await server.makeShop();
  for (const x of files) await upload(oneByOne, [x]);
  const a = (await book(once))['01000000201'].map((e) => [e.address, e.date]);
  const b = (await book(oneByOne))['01000000201'].map((e) => [e.address, e.date]);
  assert.deepEqual(b, a);
  assert.deepEqual(a.map((x) => x[0]), [A, D, B]);
  assert.equal(a[0][1], addDays(TODAY, -10));
});

test('받는 분 번호가 +82 모양으로 적힌 선물 주문은 0으로 시작하는 번호로 나가고, 그 번호로 찾고 지울 수 있다', opts, async () => {
  const shop = await server.makeShop();
  // 이순자가 김영희에게 보내는 선물 주문. AI가 받는 분 번호를 +82 모양으로 적었다.
  server.ai = async () => answer([{ recipient_name: '김영희', recipient_phone: '+82 10-0000-0201', address: '부산시 사아구 자차로 88 카타빌라 201호', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '' }]);
  await shop.hook({ MessageId: 'g82', From: '+821000000302', Body: '김영희 앞으로 갈치 2 보내주세요' });
  await shop.browser.post('/orders/read');
  const [row] = await orderRows(shop);
  assert.equal(row.phone, '010-0000-0201');
  const page = await (await shop.browser.get('/orders')).text();
  assert.ok(page.includes('action="/orders/close"'), '파일 만들기가 막혀 있다');
  await shop.browser.post('/orders/close', closeForm(page));
  assert.ok(JSON.stringify(await book(shop)).includes('카타빌라'));
  // 예전 판에서 +82 모양 그대로 기억된 주소도 찾고 지운다
  await server.rawDb.prepare('UPDATE book SET entries = replace(entries, ?, ?) WHERE shop_id = ?').bind('010-0000-0201', '+82 10-0000-0201', shop.id).run();
  assert.ok(JSON.stringify(await book(shop)).includes('+82 10-0000-0201'));
  const found = noticeOf(await (await shop.browser.post('/settings/book-find', { phone: '010-0000-0201' })).text());
  assert.match(found, /주소 1개를 찾았어요/);
  await shop.browser.post('/settings/book-drop', { phone: '010-0000-0201' });
  assert.equal(JSON.stringify(await book(shop)).includes('카타빌라'), false);
});

test('번호의 뒤 여덟 자리가 같은 다른 손님의 기록은 그 번호로 찾은 기록에 들지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const entry = (phone, address) => JSON.stringify([{ name: '김영희', phone, address, date: TODAY }]);
  await server.rawDb.prepare('INSERT INTO book (shop_id, cust_key, entries, last_date) VALUES (?, ?, ?, ?), (?, ?, ?, ?)')
    .bind(shop.id, '01000000201', entry('010-0000-0201', '서울시 가나구 다라로 12 301호'), TODAY,
      shop.id, '01100000201', entry('011-0000-0201', '부산시 마바구 사아로 7'), TODAY).run();
  const html = await (await shop.browser.post('/settings/book-find', { phone: '010-0000-0201' })).text();
  assert.match(noticeOf(html), /주소 1개를 찾았어요/);
  assert.equal(html.includes('사아로 7'), false);
  await shop.browser.post('/settings/book-drop', { phone: '010-0000-0201' });
  assert.deepEqual(Object.keys(await book(shop)), ['01100000201']);
});

/* ---------- 사라진 캡처 되살리기 ---------- */

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pic = (seed, size = 300) => { const b = new Uint8Array(size).fill(seed % 251); b.set(PNG_HEAD); b[size - 1] = seed % 256; return b; };
const sendShots = (browser, files) => {
  const form = new FormData();
  files.forEach((bytes, i) => form.append('shots', new File([bytes], `capture${i}.png`, { type: 'image/png' })));
  return browser.request('/orders/shots', { method: 'POST', headers: { Origin: ORIGIN }, body: form });
};
const shotOrder = { recipient_name: '이순자', recipient_phone: '010-0000-0302', address: '대전시 가나구 다라로 9', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '캡처 1에서 읽음' };
function shotAI(out) { server.ai = async (payload, thread) => { if (out instanceof Error) throw out; return thread.shots ? out : answer([]); }; }
// 보관소의 넣기만 바꿔 끼운다 (실패를 흉내 낸다)
async function withPut(put, fn) {
  const real = server.env.MEDIA;
  server.env.MEDIA = { get: (...x) => real.get(...x), head: (...x) => real.head(...x), delete: (...x) => real.delete(...x), list: (...x) => real.list(...x), put: (...x) => put(real, ...x) };
  try { return await fn(); } finally { server.env.MEDIA = real; }
}
// 사진 둘을 올렸는데 읽지 못하고, 보관소에서 사진이 사라진 캡처를 만든다
async function lostShots(seed) {
  const shop = await server.makeShop();
  shotAI(new Error('시험용 오류'));
  const a = pic(seed), b = pic(seed + 1);
  await sendShots(shop.browser, [a, b]);
  const stored = (await shop.stored())[0];
  await server.env.MEDIA.delete(mediaKey(shop.id, stored.id, 0));
  await server.env.MEDIA.delete(mediaKey(shop.id, stored.id, 1));
  shotAI(answer([shotOrder]));
  await shop.pressThread('reread', stored.from_no);
  return { shop, a, b, stored };
}

test('사라진 캡처를 되살리다 보관소가 실패하면 알림으로 답하고, 다시 올리면 되살아난다', opts, async () => {
  const { shop, a, b } = await lostShots(41);
  const res = await withPut((real, key, ...x) => { if (key.endsWith('/1')) throw new Error('시험용 보관소 오류'); return real.put(key, ...x); }, () => sendShots(shop.browser, [a, b]));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/orders?n=shotstore#first');
  assert.ok(noticeOf(await (await shop.browser.get('/orders?n=shotstore')).text()).includes('같은 캡처를 한 번 더 올려 주세요'));
  assert.equal((await orderRows(shop)).length, 0);
  const again = await sendShots(shop.browser, [a, b]);
  assert.equal(again.headers.get('Location'), '/orders?n=shots');
  assert.equal((await orderRows(shop)).length, 1);
});

test('사라진 캡처를 두 기기에서 같이 다시 올려도 주문은 한 번이고, 어느 기기에도 읽지 못했다고 알리지 않는다', opts, async () => {
  const { shop, a, b } = await lostShots(31);
  const [r1, r2] = await Promise.all([sendShots(shop.browser, [a, b]), sendShots(shop.browser, [b, a])]);
  assert.equal((await shop.stored()).length, 1);
  assert.equal((await orderRows(shop)).filter((r) => r.status !== 'drop').length, 1);
  for (const r of [r1, r2]) assert.ok(['/orders?n=shots', '/orders?n=shotdup'].includes(r.headers.get('Location')), r.headers.get('Location'));
});

/* ---------- 업체 목록과 맞춰 보기 ---------- */

const MIN = 60000, DAY = 24 * 3600 * 1000;
const shopRow = (shop) => server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
const listed = (shop, i, at) => ({ messageId: `list-${i}`, status: 'received', type: 'sms', subject: '', to: '07000000001', from: `0100000${String(2000 + (i % 7000))}`,
  body: `목록의 문자 ${i}`, numMedia: 0, mediaUrl: [], direction: 'inbound', accountId: shop.accountId, dateCreated: new Date(at).toISOString() });
function serveList(list) {
  server.outHandler = async (url) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
    return Response.json({ data: list.slice(page * size, (page + 1) * size), meta: { page, pageSize: size, total: list.length } });
  };
}

test('최근 3일의 문자가 401~499건이면 다섯째 쪽에서 기간의 끝을 보고 "끝까지 보지 못함"이라고 적지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  // 최근 3일 안의 문자 450건(6분 간격)과 그보다 오래된 문자 300건
  serveList([
    ...Array.from({ length: 450 }, (_, i) => listed(shop, i, now - i * 6 * MIN)),
    ...Array.from({ length: 300 }, (_, i) => listed(shop, 1000 + i, now - 4 * DAY - i * MIN)),
  ]);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 450);
  assert.equal(res.note, '빠진 문자 450건을 채움 (최근 3일: 업체 목록 450건, 서버 450건)');
  // 문자함 맨 위에 '끝까지 맞춰 보지 못했어요'를 알리지 않는다 (어제 온 문자가 있다는 알림은 따로 나온다)
  assert.equal(/끝까지 맞춰 보지 못했어요/.test((await (await shop.browser.get('/')).text()).split('<nav class="days">')[0]), false);
});

test('최근 문자가 많아 업체 목록을 끝까지 보지 못했으면 문자함 맨 위에 알린다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  serveList(Array.from({ length: 520 }, (_, i) => listed(shop, i, now - i * MIN)));
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.match(res.note, /끝까지 보지 못함/);
  const top = (await (await shop.browser.get('/')).text()).split('<nav class="days">')[0];
  assert.match(top, /끝까지 맞춰 보지 못했어요/);
  assert.match(top, /통신 업체 사이트의 문자 내역/);
});
