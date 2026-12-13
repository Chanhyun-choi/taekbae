// 지난 엑셀로 단골 주소록 채우기 시험 (서버).
// 지킬 것: 올린 엑셀의 받는 분 주소가 번호별로 주소록에 들어가고, 그 단골이 품목만 보내도 주소가 채워진다(확인 표시와 함께),
// 이미 기억한 주소는 지워지지 않는다, 이미 읽어 둔 주문 줄은 바뀌지 않는다, 읽지 못한 파일 때문에 주소록이 망가지지 않는다,
// 다른 가게의 주소록에 섞이지 않는다, 오래된 파일은 넣지 않는다, 모두 지우기는 표시를 해야만 된다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ORIGIN } from '../lib/server.js';
import { zipDeflate } from '../lib/zip.js';
import { MAX_BOOK_FILES, MAX_BOOK_BYTES } from '../../src/worker/bookimport.js';
import { exportXlsx, xlsxParts } from '../../src/core/xlsx.js';
import { EXPORT_HEADERS } from '../../src/core/rows.js';
import { dayOf, addDays } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
after(() => server && server.stop());

const TODAY = dayOf(Date.now());
const compact = (day) => day.replace(/-/g, '');
// 지어낸 지난 주문 줄: [품목, 이름, 전화번호, 주소, 박스수량]
const YOUNG = ['갈치 2', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', 1];
const SOON = ['대하 1', '이순자', '010-0000-0302', '경기도 가나시 다라구 마바로 45 사아아파트 101동 1203호', 2];
const xlsx = (lines) => exportXlsx(EXPORT_HEADERS, lines, 0);
const file = (name, bytes) => new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
// 엑셀들을 폼에 실어 올린다 (브라우저가 파일 고르기 폼을 보내는 모양). 답으로 온 설정 화면의 알림 글을 돌려준다.
const send = (browser, files, { origin = ORIGIN } = {}) => {
  const form = new FormData();
  for (const f of files) form.append('files', f);
  return browser.request('/settings/book', { method: 'POST', headers: origin ? { Origin: origin } : {}, body: form });
};
const noticeOf = (html) => { const m = /<p class="notice">([^<]*)<\/p>/.exec(html); return m ? m[1] : ''; };
const upload = async (shop, files) => noticeOf(await (await send(shop.browser, files)).text());
const book = async (shop) => Object.fromEntries((await server.rawDb.prepare('SELECT cust_key, entries, last_date FROM book WHERE shop_id = ? ORDER BY cust_key').bind(shop.id).all())
  .results.map((b) => [b.cust_key, { entries: JSON.parse(b.entries), last: b.last_date }]));
const orderRows = async (shop) => (await server.rawDb.prepare('SELECT data FROM orders WHERE shop_id = ? ORDER BY id').bind(shop.id).all()).results.map((r) => JSON.parse(r.data));
// 가짜 AI: 주소 없이 품목만 읽은 주문 하나를 답한다
const order = (o = {}) => ({ recipient_name: '', recipient_phone: '', address: '', items: '갈치 2', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '주소 없이 품목만 있음', ...o });
const answer = (orders) => ({ content: [{ type: 'tool_use', input: { orders, summary: '요약', attention: '' } }] });
const ai = () => { server.aiCalls.length = 0; server.ai = async () => answer([order()]); };

test('지난 엑셀을 올리면 주소록에 들어가고, 그 단골이 품목만 보내도 주소가 채워진다', opts, async () => {
  const shop = await server.makeShop();
  // 설정 화면에 올리는 칸이 있다
  const before = await (await shop.browser.get('/settings')).text();
  assert.ok(before.includes('action="/settings/book"') && before.includes('enctype="multipart/form-data"') && before.includes('type="file" name="files"'));
  assert.ok(before.includes('아직 기억한 손님이 없어요'));

  const day = addDays(TODAY, -3);
  const notice = await upload(shop, [file(`대한통운_${compact(day)}.xlsx`, xlsx([YOUNG, SOON, ['전복 1', '박민수', '', '주소만 있고 번호가 없는 줄', 1]]))]);
  assert.ok(notice.includes('엑셀 1개에서 손님 2명의 주소를 읽었어요') && notice.includes('새로 기억한 손님은 2명'), notice);
  assert.ok(notice.includes('전화번호나 주소가 없는 줄 1개는 건너뛰었어요'), notice);
  // 번호별로, 파일 이름의 날짜로 들어갔다
  assert.deepEqual(await book(shop), {
    '01000000201': { entries: [{ name: '김영희', phone: '010-0000-0201', address: YOUNG[3], date: day }], last: day },
    '01000000302': { entries: [{ name: '이순자', phone: '010-0000-0302', address: SOON[3], date: day }], last: day },
  });
  assert.ok((await (await shop.browser.get('/settings')).text()).includes('지금 기억한 손님은 2명이에요'));

  // 그 단골이 품목만 보낸다: 기억한 주소와 이름이 채워지고, 사람이 확인하게 표시가 붙는다
  ai();
  await shop.hook({ MessageId: 'b1', From: '+821000000201', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  const [row] = await orderRows(shop);
  assert.deepEqual([row.name, row.phone, row.address], ['김영희', '010-0000-0201', YOUNG[3]]);
  assert.ok(row.marks.includes('addr_from_memory'));
  // 처음 보는 손님은 채워지지 않는다
  await shop.hook({ MessageId: 'b2', From: '+821000000999', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  assert.equal((await orderRows(shop)).find((r) => r.custKey === '01000000999').address, '');
});

test('이미 기억한 주소는 지우지 않고 없는 주소만 더한다. 같은 파일을 또 올려도 달라지지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const old = addDays(TODAY, -20), recent = addDays(TODAY, -2);
  await upload(shop, [file(`대한통운_${compact(recent)}.xlsx`, xlsx([YOUNG]))]);
  const first = await book(shop);
  // 같은 파일을 또 올린다
  const again = await upload(shop, [file(`대한통운_${compact(recent)}.xlsx`, xlsx([YOUNG]))]);
  assert.ok(again.includes('새로 기억한 손님은 0명') && again.includes('더할 주소가 없었어요'), again);
  assert.deepEqual(await book(shop), first);
  // 더 옛 파일에 같은 손님의 다른 주소와 새 손님이 있다. 파일 두 개를 한 번에 올린다(하나는 날짜 없는 이름).
  const moved = ['갈치 1', '김영희', '010-0000-0201', '부산시 마바구 사아로 7', 1];
  const notice = await upload(shop, [file(`대한통운_${compact(old)}.xlsx`, xlsx([moved])), file('택배접수.xlsx', xlsx([SOON]))]);
  assert.ok(notice.includes('엑셀 2개에서 손님 2명') && notice.includes('새로 기억한 손님은 1명') && notice.includes('주소를 더한 손님은 1명'), notice);
  const now = await book(shop);
  // 기억하던 주소가 그대로 앞에 있고(더 최근), 옛 주소가 뒤에 더해졌다
  assert.deepEqual(now['01000000201'].entries.map((e) => [e.address, e.date]), [[YOUNG[3], recent], [moved[3], old]]);
  assert.equal(now['01000000201'].last, recent);
  // 이름에 날짜가 없는 파일은 오늘 날짜로 기억한다
  assert.deepEqual(now['01000000302'].entries.map((e) => e.date), [TODAY]);
  // 주소가 둘이 된 단골은 저절로 채우지 않는다 (사람이 고른다). 이름은 같으니 채운다.
  ai();
  await shop.hook({ MessageId: 'c1', From: '+821000000201', Body: '갈치 보내주세요' });
  await shop.browser.post('/orders/read');
  const [row] = await orderRows(shop);
  assert.deepEqual([row.name, row.address], ['김영희', '']);
});

test('이름에 날짜가 없는 옛 파일을 올려도 기억하던 주소가 지워지지 않는다 (12-14 검증)', opts, async () => {
  const shop = await server.makeShop();
  const days = [1, 2, 3].map((n) => addDays(TODAY, -n));
  const mine = days.map((d, i) => ['갈치 1', '김영희', '010-0000-0201', `서울시 가나구 다라로 ${i + 1}번지`, 1]);
  await upload(shop, mine.map((line, i) => file(`대한통운_${compact(days[i])}.xlsx`, xlsx([line]))));
  const before = await book(shop);
  assert.deepEqual(before['01000000201'].entries.map((e) => e.date), days);
  // 같은 번호의 다른 주소 3개가 든, 이름에 날짜가 없는 파일
  const olds = [7, 8, 9].map((n) => ['갈치 1', '김영희', '010-0000-0201', `부산시 마바구 사아로 ${n}번지`, 1]);
  const notice = await upload(shop, [file('택배접수_옛날.xlsx', xlsx(olds))]);
  assert.deepEqual(await book(shop), before, '기억하던 주소 3개가 그대로 남고, 마지막 주문 날짜도 오늘로 바뀌지 않는다');
  assert.ok(notice.includes('새로 기억한 손님은 0명, 주소를 더한 손님은 0명') && notice.includes('더할 주소가 없었어요'), notice);
  // 자리가 남은 손님에게는 뒤에 더한다. 지난번 주소의 맨 앞은 실제로 보낸 주소 그대로다.
  const other = await server.makeShop();
  await upload(other, [file(`대한통운_${compact(days[1])}.xlsx`, xlsx([mine[1]]))]);
  await upload(other, [file('택배접수_옛날.xlsx', xlsx(olds))]);
  const now = (await book(other))['01000000201'];
  assert.deepEqual(now.entries.map((e) => e.address), [mine[1][3], olds[0][3], olds[1][3]]);
  assert.equal(now.last, days[1], '날짜를 모르는 주소가 손님의 마지막 주문 날짜를 오늘로 당기지 않는다');
  // 날짜를 모른다는 표시는 주소록에 남는다 (다음에 올린 날짜 있는 파일의 주소가 그 앞에 서게)
  assert.deepEqual(now.entries.map((e) => !!e.undated), [false, true, true]);
});

test('날짜 없는 파일을 먼저 올리고 날짜 있는 파일을 나중에 올려도, 실제로 보낸 주소가 맨 앞에 선다 (12-14 세 번째 검증)', opts, async () => {
  const line = (addr) => ['갈치 1', '김영희', '010-0000-0201', addr, 1];
  const olds = [7, 8, 9].map((n) => `부산시 마바구 사아로 ${n}번지`);
  const real = '서울시 가나구 다라로 12 301호';
  const day = addDays(TODAY, -2);
  const undated = () => file('택배접수_옛날.xlsx', xlsx(olds.map(line)));
  const dated = () => file(`대한통운_${compact(day)}.xlsx`, xlsx([line(real)]));
  const shop = await server.makeShop();
  await upload(shop, [undated()]);
  const notice = await upload(shop, [dated()]);
  const got = (await book(shop))['01000000201'];
  assert.deepEqual(got.entries.map((e) => e.address), [real, olds[0], olds[1]], '날짜를 아는 주소가 맨 앞이고, 날짜 모르는 주소 하나가 밀려났다');
  assert.equal(got.last, day);
  assert.ok(notice.includes('주소를 더한 손님은 1명'), notice);
  // 올리는 순서를 바꿔도, 같이 올려도 같다
  const other = await server.makeShop();
  await upload(other, [dated()]);
  await upload(other, [undated()]);
  const both = await server.makeShop();
  await upload(both, [undated(), dated()]);
  assert.deepEqual((await book(other))['01000000201'].entries, got.entries);
  assert.deepEqual((await book(both))['01000000201'].entries, got.entries);
  // 날짜를 모르는 주소로 주문이 나가면 날짜를 아는 주소가 된다
  ai();
  server.ai = async () => answer([order({ recipient_name: '김영희', address: olds[1] })]);
  await shop.hook({ MessageId: 'ud1', From: '+821000000201', Body: '갈치 2마리 사아로 8번지로 보내주세요' });
  await shop.browser.post('/orders/read');
  const page = await (await shop.browser.get('/orders')).text();
  const hidden = { at: (page.match(/name="at" value="([^"]*)"/) || [])[1], seen: (page.match(/name="seen" value="([^"]*)"/) || [])[1] };
  assert.ok(((await shop.browser.post('/orders/close', hidden)).headers.get('Location') || '').startsWith('/orders/done/'), '파일이 만들어졌다');
  const after = (await book(shop))['01000000201'].entries;
  assert.deepEqual(after.map((e) => [e.address, !!e.undated]), [[olds[1], false], [real, false], [olds[0], true]]);
});

test('주소가 두 칸으로 나뉜 엑셀: 동호수까지 이어 붙인 주소가 기억된다. 이어 붙일 줄 모르는 표는 읽지 못한 파일로 알린다 (12-14 세 번째 검증)', opts, async () => {
  const shop = await server.makeShop();
  const day = compact(addDays(TODAY, -3));
  await upload(shop, [file(`주문서_${day}.xlsx`, exportXlsx(['받는분', '전화번호', '주소1', '주소2'], [['김영희', '010-0000-0201', '서울시 가나구 다라로 12', '301호']], 0))]);
  assert.deepEqual((await book(shop))['01000000201'].entries.map((e) => e.address), ['서울시 가나구 다라로 12 301호']);
  // 그 단골이 품목만 보내면 동호수까지 든 주소가 채워진다
  ai();
  await shop.hook({ MessageId: 'sp1', From: '+821000000201', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  assert.equal((await orderRows(shop))[0].address, '서울시 가나구 다라로 12 301호');
  // 시도, 시군구로 나뉜 표: 앞부분이 빠진 주소를 기억하지 않고 읽지 못한 파일로 알린다
  const parts = await server.makeShop();
  const notice = await upload(parts, [file(`주문서_${day}.xlsx`, exportXlsx(['받는분', '전화번호', '시도', '시군구', '도로명주소', '상세주소'], [['김영희', '010-0000-0201', '서울시', '가나구', '다라로 12', '301호']], 0))]);
  assert.deepEqual(await book(parts), {});
  assert.ok(notice.includes('읽지 못한 파일 1개'), notice);
});

test('받는 분의 주소 칸을 못 찾은 표, 제목을 못 알아본 표: 다른 사람의 주소나 다른 칸을 주소로 기억하지 않는다 (12-14 세 번째 검증)', opts, async () => {
  const day = compact(addDays(TODAY, -3));
  const shapes = [
    // 받는 분의 주소 칸 제목을 모른다. 앞쪽의 '주소'는 보내는 사람의 것이다
    [['이름', '전화', '주소', '받는분', '받는분전화', '보낼곳'], ['박민수', '010-0000-0306', '부산시 마바구 사아로 7', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호']],
    // 제목을 하나도 못 알아본다. 넷째 칸은 주소가 아니라 상품 이름이다
    [['차례', '누구', '어디로 걸지', '무엇을', '어디로'], ['1', '김영희', '010-0000-0201', '제주 은갈치 2박스', '서울시 가나구 다라로 12 301호']],
  ];
  for (const [head, line] of shapes) {
    const shop = await server.makeShop();
    const notice = await upload(shop, [file(`주문서_${day}.xlsx`, exportXlsx(head, [line], 0))]);
    assert.deepEqual(await book(shop), {}, head.join(' | '));
    assert.ok(notice.includes('읽지 못한 파일 1개') && notice.includes('주소록은 바뀌지 않았어요'), notice);
  }
  // 전화 칸 제목이 '배송지 연락처'인 표: 전화번호가 주소로 기억되지 않는다
  const shop = await server.makeShop();
  await upload(shop, [file(`주문서_${day}.xlsx`, exportXlsx(['수령인', '배송지 연락처', '주소'], [['김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호']], 0))]);
  assert.deepEqual((await book(shop))['01000000201'].entries.map((e) => [e.name, e.address]), [['김영희', '서울시 가나구 다라로 12 301호']]);
});

test('쇼핑몰 주문서 모양의 엑셀: 받는 분 번호에 구매자 주소를 짝짓지 않는다 (12-14 검증)', opts, async () => {
  const shop = await server.makeShop();
  const head = ['구매자명', '구매자 연락처', '구매자 주소', '수취인명', '수취인 휴대폰', '배송지', '상품명'];
  const line = ['박민수', '010-0000-0306', '부산시 마바구 사아로 7', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', '갈치'];
  await upload(shop, [file('주문서.xlsx', exportXlsx(head, [line], 0))]);
  assert.deepEqual((await book(shop))['01000000201'].entries.map((e) => [e.name, e.address]), [['김영희', '서울시 가나구 다라로 12 301호']]);
  // 받는 분 주소 칸이 없는 표는 읽지 못한 파일로 알리고 주소록을 건드리지 않는다
  const bad = await server.makeShop();
  const notice = await upload(bad, [file('주문서.xlsx', exportXlsx(head.filter((h) => h !== '배송지'), [line.filter((v, i) => i !== 5)], 0))]);
  assert.ok(notice.includes('읽지 못한 파일 1개') && notice.includes('받는 분의 전화번호와 주소 칸을 찾지 못했어요'), notice);
  assert.deepEqual(await book(bad), {});
});

test('이미 읽어 둔 주문 줄은 주소록을 채워도 바뀌지 않는다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  await shop.hook({ MessageId: 'd1', From: '+821000000201', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  const before = await orderRows(shop);
  assert.equal(before[0].address, '');
  await upload(shop, [file('택배접수.xlsx', xlsx([YOUNG]))]);
  assert.deepEqual(await orderRows(shop), before);
  // 주소록에는 들어갔다
  assert.deepEqual(Object.keys(await book(shop)), ['01000000201']);
});

test('엑셀 프로그램이 저장한 모양(눌러 둔 조각, 숫자로 저장된 전화번호, 다른 제목)도 읽는다', opts, async () => {
  const shop = await server.makeShop();
  const rows = [
    ['보내는분', '보내는분 전화', '수취인명', '수취인 연락처', '수취인 주소', '품목'],
    ['우리가게', '070-0000-0001', '김영희', 1000000201, '서울시 가나구 다라로 12 301호', '갈치'],
  ];
  const notice = await upload(shop, [file('다른양식.xlsx', zipDeflate(xlsxParts({ sheetName: 'Sheet1', rows })))]);
  assert.ok(notice.includes('손님 1명'), notice);
  // 받는 분의 번호와 주소가 들어갔다. 앞의 0이 지워진 번호를 되살렸다. 보내는 분(가게)의 번호는 들어가지 않았다.
  assert.deepEqual(Object.entries(await book(shop)).map(([k, v]) => [k, v.entries[0].name, v.entries[0].phone, v.entries[0].address]),
    [['01000000201', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호']]);
});

test('읽지 못한 파일, 오래된 파일, 너무 많거나 큰 올리기는 알려 주고 주소록을 망가뜨리지 않는다', opts, async () => {
  const shop = await server.makeShop();
  await upload(shop, [file('택배접수.xlsx', xlsx([YOUNG]))]);
  const kept = await book(shop);
  // 엑셀이 아닌 파일, 주소 칸이 없는 엑셀: 읽은 파일의 것만 들어간다. 파일 이름은 화면에 그대로 끼워 넣지 않는다.
  const res = await send(shop.browser, [
    file('<b>메모</b>.xlsx', new TextEncoder().encode('엑셀이 아닌 글')),
    file('매출.xlsx', exportXlsx(['품목', '수량', '값'], [['갈치', 2, 30000]], 0)),
    file('택배접수2.xlsx', xlsx([SOON])),
  ]);
  const html = await res.text();
  const notice = noticeOf(html);
  assert.ok(notice.includes('엑셀 1개에서 손님 1명') && notice.includes('읽지 못한 파일 2개'), notice);
  assert.ok(html.includes('&lt;b&gt;메모&lt;/b&gt;.xlsx') && !html.includes('<b>메모</b>'));
  assert.deepEqual(Object.keys(await book(shop)), ['01000000201', '01000000302']);
  // 읽을 것이 하나도 없으면 바뀌지 않는다
  const none = await upload(shop, [file('메모.xlsx', new TextEncoder().encode('엑셀이 아닌 글'))]);
  assert.ok(none.includes('주소를 하나도 찾지 못했어요') && none.includes('읽지 못한 파일 1개'), none);
  // 주소록을 두는 기간(기본 365일)보다 오래된 파일은 넣지 않는다. 앞날로 적힌 파일은 오늘로 본다.
  const third = ['전복 1', '박민수', '010-0000-0306', '부산시 마바구 사아로 7', 1];
  const fourth = ['전복 1', '최가을', '010-0000-0208', '대전시 가나구 다라로 9', 1];
  const old = await upload(shop, [file(`대한통운_${compact(addDays(TODAY, -400))}.xlsx`, xlsx([third])), file(`대한통운_${compact(addDays(TODAY, 30))}.xlsx`, xlsx([fourth]))]);
  assert.ok(old.includes('365일이 넘은 파일 1개는 넣지 않았어요') && old.includes('손님 1명'), old);
  const now = await book(shop);
  assert.equal(now['01000000306'], undefined);
  assert.equal(now['01000000208'].last, TODAY);
  // 파일을 고르지 않음, 너무 많음, 너무 큼
  assert.ok((await upload(shop, [])).includes('엑셀 파일을 골라 주세요'));
  const many = await upload(shop, Array.from({ length: MAX_BOOK_FILES + 1 }, (_, i) => file(`대한통운_${i}.xlsx`, xlsx([third]))));
  assert.ok(many.includes(`한 번에 ${MAX_BOOK_FILES}개까지`), many);
  const big = await upload(shop, [file('큰파일.xlsx', new Uint8Array(MAX_BOOK_BYTES + 400 * 1024))]);
  assert.ok(big.includes('파일이 너무 커요'), big);
  assert.deepEqual(await book(shop), now);
  assert.deepEqual(Object.keys(now), ['01000000201', '01000000208', '01000000302']);
  assert.deepEqual(now['01000000201'], kept['01000000201']);
});

test('주소록은 가게마다 따로다. 로그인 없이, 또는 다른 사이트에서는 올리거나 지울 수 없다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  await upload(a, [file('택배접수.xlsx', xlsx([YOUNG]))]);
  assert.equal(Object.keys(await book(b)).length, 0);
  assert.ok((await (await b.browser.get('/settings')).text()).includes('아직 기억한 손님이 없어요'));
  // B 가게에 같은 번호의 손님이 와도 A의 주소가 채워지지 않는다
  ai();
  await b.hook({ MessageId: 'e1', From: '+821000000201', Body: '갈치 보내주세요' });
  await b.browser.post('/orders/read');
  assert.equal((await orderRows(b))[0].address, '');
  // 로그인 없이, 다른 사이트에서
  assert.equal((await send(server.browser(), [file('택배접수.xlsx', xlsx([SOON]))])).status, 401);
  assert.equal((await send(a.browser, [file('택배접수.xlsx', xlsx([SOON]))], { origin: 'https://evil.example' })).status, 403);
  assert.equal((await server.browser().post('/settings/book-clear', { sure: '1' })).status, 401);
  assert.equal((await a.browser.post('/settings/book-clear', { sure: '1' }, 'https://evil.example')).status, 403);
  assert.deepEqual(Object.keys(await book(a)), ['01000000201']);
  // B가 자기 주소록을 지워도 A의 것은 남는다
  await upload(b, [file('택배접수.xlsx', xlsx([SOON]))]);
  assert.ok(noticeOf(await (await b.browser.post('/settings/book-clear', { sure: '1' })).text()).includes('모두 지웠어요'));
  assert.equal(Object.keys(await book(b)).length, 0);
  assert.deepEqual(Object.keys(await book(a)), ['01000000201']);
});

test('주소록 모두 지우기는 "모두 지울게요"에 표시해야만 된다', opts, async () => {
  const shop = await server.makeShop();
  await upload(shop, [file('택배접수.xlsx', xlsx([YOUNG, SOON]))]);
  const html = await (await shop.browser.get('/settings')).text();
  assert.ok(html.includes('action="/settings/book-clear"') && html.includes('name="sure" value="1" required'));
  // 표시 없이 누르면 지우지 않는다
  assert.ok(noticeOf(await (await shop.browser.post('/settings/book-clear', {})).text()).includes('주소록은 바뀌지 않았어요'));
  assert.equal(Object.keys(await book(shop)).length, 2);
  const done = await (await shop.browser.post('/settings/book-clear', { sure: '1' })).text();
  assert.ok(noticeOf(done).includes('모두 지웠어요') && done.includes('아직 기억한 손님이 없어요'));
  assert.equal(Object.keys(await book(shop)).length, 0);
});

test('기억한 주소가 여럿인 단골: 주문 줄에서 지난번 주소를 눌러 고른다', opts, async () => {
  const shop = await server.makeShop();
  const other = await server.makeShop();
  const moved = ['갈치 1', '김영희 어머니', '010-0000-0209', '부산시 마바구 사아로 7', 1];
  // 같은 번호로 나간 주소가 둘이 되게 한다 (둘째 파일의 줄은 받는 분 번호를 첫 손님 번호로 적는다)
  await upload(shop, [file(`대한통운_${compact(addDays(TODAY, -2))}.xlsx`, xlsx([YOUNG])),
    file(`대한통운_${compact(addDays(TODAY, -9))}.xlsx`, xlsx([[moved[0], moved[1], YOUNG[2], moved[3], 1]]))]);
  ai();
  await shop.hook({ MessageId: 'f1', From: '+821000000201', Body: '갈치 보내주세요' });
  await shop.browser.post('/orders/read');
  const [row] = await orderRows(shop);
  assert.equal(row.address, '');
  // 주문 줄에 지난번 주소 단추가 둘 보인다 (최근 것부터)
  const page = await (await shop.browser.get('/orders')).text();
  const card = page.split(`id="r${row.id}"`)[1].split('</article>')[0];
  assert.ok(card.includes(`action="/orders/${row.id}/fill"`));
  const picks = [...card.matchAll(/name="address" value="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(picks, [YOUNG[3], moved[3]]);
  assert.ok(card.includes('지난번 주소') && card.includes('김영희 어머니'));
  // 다른 가게는 이 줄을 채울 수 없다. 없는 주소로도 채워지지 않는다.
  await other.browser.post(`/orders/${row.id}/fill`, { address: moved[3] });
  await shop.browser.post(`/orders/${row.id}/fill`, { address: '어디에도 없는 주소 1번지' });
  assert.equal((await orderRows(shop))[0].address, '');
  // 고르면 그 주소와 그때의 이름이 채워진다
  const res = await shop.browser.post(`/orders/${row.id}/fill`, { address: moved[3] });
  assert.equal(res.status, 303);
  // 이 줄의 빈 주소가 마지막으로 막던 것이라, 채우면 파일 만들기 칸으로 간다
  assert.equal(res.headers.get('Location'), `/orders?c=${row.id}#close`);
  const [filled] = await orderRows(shop);
  assert.deepEqual([filled.address, filled.name, filled.phone, filled.touched], [moved[3], '김영희 어머니', '010-0000-0201', true]);
  assert.ok(filled.marks.includes('addr_from_memory'));
  // 채운 뒤에는 단추가 사라진다
  const after = await (await shop.browser.get('/orders')).text();
  assert.equal(after.split(`id="r${row.id}"`)[1].split('</article>')[0].includes('/fill"'), false);
});

test('주소록을 나중에 채웠을 때: 이미 읽어 둔 빈 주소 줄에 지난번 주소 단추가 나온다', opts, async () => {
  const shop = await server.makeShop();
  ai();
  await shop.hook({ MessageId: 'g1', From: '+821000000201', Body: '갈치 보내주세요' });
  await shop.browser.post('/orders/read');
  const [row] = await orderRows(shop);
  assert.equal((await (await shop.browser.get('/orders')).text()).includes('/fill"'), false);
  await upload(shop, [file('택배접수.xlsx', xlsx([YOUNG]))]);
  const page = await (await shop.browser.get('/orders')).text();
  assert.ok(page.split(`id="r${row.id}"`)[1].split('</article>')[0].includes(`action="/orders/${row.id}/fill"`));
  await shop.browser.post(`/orders/${row.id}/fill`, { address: YOUNG[3] });
  assert.equal((await orderRows(shop))[0].address, YOUNG[3]);
});

/* ---------- 손님 한 명의 주소 찾기, 지우기 (12-14) ---------- */
// 손님이 자기 정보를 보여 달라, 지워 달라고 할 때 사장이 설정 화면에서 쓰는 길이다.

// 주소록에 줄을 바로 넣는다 (마감을 거쳐 쌓인 것과 같은 모양)
const putBook = (shop, key, entries, last = TODAY) => server.rawDb.prepare('INSERT INTO book (shop_id, cust_key, entries, last_date) VALUES (?, ?, ?, ?)')
  .bind(shop.id, key, JSON.stringify(entries), last).run();
const entry = (name, phone, address, date = TODAY) => ({ name, phone, address, date });
// 설정 화면에서 찾은 손님의 주소가 보이는 칸
const foundOf = (html) => { const m = /<section class="box found">([\s\S]*?)<\/section>/.exec(html); return m ? m[1] : ''; };
const find = async (shop, phone) => (await shop.browser.post('/settings/book-find', { phone })).text();
const drop = async (shop, phone) => noticeOf(await (await shop.browser.post('/settings/book-drop', { phone })).text());
const HOME = '서울시 가나구 다라로 12 301호';
const WORK = '서울시 가나구 마바로 7 2층';
const GIFT = '부산시 사아구 자차로 88 카타빌라 201호';
// 김영희: 자기 번호로 주문한 주소 둘. 이순자가 김영희에게 보낸 주소 하나(선물). 박민수는 상관없는 손님인데 주소에 같은 숫자가 들어 있다.
const fillThree = async (shop) => {
  await putBook(shop, '01000000201', [entry('김영희', '010-0000-0201', HOME), { ...entry('김영희', '010-0000-0201', WORK, addDays(TODAY, -40)), undated: true }]);
  await putBook(shop, '01000000302', [entry('김영희', '010-0000-0201', GIFT), entry('이순자', '010-0000-0302', SOON[3])]);
  await putBook(shop, '01000000403', [entry('박민수', '010-0000-0403', '경기도 가나시 다라로 01000000201')]);
};

test('전화번호로 손님 한 명을 찾는다: 그 번호로 주문한 주소와, 다른 손님이 그 번호로 보낸 주소가 보인다', opts, async () => {
  const shop = await server.makeShop();
  await fillThree(shop);
  const settings = await (await shop.browser.get('/settings')).text();
  assert.ok(settings.includes('action="/settings/book-find"') && settings.includes('name="phone"'));
  assert.equal(foundOf(settings), '');
  // 번호를 어떤 모양으로 적어도 같은 손님을 찾는다
  for (const typed of ['010-0000-0201', '01000000201', '+821000000201', '010 0000 0201']) {
    const html = await find(shop, typed);
    assert.ok(noticeOf(html).includes('010-0000-0201 번호로 기억한 주소 3개를 찾았어요'), typed);
    const box = foundOf(html);
    assert.ok(box.includes(HOME) && box.includes(WORK) && box.includes(GIFT), typed);
    // 다른 손님의 주소는 보이지 않는다. 주소에 같은 숫자가 든 손님도 걸리지 않는다
    assert.ok(!box.includes(SOON[3]) && !box.includes('박민수'), typed);
    assert.equal((box.match(/<li>/g) || []).length, 3);
    // 누가 보낸 주소인지, 날짜를 모르는 주소인지 적혀 있다
    assert.ok(box.includes('010-0000-0302 손님이 이 번호로 보낸 주소'));
    assert.equal((box.match(/손님이 이 번호로 보낸 주소/g) || []).length, 1);
    assert.ok(box.includes(`기억한 날 ${TODAY}`) && box.includes('기억한 날 모름'));
    assert.equal((box.match(/기억한 날 모름/g) || []).length, 1);
    // 지우는 단추가 그 번호를 싣고 있다
    assert.ok(box.includes('action="/settings/book-drop"') && box.includes('name="phone" value="010-0000-0201"') && box.includes('이 주소 3개 지우기'));
  }
  // 찾기만 해서는 아무것도 바뀌지 않는다
  assert.deepEqual(Object.keys(await book(shop)), ['01000000201', '01000000302', '01000000403']);
  // 다른 손님이 보낸 주소만 있는 번호도 찾는다. 그 손님의 기록에서는 자기 주소만 보인다
  const soon = foundOf(await find(shop, '010-0000-0302'));
  assert.ok(soon.includes(SOON[3]) && soon.includes(GIFT) && !soon.includes(HOME));
  assert.ok(!soon.includes('손님이 이 번호로 보낸 주소'));
  // 자기 집으로는 받은 적 없이 남에게만 보낸 손님: 주문한 번호로도, 받는 분 번호로도 찾아진다
  await putBook(shop, '01000000706', [entry('최가을', '010-0000-0807', '인천시 가나구 다라로 9')]);
  const sender = foundOf(await find(shop, '010-0000-0706'));
  assert.ok(sender.includes('인천시 가나구 다라로 9') && !sender.includes('손님이 이 번호로 보낸 주소'));
  assert.ok(foundOf(await find(shop, '010-0000-0807')).includes('010-0000-0706 손님이 이 번호로 보낸 주소'));
});

test('손님 한 명의 주소를 지운다: 그 번호의 기록은 통째로, 다른 손님의 기록에서는 그 번호로 보낸 주소만', opts, async () => {
  const shop = await server.makeShop();
  await fillThree(shop);
  // 다른 손님의 기록에 김영희에게 보낸 주소 하나만 있는 경우: 그 줄은 통째로 사라진다
  await putBook(shop, '01000000504', [entry('김영희', '010-0000-0201', GIFT)]);
  // 주소가 빈 주문 줄에 지난번 주소를 채워 둔 것은 지운 뒤에도 그대로다
  ai();
  await shop.hook({ MessageId: 'k1', From: '+821000000403', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  const before = await orderRows(shop);
  assert.equal(before[0].address, '경기도 가나시 다라로 01000000201');

  const revOf = async () => (await server.rawDb.prepare('SELECT rev FROM shops WHERE id = ?').bind(shop.id).first()).rev;
  const rev = await revOf();
  assert.ok((await drop(shop, '010 0000 0201')).includes('010-0000-0201 번호로 기억한 주소 4개를 지웠어요'));
  // 주문 자료와 같은 문을 지났다: 가게의 판 번호가 바뀌어서, 같은 순간에 마감하던 요청은 처음부터 다시 한다
  assert.notEqual(await revOf(), rev);
  assert.deepEqual(await book(shop), {
    '01000000302': { entries: [entry('이순자', '010-0000-0302', SOON[3])], last: TODAY },
    '01000000403': { entries: [entry('박민수', '010-0000-0403', '경기도 가나시 다라로 01000000201')], last: TODAY },
  });
  assert.deepEqual(await orderRows(shop), before);
  // 지운 뒤에는 찾아도 없고, 또 지워도 달라지지 않는다
  const again = await find(shop, '010-0000-0201');
  assert.ok(noticeOf(again).includes('010-0000-0201 번호로 기억한 주소가 없어요'));
  assert.equal(foundOf(again), '');
  const rev2 = await revOf();
  assert.ok((await drop(shop, '010-0000-0201')).includes('주소록은 바뀌지 않았어요'));
  assert.equal(await revOf(), rev2);
  assert.equal(Object.keys(await book(shop)).length, 2);
  assert.ok((await (await shop.browser.get('/settings')).text()).includes('지금 기억한 손님은 2명이에요'));
  // 지운 손님이 다시 주문하면 주소가 채워지지 않는다 (기억이 없다)
  await shop.hook({ MessageId: 'k2', From: '+821000000201', Body: '갈치 2마리 보내주세요' });
  await shop.browser.post('/orders/read');
  assert.equal((await orderRows(shop)).find((r) => r.custKey === '01000000201').address, '');
});

test('손님 찾기와 지우기는 자기 가게 것만 본다. 로그인 없이, 다른 사이트에서는 안 된다. 이상한 번호는 받지 않는다', opts, async () => {
  const a = await server.makeShop();
  const b = await server.makeShop();
  await fillThree(a);
  await putBook(b, '01000000201', [entry('김영희', '010-0000-0201', '대전시 가나구 다라로 5')]);
  await putBook(b, '01000000302', [entry('김영희', '010-0000-0201', '대전시 가나구 마바로 6'), entry('이순자', '010-0000-0302', '대전시 가나구 사아로 7')]);
  const bBefore = await book(b);
  // A에서 찾으면 B의 주소는 보이지 않는다
  const box = foundOf(await find(a, '010-0000-0201'));
  assert.ok(box.includes(HOME) && !box.includes('대전시'));
  // A에서 지워도 B의 것은 남는다
  await drop(a, '010-0000-0201');
  assert.deepEqual(await book(b), bBefore);
  assert.deepEqual(Object.keys(await book(a)), ['01000000302', '01000000403']);
  assert.ok(foundOf(await find(b, '010-0000-0201')).includes('대전시 가나구 다라로 5'));
  // 로그인 없이, 다른 사이트에서
  assert.equal((await server.browser().post('/settings/book-find', { phone: '010-0000-0201' })).status, 401);
  assert.equal((await server.browser().post('/settings/book-drop', { phone: '010-0000-0201' })).status, 401);
  assert.equal((await b.browser.post('/settings/book-find', { phone: '010-0000-0201' }, 'https://evil.example')).status, 403);
  assert.equal((await b.browser.post('/settings/book-drop', { phone: '010-0000-0201' }, 'https://evil.example')).status, 403);
  assert.deepEqual(await book(b), bBefore);
  // 번호가 아닌 글, 빈 글, 자릿수가 모자란 번호: 찾지도 지우지도 않는다
  for (const bad of ['', '김영희', '010-0000', '%', '0100000020']) {
    const html = await find(b, bad);
    assert.ok(noticeOf(html).includes('전화번호를 다시 확인해 주세요'), bad);
    assert.equal(foundOf(html), '', bad);
    assert.ok((await drop(b, bad)).includes('전화번호를 다시 확인해 주세요'), bad);
  }
  assert.deepEqual(await book(b), bBefore);
  // 기억한 이름과 주소는 화면에 글자 그대로만 나온다
  await putBook(b, '01000000605', [entry('<b>굵게</b>', '010-0000-0605', '서울시 가나구 <script>alert(1)</script> 3')]);
  const odd = await find(b, '010-0000-0605');
  assert.ok(!odd.includes('<script>alert(1)') && !odd.includes('<b>굵게</b>') && odd.includes('&lt;b&gt;굵게&lt;/b&gt;'));
});
