// 다섯 번째 검증(12-14)의 주소록, 맞춰 보기, 캡처 쪽 지적을 서버(화면과 요청)로 본다. 지킬 것:
//   칸이 어긋난 지난 엑셀로 가게나 주문한 사람의 주소를 받는 분 번호에 기억하지 않는다
//   업체 목록이 최신 것부터 오지 않거나, 시각이 숫자로 오거나, 받은 쪽 칸이 없어도 빠진 문자를 채운다.
//   알아보지 못한 문자가 있으면 "빠진 문자 없음"이라고 적지 않고 문자함 맨 위에 알린다
//   읽지 못한 캡처를 다른 날 다시 올리면 옛 캡처가 되살아난다. 두 기기에서 같이 올려도 주문이 없으면 "읽었어요"라고 하지 않는다
// 앞부분은 검증한 에이전트가 짠 재현 시험을 그대로 옮긴 것이고, 뒷부분은 고친 뒤에 더한 시험이다.
// 자료는 모두 지어낸 것이다. AI와 통신 업체는 가짜가 답한다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';
import { exportXlsx } from '../../src/core/xlsx.js';
import { dayOf, addDays } from '../../src/core/util.js';
import { reconcile } from '../../src/worker/provider.js';
import { readXlsx } from '../../src/core/xlsxread.js';
import { mediaKey } from '../../src/worker/db.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const TODAY = dayOf(Date.now());
const compact = (day) => day.replace(/-/g, '');
const xlsxFile = (name, bytes) => new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
const sheet = (rows) => exportXlsx(rows[0], rows.slice(1), 0);
const sendBook = (browser, files) => { const form = new FormData(); for (const f of files) form.append('files', f); return browser.request('/settings/book', { method: 'POST', headers: { Origin: ORIGIN }, body: form }); };
const noticeOf = (html) => { const m = /<p class="notice">([^<]*)<\/p>/.exec(html); return m ? m[1] : ''; };
const book = async (shop) => Object.fromEntries((await server.rawDb.prepare('SELECT cust_key, entries FROM book WHERE shop_id = ? ORDER BY cust_key').bind(shop.id).all())
  .results.map((b) => [b.cust_key, JSON.parse(b.entries)]));
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT data FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => JSON.parse(r.data));
const answer = (orders) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '' } }] });
const closeForm = (page) => ({ at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] });
const itemsOnly = { recipient_name: '', recipient_phone: '', address: '', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '주소 없이 품목만' };

const SHOP = ['가나수산', '070-0000-0001', '부산시 가나구 다라로 1'];
const TAKER = ['김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호'];

/* ---------- 주소록: 틀린 주소가 노란 표시만 달고 파일로 나간다 ---------- */

test('묶음 제목이 한 칸 밀린 지난 엑셀을 올려도, 그 단골이 품목만 보냈을 때 가게 주소가 채워지지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const rows = [['보내는분', '', '', '받는분', '', '', ''], ['번호', '이름', '연락처', '주소', '이름', '연락처', '주소'], ['1', ...SHOP, ...TAKER]];
  const notice = noticeOf(await (await sendBook(shop.browser, [xlsxFile(`접수_${compact(addDays(TODAY, -3))}.xlsx`, sheet(rows))])).text());
  const got = await book(shop);
  // 받는 분 번호 아래에는 받는 분의 주소만 있어야 한다 (못 읽었으면 아무것도 없어야 한다). 끝까지 가 보고 한꺼번에 알린다.
  const remembered = (got['01000000201'] || []).map((e) => e.address).join(', ');
  server.ai = async () => answer([itemsOnly]);
  await shop.hook({ MessageId: 'v6-b1', From: '+821000000201', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  const [row] = await orderRows(shop);
  const page = await (await shop.browser.get('/orders')).text();
  if (row.address === SHOP[2]) {
    const open = page.includes('action="/orders/close"');
    let sent = '';
    if (open) {
      const res = await shop.browser.post('/orders/close', closeForm(page));
      const m = /\/orders\/done\/(\d+)/.exec(res.headers.get('Location') || '');
      const file = m ? await (await shop.browser.get(`/orders/file/${m[1]}`)).arrayBuffer() : null;
      if (file && file.byteLength > 100) sent = JSON.stringify(await readXlsx(new Uint8Array(file)));
    }
    assert.fail(`기억한 주소 "${remembered}" (알림 "${notice}") → 손님 주문 줄에 가게 주소가 채워짐: 표시 ${JSON.stringify(row.marks)}, 파일 만들기 ${open ? '막히지 않음' : '막힘'}${sent.includes(SHOP[2]) ? `, 파일에 가게 주소가 나감: ${sent.slice(0, 200)}` : ''}`);
  }
  assert.ok(!remembered || remembered === TAKER[2], `받는 분 번호 아래에 기억한 주소: ${remembered}`);
});

test('묶음 제목을 가운데 칸에 적은 지난 엑셀을 올려도, 주문한 사람이 품목만 보냈을 때 선물 받은 사람의 주소와 이름이 채워지지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const rows = [['', '', '', '송화인', '', '', '', '받으실 분', ''],
    ['주문번호', '구매자이름', 'HP', '주소지', '상세주소', '받는이이름', '전화', '배송주소', '상세'],
    ['20261201-0001', '박민수', '010-0000-0306', '부산시 마바구 사아로 7', '2층', '김영희', '010-0000-0201', '서울시 가나구 다라로 12', '301호']];
  await sendBook(shop.browser, [xlsxFile(`선물_${compact(addDays(TODAY, -3))}.xlsx`, sheet(rows))]);
  const mem = JSON.stringify((await book(shop))['01000000306'] || null);
  // 주문한 사람(박민수)이 자기 앞으로 품목만 보낸다
  server.ai = async () => answer([itemsOnly]);
  await shop.hook({ MessageId: 'v6-g1', From: '+821000000306', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  const [row] = await orderRows(shop);
  const open = (await (await shop.browser.get('/orders')).text()).includes('action="/orders/close"');
  assert.equal(row.address, '', `주문한 사람 번호 아래에 기억한 것 ${mem} → 주문 줄: 이름 ${row.name}, 주소 ${row.address}, 표시 ${JSON.stringify(row.marks)}, 파일 만들기 ${open ? '막히지 않음' : '막힘'}`);
});

/* ---------- 업체 목록과 맞춰 보기 ---------- */

const MIN = 60000, DAY = 24 * 3600 * 1000;
const shopRow = (shop) => server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
const item = (shop, i, at, over = {}) => ({ messageId: `v6-${i}`, status: 'received', type: 'sms', subject: '', to: '07000000001', from: `0100000${String(2000 + (i % 7000))}`,
  body: `목록의 문자 ${i}`, numMedia: 0, mediaUrl: [], direction: 'inbound', accountId: shop.accountId, dateCreated: new Date(at).toISOString(), ...over });
function serveList(list) {
  server.outHandler = async (url) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
    return Response.json({ data: list.slice(page * size, (page + 1) * size), meta: { page, pageSize: size, total: list.length } });
  };
}
const topOf = async (shop) => (await (await shop.browser.get('/')).text()).split('<nav class="days">')[0];

test('업체 목록의 첫 쪽에 3일보다 오래된 문자가 하나 끼어 있어도 뒤쪽의 빠진 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  // 최근 문자 250건(최신 것부터)인데 50번째 자리에 날짜가 오래된 문자 하나가 끼어 있다 (목록이 날짜가 아닌 다른 순서로 정렬된 경우)
  const list = Array.from({ length: 250 }, (_, i) => item(shop, i, now - i * 5 * MIN));
  list[50] = item(shop, 50, now - 5 * DAY);
  serveList(list);
  const res = await reconcile(server.env, await shopRow(shop), now);
  const top = await topOf(shop);
  assert.ok(res.added === 249 || /끝까지 보지 못함|맞춰 보지 못함/.test(res.note) || /빠진 문자가 있을 수 있어요/.test(top),
    `채운 문자 ${res.added}건 / 최근 문자 249건, 결과 줄 "${res.note}", 문자함 맨 위 알림 ${/notice/.test(top) ? '있음' : '없음'}`);
});

test('업체 목록이 오래된 것부터 와도(첫 쪽에 오래된 문자와 최근 문자가 섞임) 뒤쪽의 최근 문자를 채운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = [...Array.from({ length: 60 }, (_, i) => item(shop, 1000 + i, now - 5 * DAY + i * MIN)), ...Array.from({ length: 200 }, (_, i) => item(shop, i, now - 2 * DAY + i * 5 * MIN))];
  serveList(list);
  const res = await reconcile(server.env, await shopRow(shop), now);
  const top = await topOf(shop);
  assert.ok(res.added === 200 || /끝까지 보지 못함|맞춰 보지 못함/.test(res.note) || /빠진 문자가 있을 수 있어요/.test(top),
    `채운 문자 ${res.added}건 / 최근 문자 200건, 결과 줄 "${res.note}"`);
});

test('업체 목록의 시각(dateCreated)이 숫자(밀리초)로 와도 "빠진 문자 없음"이라고 잘못 적지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  serveList(Array.from({ length: 5 }, (_, i) => item(shop, i, now - i * MIN, { dateCreated: now - i * MIN })));
  const res = await reconcile(server.env, await shopRow(shop), now);
  const top = await topOf(shop);
  assert.ok(res.added === 5 || !/^빠진 문자 없음/.test(res.note) || /빠진 문자가 있을 수 있어요/.test(top),
    `목록에 문자 5건이 있었는데 채운 문자 ${res.added}건, 결과 줄 "${res.note}", 문자함 맨 위 알림 ${/notice/.test(top) ? '있음' : '없음'}`);
});

test('업체 목록에 받은 쪽(direction) 칸이 없어도 "빠진 문자 없음"이라고 잘못 적지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  serveList(Array.from({ length: 5 }, (_, i) => { const m = item(shop, i, now - i * MIN); delete m.direction; return m; }));
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.ok(res.added === 5 || !/^빠진 문자 없음/.test(res.note), `목록에 문자 5건, 채운 문자 ${res.added}건, 결과 줄 "${res.note}"`);
});

test('(버틴 것) 시각이 같은 문자가 쪽 경계에 걸려도, 쪽을 넘기는 사이에 새 문자가 와서 목록이 밀려도 빠지지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  // 같은 시각의 문자 30건이 첫 쪽 끝과 둘째 쪽 앞에 걸친다
  let list = Array.from({ length: 180 }, (_, i) => item(shop, i, i >= 85 && i < 115 ? now - 100 * MIN : now - i * MIN));
  list.sort((a, b) => Date.parse(b.dateCreated) - Date.parse(a.dateCreated));
  let calls = 0;
  server.outHandler = async (url) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
    // 첫 쪽을 준 뒤에 새 문자 3건이 맨 앞에 들어온다
    if (calls++ === 1) list = [...Array.from({ length: 3 }, (_, i) => item(shop, 900 + i, now + i)), ...list];
    return Response.json({ data: list.slice(page * size, (page + 1) * size), meta: { page, pageSize: size, total: list.length } });
  };
  const res = await reconcile(server.env, await shopRow(shop), now);
  const have = new Set((await shop.stored()).map((m) => m.id));
  const missed = Array.from({ length: 180 }, (_, i) => `v6-${i}`).filter((id) => !have.has(id));
  assert.deepEqual(missed, [], res.note);
});

/* ---------- 손님 한 명 찾기와 지우기 ---------- */

test('손님 한 명 찾기와 지우기: 여러 모양으로 적힌 번호와 선물 주소를 놓치지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const e = (phone, address) => ({ name: '김영희', phone, address, date: TODAY });
  const ins = (key, entries) => server.rawDb.prepare('INSERT INTO book (shop_id, cust_key, entries, last_date) VALUES (?, ?, ?, ?)').bind(shop.id, key, JSON.stringify(entries), TODAY).run();
  // 그 번호로 주문한 손님의 기록
  await ins('01000000201', [e('010-0000-0201', '서울시 가나구 다라로 12 301호')]);
  // 다른 손님들이 그 번호의 사람에게 보낸 선물 주소 (예전 판이 적어 둔 여러 모양의 번호)
  const shapes = ['+82 10-0000-0201', '+82-10-0000-0201', '+821000000201', '010 0000 0201', '010.0000.0201', '(010) 0000-0201', '01000000201'];
  for (let i = 0; i < shapes.length; i++) {
    await ins(`0100000030${i}`, [e(shapes[i], `부산시 마바구 사아로 ${i + 1}`), e(`010-0000-030${i}`, `대전시 가나구 다라로 ${i + 1}`)]);
  }
  const html = await (await shop.browser.post('/settings/book-find', { phone: '+82 10 0000 0201' })).text();
  const notice = noticeOf(html);
  assert.match(notice, new RegExp(`주소 ${1 + shapes.length}개를 찾았어요`), notice);
  await shop.browser.post('/settings/book-drop', { phone: '010-0000-0201' });
  const left = JSON.stringify(await book(shop));
  assert.equal(/사아로/.test(left), false, '선물 주소가 남음');
  assert.equal(/다라로 12 301호/.test(left), false);
  // 보낸 손님들의 다른 주소는 남는다
  for (let i = 0; i < shapes.length; i++) assert.ok(left.includes(`대전시 가나구 다라로 ${i + 1}`));
});


const shotOrder = (o = {}) => ({ recipient_name: '이순자', recipient_phone: '010-0000-0302', address: '대전시 가나구 다라로 9', items: '갈치 2', box_count: 1, nickname: '순자네', ship_date: '', ship_note: '', flags: [], reason: '캡처 1에서 읽음', ...o });
function ai(shots) {
  server.aiCalls.length = 0;
  server.ai = async (payload, thread) => {
    const a = thread.shots ? shots : answer([]);
    if (a instanceof Error) throw a;
    return a;
  };
}
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pic = (seed, size = 300) => { const b = new Uint8Array(size).fill(seed % 251); b.set(PNG_HEAD); b[size - 1] = seed % 256; return b; };
const sendShots = (browser, files) => {
  const form = new FormData();
  files.forEach((bytes, i) => form.append('shots', new File([bytes], `capture${i}.png`, { type: 'image/png' })));
  return browser.request('/orders/shots', { method: 'POST', headers: { Origin: ORIGIN }, body: form });
};
const ordersPage = async (shop) => (await shop.browser.get('/orders')).text();

test('사진이 사라져 "다시 올려 주세요"라고 한 캡처를 다음 날 다시 올리면 옛 캡처가 되살아나고, 마감을 막지 않는다', opts, async () => {
  const shop = await server.makeShop();
  ai(new Error('시험용 오류'));
  const a = pic(81), b = pic(82);
  await sendShots(shop.browser, [a, b]);
  const first = (await shop.stored())[0];
  await server.env.MEDIA.delete(mediaKey(shop.id, first.id, 1));
  ai(answer([shotOrder()]));
  await shop.pressThread('reread', first.from_no);
  assert.ok((await ordersPage(shop)).includes('캡처를 다시 올려 주세요'));
  // 다음 날 안내대로 같은 캡처를 다시 올린다
  const realNow = Date.now;
  Date.now = () => realNow() + 86400000;
  let loc, stored, rows, html;
  try {
    loc = (await sendShots(shop.browser, [a, b])).headers.get('Location');
    stored = await shop.stored();
    rows = (await orderRows(shop)).filter((r) => r.status !== 'dropped');
    html = await ordersPage(shop);
  } finally { Date.now = realNow; }
  const report = { loc, captures: stored.length, orders: rows.length, oldStillAsks: html.includes('캡처를 다시 올려 주세요'), closeForm: html.includes('action="/orders/close"') };
  // 기대: 같은 캡처로 되살아나 캡처 하나, 주문 하나, "다시 올려 주세요" 안내가 사라짐
  assert.deepEqual(report, { loc: '/orders?n=shots', captures: 1, orders: 1, oldStillAsks: false, closeForm: true }, JSON.stringify(report));
});

/* ---------- 고친 뒤에 더한 시험 ---------- */

test('업체 목록의 시각이 숫자(밀리초나 초)로 와도 빠진 문자를 채운다', opts, async () => {
  const now = Date.now();
  for (const unit of [1, 1000]) {
    const shop = await server.makeShop();
    serveList(Array.from({ length: 5 }, (_, i) => item(shop, i, now - i * MIN, { dateCreated: Math.floor((now - i * MIN) / unit) })));
    const res = await reconcile(server.env, await shopRow(shop), now);
    assert.equal(res.added, 5, res.note);
    assert.equal(res.note, '빠진 문자 5건을 채움 (최근 3일: 업체 목록 5건, 서버 5건)');
  }
});

test('업체 목록에 받은 쪽 칸이 없으면 받은 문자로 보고 채운다. 보낸 문자(outbound)는 채우지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 5 }, (_, i) => { const m = item(shop, i, now - i * MIN); delete m.direction; return m; });
  list.push(item(shop, 9, now - 9 * MIN, { direction: 'outbound' }));
  serveList(list);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 5, res.note);
  assert.equal((await shop.stored()).some((m) => m.id === 'v6-9'), false);
});

test('업체 목록에 알아보지 못한 문자가 있으면 "빠진 문자 없음"이라고 적지 않고 문자함 맨 위에 알린다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const list = Array.from({ length: 3 }, (_, i) => item(shop, i, now - i * MIN));
  list.push(item(shop, 7, now - 7 * MIN, { messageId: '' }), item(shop, 8, now - 8 * MIN, { dateCreated: '어제' }), 'x');
  serveList(list);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 3);
  assert.equal(res.note, '빠진 문자 3건을 채움. 업체 목록에서 알아보지 못한 문자 3건이 있음 (최근 3일: 업체 목록 3건, 서버 3건)');
  assert.match(await topOf(shop), /문자 목록에 이 프로그램이 알아보지 못한 문자가 있어요/);
  // 다음에 맞춰 볼 때 모두 알아볼 수 있으면 알림이 사라진다
  serveList(list.slice(0, 3));
  assert.equal((await reconcile(server.env, await shopRow(shop), now)).note, '빠진 문자 없음 (최근 3일: 업체 목록 3건, 서버 3건)');
  assert.equal(/알아보지 못한 문자가 있어요/.test(await topOf(shop)), false);
});

test('업체 목록이 오래된 것부터 와도 최근 문자를 모두 채우고, 끝까지 봤다고 적는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  serveList([...Array.from({ length: 160 }, (_, i) => item(shop, 1000 + i, now - 5 * DAY + i * MIN)), ...Array.from({ length: 200 }, (_, i) => item(shop, i, now - 2 * DAY + i * 5 * MIN))]);
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 200);
  assert.equal(res.note, '빠진 문자 200건을 채움 (최근 3일: 업체 목록 200건, 서버 200건)');
});

test('업체 목록이 최신 것부터 오면 기간이 끝난 쪽에서 그만 넘긴다 (바깥 호출을 아낀다)', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  serveList([...Array.from({ length: 30 }, (_, i) => item(shop, i, now - i * MIN)), ...Array.from({ length: 1000 }, (_, i) => item(shop, 100 + i, now - 4 * DAY - i * MIN))]);
  server.outCalls.length = 0;
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 30);
  assert.equal(server.outCalls.length, 1);
});

test('쪽을 넘기는 사이에 새 문자가 와서 목록이 밀려도, 오래된 문자가 많은 가게를 "끝까지 보지 못함"으로 적지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  let list = [...Array.from({ length: 120 }, (_, i) => item(shop, i, now - 10 * MIN - i * MIN)), ...Array.from({ length: 900 }, (_, i) => item(shop, 2000 + i, now - 4 * DAY - i * MIN))];
  let calls = 0;
  server.outHandler = async (url) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
    // 첫 쪽을 준 뒤에 새 문자 3건이 맨 앞에 들어온다
    if (calls++ === 1) list = [...Array.from({ length: 3 }, (_, i) => item(shop, 900 + i, now - i * MIN)), ...list];
    return Response.json({ data: list.slice(page * size, (page + 1) * size), meta: { page, pageSize: size, total: list.length } });
  };
  const res = await reconcile(server.env, await shopRow(shop), now);
  assert.equal(res.added, 120);
  assert.equal(/끝까지 보지 못함/.test(res.note), false, res.note);
  assert.equal(calls, 2);
});

test('사진이 사라진 캡처를 두 기기에서 같이 다시 올렸는데 주문이 없으면, 어느 기기에도 "읽었어요"라고 하지 않는다', opts, async () => {
  const shop = await server.makeShop();
  ai(new Error('시험용 오류'));
  const a = pic(91), b = pic(92);
  await sendShots(shop.browser, [a, b]);
  const first = (await shop.stored())[0];
  await server.env.MEDIA.delete(mediaKey(shop.id, first.id, 0));
  ai(answer([]));
  await shop.pressThread('reread', first.from_no);
  const [r1, r2] = await Promise.all([sendShots(shop.browser, [a, b]), sendShots(shop.browser, [b, a])]);
  const locs = [r1, r2].map((r) => r.headers.get('Location'));
  for (const loc of locs) assert.ok([`/orders?n=shotnone#t${first.from_no}`, '/orders?n=shotdup'].includes(loc), loc);
  assert.ok(locs.includes(`/orders?n=shotnone#t${first.from_no}`), locs.join(' '));
  assert.equal((await shop.stored()).length, 1);
});

test('읽지 못한 캡처를 다른 날 올린 것은 사진이 다 남아 있으면 새 캡처로 넣지 않는다 (같은 캡처가 두 번 읽히지 않게)', opts, async () => {
  const shop = await server.makeShop();
  ai(new Error('시험용 오류'));
  const a = pic(95);
  await sendShots(shop.browser, [a]);
  const realNow = Date.now;
  Date.now = () => realNow() + 86400000;
  let loc;
  try { loc = (await sendShots(shop.browser, [a])).headers.get('Location'); } finally { Date.now = realNow; }
  // 새 캡처로 넣지 않고 처음 캡처를 다시 읽는다 (12-14 여섯 번째 검증. 이 시험의 AI는 또 실패한다)
  assert.equal(loc, '/orders?n=shotfail#first');
  assert.equal((await shop.stored()).length, 1);
  // 사진 묶음이 다르면(한 장 더) 새 캡처로 들어간다
  Date.now = () => realNow() + 86400000;
  try { await sendShots(shop.browser, [a, pic(96)]); } finally { Date.now = realNow; }
  assert.equal((await shop.stored()).length, 2);
});
