// 지난 엑셀로 단골 주소록 채우기의 규칙 시험.
// 지킬 것: 받는 분의 칸을 제목으로 찾는다(보내는 분의 칸과 헷갈리지 않는다), 번호나 주소가 없는 줄은 넣지 않는다,
// 이미 기억한 주소는 지우지 않고 없는 주소만 더한다, 손님마다 최근 3개만 남긴다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneDigitsFromCell, findBookColumns, dateFromName, collectBook, trimBook, mergeEntries } from '../src/core/book.js';
import { EXPORT_HEADERS } from '../src/core/rows.js';

test('엑셀 칸의 전화번호: 앞의 0이 지워진 번호와 +82로 적힌 번호를 되살린다', () => {
  assert.equal(phoneDigitsFromCell('010-0000-0201'), '01000000201');
  assert.equal(phoneDigitsFromCell('1000000201'), '01000000201');     // 숫자 칸으로 저장돼 0이 지워짐
  assert.equal(phoneDigitsFromCell('+82 10-0000-0201'), '01000000201');
  assert.equal(phoneDigitsFromCell('7000000123'), '07000000123');
  assert.equal(phoneDigitsFromCell(''), '');
  assert.equal(phoneDigitsFromCell('모름'), '');
});

test('받는 분의 칸을 제목 줄에서 찾는다', () => {
  // 우리가 내보내는 양식
  assert.deepEqual(findBookColumns([EXPORT_HEADERS, []]), { head: 0, phone: 2, addr: 3, name: 1 });
  // 보내는 분과 받는 분의 칸이 같이 있는 양식: 받는 분 것을 고른다. 우편번호는 주소가 아니다. 제목 줄 위에 다른 줄이 있어도 된다.
  const rows = [['택배 접수 목록'], [], ['보내는분 성명', '보내는분 전화', '보내는분 주소', '수취인명', '수취인 우편번호', '수취인 주소', '수취인 연락처', '품목']];
  assert.deepEqual(findBookColumns(rows), { head: 2, phone: 6, addr: 5, name: 3 });
  // 이름 칸이 없어도 전화와 주소만 있으면 된다
  assert.deepEqual(findBookColumns([['휴대폰', '주소']]), { head: 0, phone: 0, addr: 1, name: -1 });
  // 제목 줄이 없으면 우리 양식의 순서로 본다 (셋째 칸이 전화번호처럼 생겼을 때만)
  assert.deepEqual(findBookColumns([['갈치 2', '김영희', '010-0000-0201', '서울시 가나구 다라로 12', '1']]), { head: -1, phone: 2, addr: 3, name: 1 });
  // 전화와 주소 칸을 찾을 수 없는 표
  assert.equal(findBookColumns([['품목', '수량', '값'], ['갈치', '2', '30000']]), null);
  assert.equal(findBookColumns([]), null);
});

test('보내는 분, 구매자, 주문자의 칸은 고르지 않는다. 가릴 수 없으면 못 찾았다고 한다 (12-14 검증)', () => {
  // 쇼핑몰 주문서 모양: 받는 분 전화에 구매자 주소가 짝지어지면 틀린 주소가 노란 표시만 달고 나간다. 배송지가 받는 분 주소다.
  const mall = [['구매자명', '구매자 연락처', '구매자 주소', '수취인명', '수취인 휴대폰', '배송지', '상품명'],
    ['박민수', '010-0000-0306', '부산시 마바구 사아로 7', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', '갈치']];
  assert.deepEqual(findBookColumns(mall), { head: 0, phone: 4, addr: 5, name: 3 });
  const found = {};
  collectBook(found, mall, '2026-12-01');
  assert.deepEqual(Object.keys(found), ['01000000201']);
  assert.equal(found['01000000201'][0].address, '서울시 가나구 다라로 12 301호');
  // 받는 분 주소 칸이 아예 없으면(구매자 주소뿐) 못 찾았다고 한다. 구매자 주소를 대신 쓰지 않는다.
  assert.equal(findBookColumns([['구매자명', '구매자 연락처', '구매자 주소', '수취인명', '수취인 휴대폰', '상품명'], mall[1]]), null);
  // 주문자 연락처와 수령인 연락처가 같이 있고 주소는 하나: 수령인 연락처와 그 주소를 고른다
  assert.deepEqual(findBookColumns([['주문자', '주문자 연락처', '수령인', '수령인 연락처', '주소', '상품']]), { head: 0, phone: 3, addr: 4, name: 2 });
  // 제목이 두 줄인 양식: 윗줄이 보내는분 | 받는분 묶음이고 아랫줄에 성명, 전화번호, 주소가 두 번 나온다. 받는분 묶음의 칸을 고른다.
  const two = [['보내는분', '', '', '받는분', '', '', '품목'], ['성명', '전화번호', '주소', '성명', '전화번호', '주소', '품목명'],
    ['우리가게', '070-0000-0001', '부산시 가나구 다라로 1', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', '갈치 2']];
  assert.deepEqual(findBookColumns(two), { head: 1, phone: 4, addr: 5, name: 3 });
  const got = {};
  collectBook(got, two, '2026-12-01');
  assert.deepEqual(Object.keys(got), ['01000000201'], '가게 번호 아래에 가게 주소가 들어가면 안 된다');
  // 한 줄 제목에서 이름 칸에만 누구인지 적힌 양식: 그 오른쪽의 전화와 주소를 그 사람 것으로 본다
  assert.deepEqual(findBookColumns([['보내는분', '전화번호', '주소', '받는분', '전화번호', '주소']]), { head: 0, phone: 4, addr: 5, name: 3 });
  // 전화 칸이 둘인데 누구 것인지 가릴 단서가 없으면(전화, 휴대폰) 같은 사람의 것으로 보고 앞의 것을 쓴다.
  // 앞의 칸이 빈 줄에서는 뒤의 칸을 본다(phones).
  assert.deepEqual(findBookColumns([['이름', '전화', '휴대폰', '주소']]), { head: 0, phone: 1, addr: 3, name: 0, phones: [2] });
  // 제목 줄은 있는데 받는 분 칸을 못 골랐으면, 자리 순서로 넘겨짚지 않는다 (셋째 칸이 전화번호처럼 생겼어도)
  assert.equal(findBookColumns([['보내는분 성명', '보내는분 주소', '보내는분 전화', '보내는분 주소2'], ['우리가게', '부산시 가나구', '070-0000-0001', '부산시 가나구 다라로 1']]), null);
  // 이메일 주소, 배송 메모는 주소가 아니다
  assert.equal(findBookColumns([['이름', '연락처', '이메일주소', '배송메모']]), null);
});

test('주소와 상세주소가 따로 있으면 이어 붙여 기억한다', () => {
  const rows = [['수령인', '연락처', '주소', '상세주소', '상품'], ['김영희', '010-0000-0201', '서울시 가나구 다라로 12', '가나아파트 3동 301호', '갈치']];
  assert.deepEqual(findBookColumns(rows), { head: 0, phone: 1, addr: 2, name: 0, detail: 3 });
  const found = {};
  collectBook(found, rows, '2026-12-01');
  assert.equal(found['01000000201'][0].address, '서울시 가나구 다라로 12 가나아파트 3동 301호');
  // 보내는 분의 상세주소는 붙이지 않는다
  const mixed = [['받는분', '받는분 전화', '받는분 주소', '보내는분 주소', '보내는분 상세주소'], ['김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', '부산시 가나구 다라로 1', '2층']];
  assert.equal(findBookColumns(mixed).detail, undefined);
});

test('파일 이름의 날짜를 읽는다. 달력에 없는 날은 날짜로 치지 않는다', () => {
  assert.equal(dateFromName('대한통운_20261201.xlsx'), '2026-12-01');
  assert.equal(dateFromName('대한통운_20261201_2.xlsx'), '2026-12-01');
  assert.equal(dateFromName('2026-11-30 택배.xlsx'), '2026-11-30');
  assert.equal(dateFromName('택배접수.xlsx'), '');
  assert.equal(dateFromName('대한통운_20261345.xlsx'), '');
  assert.equal(dateFromName('대한통운_20260230.xlsx'), '');
});

test('줄에서 손님 주소를 번호별로 모은다', () => {
  const found = {};
  const rows = [
    EXPORT_HEADERS,
    ['갈치 2', '김영희', '010-0000-0201', '서울시 가나구  다라로 12\n301호', 1],
    ['대하 1', '김영희', '1000000201', '서울시 가나구 다라로 12 301호', 1],       // 같은 손님, 같은 주소 (0이 지워진 번호)
    ['전복 1', '김영희 어머니', '010-0000-0201', '부산시 마바구 사아로 7', 1],     // 같은 번호, 다른 주소
    ['꽃게 1', '박민수', '', '대전시 가나구 다라로 9', 1],                         // 번호 없음
    ['꽃게 1', '최가을', '010-0000-0208', '모름', 1],                              // 주소가 너무 짧음
    ['', '', '', '', ''],                                                          // 빈 줄
    ['꽃게 1', '이순자', '010-0000-030', '대전시 가나구 다라로 11', 1],            // 한 자리 빠진 번호
  ];
  assert.deepEqual(collectBook(found, rows, '2026-12-01'), { rows: 3, skipped: 3 });
  assert.deepEqual(Object.keys(found), ['01000000201']);
  assert.deepEqual(found['01000000201'], [
    { name: '김영희', phone: '010-0000-0201', address: '서울시 가나구 다라로 12 301호', date: '2026-12-01' },
    { name: '김영희 어머니', phone: '010-0000-0201', address: '부산시 마바구 사아로 7', date: '2026-12-01' },
  ]);
  // 더 최근 파일에 같은 주소가 있으면 날짜와 이름을 최근 것으로 바꾼다. 더 옛 파일은 바꾸지 않는다.
  collectBook(found, [EXPORT_HEADERS, ['갈치', '김영희(딸)', '010-0000-0201', '서울시 가나구 다라로 12 301호', 1]], '2026-12-05');
  collectBook(found, [EXPORT_HEADERS, ['갈치', '옛 이름', '010-0000-0201', '부산시 마바구 사아로 7', 1]], '2026-11-01');
  assert.deepEqual(found['01000000201'].map((e) => [e.name, e.date]), [['김영희(딸)', '2026-12-05'], ['김영희 어머니', '2026-12-01']]);
  // 칸을 찾을 수 없는 표는 null
  assert.equal(collectBook(found, [['품목', '수량']], '2026-12-01'), null);
});

test('모은 주소는 손님마다 최근 것부터 3개만 남긴다', () => {
  const e = (address, date) => ({ name: '김영희', phone: '010-0000-0201', address, date });
  const found = { '01000000201': [e('주소 하나 1번지', '2026-11-01'), e('주소 둘 2번지', '2026-12-01'), e('주소 셋 3번지', '2026-10-01'), e('주소 넷 4번지', '2026-11-15')] };
  assert.deepEqual(trimBook(found)['01000000201'].map((x) => x.address), ['주소 둘 2번지', '주소 넷 4번지', '주소 하나 1번지']);
});

test('주소록에 합치기: 기억한 주소는 그대로 두고 없는 주소만 더한다', () => {
  const e = (address, date, name = '김영희') => ({ name, phone: '010-0000-0201', address, date });
  const mine = [e('서울시 가나구 다라로 12 301호', '2026-12-10')];
  // 같은 주소(빈칸만 다름)는 더하지 않는다. 바뀐 것이 없으면 null.
  assert.equal(mergeEntries(mine, [e('서울시 가나구 다라로 12  301호', '2026-12-01', '다른 이름')]), null);
  assert.equal(mergeEntries(mine, []), null);
  // 새 주소는 더하고 최근 것부터 둔다. 기억한 주소의 이름과 날짜는 바꾸지 않는다.
  assert.deepEqual(mergeEntries(mine, [e('부산시 마바구 사아로 7', '2026-12-01')]), [mine[0], e('부산시 마바구 사아로 7', '2026-12-01')]);
  assert.deepEqual(mergeEntries(mine, [e('부산시 마바구 사아로 7', '2026-12-12')]), [e('부산시 마바구 사아로 7', '2026-12-12'), mine[0]]);
  // 처음 보는 손님
  assert.deepEqual(mergeEntries(undefined, [e('부산시 마바구 사아로 7', '2026-12-01')]), [e('부산시 마바구 사아로 7', '2026-12-01')]);
  // 3개를 넘으면 가장 오래된 것이 빠진다
  const full = [e('주소 하나 1번지', '2026-12-10'), e('주소 둘 2번지', '2026-12-05'), e('주소 셋 3번지', '2026-12-01')];
  assert.deepEqual(mergeEntries(full, [e('주소 넷 4번지', '2026-12-07')]).map((x) => x.address), ['주소 하나 1번지', '주소 넷 4번지', '주소 둘 2번지']);
  // 가진 것보다 모두 오래된 주소는 들어갈 자리가 없다
  assert.equal(mergeEntries(full, [e('주소 넷 4번지', '2026-11-01')]), null);
});

test('날짜를 모르는 주소(이름에 날짜가 없는 파일)는 기억하던 주소를 밀어내지 않고, 자리가 남을 때만 맨 뒤에 더한다 (12-14 검증)', () => {
  const e = (address, date, undated) => ({ name: '김영희', phone: '010-0000-0201', address, date, ...(undated ? { undated: true } : {}) });
  const full = [e('주소 하나 1번지', '2026-12-10'), e('주소 둘 2번지', '2026-12-05'), e('주소 셋 3번지', '2026-12-01')];
  // 올린 날(가장 최근 날짜)로 적혀 있어도, 3개가 차 있으면 들어가지 않는다
  assert.equal(mergeEntries(full, [e('옛 주소 9번지', '2026-12-14', true), e('옛 주소 8번지', '2026-12-14', true)]), null);
  // 자리가 남으면 뒤에 더한다. 날짜가 가장 최근이어도 앞에 서지 않는다. 표시(undated)는 주소록에도 남는다.
  const two = full.slice(0, 2);
  assert.deepEqual(mergeEntries(two, [e('옛 주소 9번지', '2026-12-14', true), e('옛 주소 8번지', '2026-12-14', true)]),
    [...two, e('옛 주소 9번지', '2026-12-14', true)]);
  // 처음 보는 손님은 그대로 들어간다
  assert.deepEqual(mergeEntries(undefined, [e('옛 주소 9번지', '2026-12-14', true)]), [e('옛 주소 9번지', '2026-12-14', true)]);
  // 이미 기억한 주소와 같은 주소는 더하지 않는다
  assert.equal(mergeEntries(two, [e('주소 둘  2번지', '2026-12-14', true)]), null);
  // 모을 때: 같은 주소가 날짜 없는 파일과 날짜 있는 파일에 다 있으면 날짜를 아는 쪽을 따른다
  const head = ['품목명', '받는분성명', '받는분전화번호', '받는분주소', '박스수량'];
  const line = ['갈치', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', 1];
  const found = {};
  collectBook(found, [head, line], '2026-12-14', true);
  assert.equal(found['01000000201'][0].undated, true);
  collectBook(found, [head, line], '2026-11-01');
  assert.deepEqual([found['01000000201'][0].date, found['01000000201'][0].undated], ['2026-11-01', undefined]);
  // 추릴 때: 날짜를 아는 주소가 먼저다
  const mix = { k: [e('옛 주소 9번지', '2026-12-14', true), e('주소 하나 1번지', '2026-11-01'), e('주소 둘 2번지', '2026-10-01'), e('주소 셋 3번지', '2026-09-01')] };
  assert.deepEqual(trimBook(mix).k.map((x) => x.address), ['주소 하나 1번지', '주소 둘 2번지', '주소 셋 3번지']);
});

/* ==========================================================================
   세 번째 검증(12-14)에서 나온 지적: 틀린 주소를 기억하느니 못 읽었다고 알린다
   ========================================================================== */

const A = { n: '김가나', p: '010-0000-1111', a: '서울시 가나구 다라로 12', d: '301호' };
const B = { n: '박마바', p: '010-0000-2222', a: '부산시 사아구 자차로 34', d: '502호' };
// 제목 줄과 줄 하나로 된 표를 읽어 번호별 [이름, 주소]를 돌려준다. 칸을 못 찾았으면 null.
const read = (head, line) => {
  const found = {};
  return collectBook(found, [head, line], '2026-12-01') ? Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.map((x) => [x.name, x.address])])) : null;
};
const FULL = `${A.a} ${A.d}`;

test('칸 하나는 한 종류로만 본다: 배송지 연락처는 전화 칸이고, 수취인연락처는 이름 칸이 아니고, 상품이름은 이름 칸이 아니다', () => {
  assert.deepEqual(findBookColumns([['수령인', '배송지 연락처', '주소']]), { head: 0, phone: 1, addr: 2, name: 0 });
  assert.deepEqual(findBookColumns([['받는분', '배송지 전화번호', '배송지 주소']]), { head: 0, phone: 1, addr: 2, name: 0 });
  assert.deepEqual(read(['수령인', '배송지 연락처', '주소'], [A.n, A.p, FULL]), { '01000001111': [[A.n, FULL]] });
  assert.deepEqual(findBookColumns([['수취인연락처', '수취인명', '수취인주소']]), { head: 0, phone: 0, addr: 2, name: 1 });
  assert.deepEqual(findBookColumns([['상품이름', '이름', '전화', '주소']]), { head: 0, phone: 2, addr: 3, name: 1 });
});

test('주소가 두 칸으로 나뉜 표는 이어 붙인다. 이어 붙일 줄 모르는 모양이면 읽지 않는다', () => {
  for (const head of [['받는분', '전화번호', '주소1', '주소2'], ['받는분', '전화번호', '주소', '나머지주소'], ['받는분', '전화번호', '주소', '상세'], ['받는분', '전화번호', '기본주소', '상세 주소']]) {
    assert.deepEqual(read(head, [A.n, A.p, A.a, A.d]), { '01000001111': [[A.n, FULL]] }, head.join(' | '));
  }
  // 상세주소 칸이 주소 칸의 왼쪽에 있어도 주소 뒤에 붙인다
  assert.deepEqual(read(['받는분', '전화번호', '상세주소', '주소'], [A.n, A.p, A.d, A.a]), { '01000001111': [[A.n, FULL]] });
  // 시도, 시군구로 나뉜 표와 주소가 셋으로 나뉜 표는 읽지 않는다 (앞부분이나 동호수가 빠진 주소를 기억하게 된다)
  assert.equal(read(['받는분', '전화번호', '시도', '시군구', '도로명주소', '상세주소'], [A.n, A.p, '서울시', '가나구', '다라로 12', A.d]), null);
  assert.equal(read(['받는분', '전화번호', '주소1', '주소2', '주소3'], [A.n, A.p, '서울시 가나구', '다라로 12', A.d]), null);
  // 상세주소 칸이 주소 칸에서 멀리 떨어져 있으면 누구의 것인지 몰라서 읽지 않는다
  assert.equal(read(['받는분', '전화', '주소', '품목', '수량', '메모', '상세주소'], [A.n, A.p, A.a, '갈치', '2', '', A.d]), null);
  // 주소가 아닌 '상세'(상품상세)는 주소에 붙이지 않는다
  assert.deepEqual(read(['수령인', '연락처', '주소', '상품상세'], [A.n, A.p, FULL, '갈치 2마리 손질']), { '01000001111': [[A.n, FULL]] });
  // 도로명주소와 지번주소가 같이 있으면 도로명주소를 쓰고, 상세주소를 붙인다
  assert.deepEqual(read(['받는분', '전화번호', '지번주소', '도로명주소', '상세주소'], [A.n, A.p, '서울시 가나구 다라동 1-2', A.a, A.d]), { '01000001111': [[A.n, FULL]] });
});

test('다른 곳(반품지)의 상세주소는 받는 분 주소에 붙이지 않는다', () => {
  assert.deepEqual(read(['받는분', '전화', '주소', '메모', '반품지 주소', '반품지 상세주소'], [A.n, A.p, FULL, '', B.a, '3층 창고']), { '01000001111': [[A.n, FULL]] });
});

test('두 사람이 적힌 표에서 받는 분의 칸을 못 찾으면, 누구 것인지 안 적힌 칸으로 대신하지 않는다', () => {
  // 받는 분의 주소 칸(도착지)을 알아본다
  assert.deepEqual(read(['이름', '전화', '주소', '받는분', '받는분전화', '도착지'], [B.n, B.p, B.a, A.n, A.p, A.a]), { '01000001111': [[A.n, A.a]] });
  // 받는 분의 주소 칸 제목을 모르면(보낼곳) 읽지 않는다. 앞쪽의 '주소'는 다른 사람의 것이다
  assert.equal(read(['이름', '전화', '주소', '받는분', '받는분전화', '보낼곳'], [B.n, B.p, B.a, A.n, A.p, A.a]), null);
  // 받는 분의 전화 칸(H.P)을 알아본다. 주문자 옆의 '연락처'는 고르지 않는다
  assert.deepEqual(read(['주문자', '연락처', '수령인', '수령인 H.P', '주소'], [B.n, B.p, A.n, A.p, A.a]), { '01000001111': [[A.n, A.a]] });
  // 받는 분의 전화 칸 제목을 모르면(수령인 번호) 읽지 않는다. 주문자의 연락처에 받는 분의 주소를 짝짓지 않는다
  assert.equal(read(['주문자', '연락처', '수령인', '수령인 번호', '주소'], [B.n, B.p, A.n, A.p, A.a]), null);
  // 고객(주문한 사람)과 수령인이 따로 있는 표: 수령인의 칸을 고른다
  assert.deepEqual(read(['고객명', '고객연락처', '수령인', '수령인연락처', '배송지주소'], [B.n, B.p, A.n, A.p, A.a]), { '01000001111': [[A.n, A.a]] });
  // 고객뿐인 표에서는 고객이 받는 분이다
  assert.deepEqual(read(['고객명', '연락처', '주소'], [A.n, A.p, A.a]), { '01000001111': [[A.n, A.a]] });
  // 한 사람만 적힌 표: 주소 칸에만 '배송지'라고 적혀 있어도 이름과 연락처는 그 사람의 것이다
  assert.deepEqual(findBookColumns([['이름', '연락처', '배송지']]), { head: 0, phone: 1, addr: 2, name: 0 });
  // 보내는 분만 누구인지 적힌 표: 안 적힌 쪽이 받는 분이다 (앞에 있든 뒤에 있든)
  assert.deepEqual(findBookColumns([['이름', '연락처', '주소', '보내는분', '보내는분연락처']]), { head: 0, phone: 1, addr: 2, name: 0 });
  assert.deepEqual(findBookColumns([['보내는분', '보내는분연락처', '이름', '연락처', '주소']]), { head: 0, phone: 3, addr: 4, name: 2 });
});

test('제목을 알아보는 낱말: 받는이, H.P, 폰번호, 성함, 주소지, 영어 제목', () => {
  assert.deepEqual(read(['품목', '받는이', 'H.P', '배송메모', '주소'], ['갈치 2', A.n, A.p, '부재시 경비실에 맡겨주세요', A.a]), { '01000001111': [[A.n, A.a]] });
  assert.deepEqual(read(['Order', 'Name', 'Phone', 'Product', 'Address'], ['1', A.n, A.p, '제주 은갈치 2박스', A.a]), { '01000001111': [[A.n, A.a]] });
  assert.deepEqual(read(['주문일', '성함', '폰번호', '상품명 및 수량', '주소지'], ['12/1', A.n, A.p, '제주 은갈치 2박스', A.a]), { '01000001111': [[A.n, A.a]] });
});

test('제목 줄을 알아보지 못한 표는 자리 순서로 넘겨짚지 않는다 (넷째 칸이 주소가 아닐 수 있다)', () => {
  assert.equal(read(['차례', '누구', '어디로 걸지', '무엇을', '어디로'], ['1', A.n, A.p, '제주 은갈치 2박스', A.a]), null);
  // 제목 줄 없이 우리 양식의 순서로 적힌 표는 읽는다. 맨 위에 큰 제목 한 칸이 있어도 된다.
  const line = ['갈치 2', A.n, A.p, A.a, '1'];
  assert.deepEqual(findBookColumns([line]), { head: -1, phone: 2, addr: 3, name: 1 });
  assert.deepEqual(findBookColumns([['택배 접수 목록'], line]), { head: 0, phone: 2, addr: 3, name: 1 });
});

test('제목 줄 위의 안내 줄이나, 주소에 "전화"와 "주소"라는 글자가 든 주문 줄을 제목 줄로 보지 않는다', () => {
  assert.deepEqual(findBookColumns([['주문서 (전화번호, 주소 필수)'], ['전화번호', '이름', '주소'], [A.p, A.n, A.a]]), { head: 1, phone: 0, addr: 2, name: 1 });
  assert.deepEqual(findBookColumns([['※ 받는 분 전화번호와 주소를 꼭 적어 주세요'], EXPORT_HEADERS, ['갈치 2', A.n, A.p, A.a, 1]]), { head: 1, phone: 2, addr: 3, name: 1 });
  // 긴 안내 글은 묶음 제목(보내는분 | 받는분)으로 보지 않는다
  assert.deepEqual(findBookColumns([['보내는 분 정보는 적지 않아도 됩니다', '(전화번호만)'], ['이름', '전화번호', '주소']]), { head: 1, phone: 1, addr: 2, name: 0 });
  // 한 칸짜리 큰 제목도 묶음 제목이 아니다 ('배송'이라는 글자가 있어도 아래 칸을 모두 받는 분 것으로 보지 않는다)
  assert.deepEqual(findBookColumns([['배송 목록'], ['보내는분', '전화번호', '주소', '받는분', '전화번호', '주소']]), { head: 1, phone: 4, addr: 5, name: 3 });
  // 제목 없는 우리 양식의 첫 줄에 그런 글자가 있어도 주문 줄로 읽는다
  const found = {};
  const got = collectBook(found, [['갈치 2 (전화 주세요)', A.n, A.p, `${A.a} (주소 확인)`, '1']], '2026-12-01');
  assert.deepEqual([got && got.rows, Object.keys(found)], [1, ['01000001111']]);
  // 제목에 전화번호 보기가 적혀 있어도 제목 줄이다
  assert.deepEqual(findBookColumns([['이름', '연락처(예: 010-0000-0000)', '주소']]), { head: 0, phone: 1, addr: 2, name: 0 });
});

test('묶음 제목의 다른 낱말(송화인 | 수화인, 보내실 분 | 받으실 분)과, 묶음 제목과 제목 줄 사이의 빈 줄', () => {
  const line = ['우리가게', '070-0000-0001', '부산시 가나구 다라로 1', A.n, A.p, A.a];
  const head = ['성명', '전화', '주소', '성명', '전화', '주소'];
  assert.deepEqual(findBookColumns([['송화인', '', '', '수화인', '', ''], head, line]), { head: 1, phone: 4, addr: 5, name: 3 });
  assert.deepEqual(findBookColumns([['보내실 분', '', '', '받으실 분', '', ''], [], head, line]), { head: 2, phone: 4, addr: 5, name: 3 });
});

test('날짜를 모르는 주소를 먼저 넣었어도, 나중에 넣은 날짜 있는 주소가 앞에 서고 자리가 없으면 날짜 모르는 주소가 밀린다', () => {
  const e = (address, date, undated) => ({ name: '김영희', phone: '010-0000-0201', address, date, ...(undated ? { undated: true } : {}) });
  const olds = [7, 8, 9].map((n) => e(`부산시 마바구 사아로 ${n}번지`, '2026-12-14', true));
  const real = e('서울시 가나구 다라로 12 301호', '2026-12-12');
  // 올리는 순서가 달라도 결과가 같다
  const undatedFirst = mergeEntries(mergeEntries(undefined, olds), [real]);
  const datedFirst = mergeEntries(mergeEntries(undefined, [real]), olds);
  assert.deepEqual(undatedFirst, [real, olds[0], olds[1]]);
  assert.deepEqual(datedFirst, undatedFirst);
  // 자리가 남아 있을 때도 날짜를 아는 주소가 앞에 선다
  assert.deepEqual(mergeEntries([olds[0]], [real]), [real, olds[0]]);
  // 날짜를 모르던 주소가 날짜 있는 파일에도 있으면 그 날짜를 알게 된다
  assert.deepEqual(mergeEntries([olds[0]], [e(olds[0].address, '2026-12-01')]), [e(olds[0].address, '2026-12-01')]);
  // 날짜를 모르는 주소끼리는 먼저 기억한 것이 남는다
  assert.equal(mergeEntries(olds, [e('옛 주소 1번지', '2026-12-14', true)]), null);
});

/* ==========================================================================
   세 번째 검증을 반영한 뒤 일부러 망가뜨려 보고 더한 시험 (12-14)
   ========================================================================== */

test('맨 위의 큰 제목 한 칸에 "연락처"라는 글자가 있어도 제목 줄로 보지 않는다 (제목 없는 우리 양식은 그대로 읽는다)', () => {
  const line = ['갈치 2', A.n, A.p, A.a, '1'];
  assert.deepEqual(findBookColumns([['택배 연락처 목록'], line]), { head: 0, phone: 2, addr: 3, name: 1 });
});

test('받는 분이라고 적힌 칸이 왼쪽에서 이어 본 칸보다 먼저다', () => {
  // 받는분 | 전화 | 받는분휴대폰: 둘 다 받는 분의 번호지만, 받는 분이라고 적힌 칸을 고른다
  const got = read(['품목', '받는분', '전화', '받는분휴대폰', '주소'], ['갈치 2', A.n, '070-0000-0009', A.p, A.a]);
  assert.deepEqual(got, { '01000001111': [[A.n, A.a]] });
});

test('맨 위에 가게 정보 줄이 있고 제목 줄을 고르지 못한 표는 자리 순서로 넘겨짚지 않는다', () => {
  // 첫 줄의 셋째 칸이 전화번호(가게 번호)지만, 아래에 우리가 못 고른 제목 줄이 있다. 자리 순서로 읽으면 가게 주소가 손님 주소로 들어간다.
  const rows = [['보내는분', '우리가게', '070-0000-0001', '부산시 가나구 다라로 1'],
    ['이름', '품목', '연락처', '시도', '시군구', '주소'],
    [A.n, '갈치 2', A.p, '서울시', '가나구', '다라로 12']];
  assert.equal(findBookColumns(rows), null);
  assert.equal(collectBook({}, rows, '2026-12-01'), null);
});

test('우리가 모르는 종류의 칸(배송메모)은 누구 칸인지 알려 주지 않는다: 고객명 | 연락처 | 주소 | 배송메모', () => {
  // '배송'이라는 글자 때문에 받는 분 칸이 따로 있는 표로 보면, 고객이 주문한 사람이 되어 읽지 못한다
  const got = read(['고객명', '연락처', '주소', '배송메모'], [A.n, A.p, A.a, '문 앞에 놓아 주세요']);
  assert.deepEqual(got, { '01000001111': [[A.n, A.a]] });
});

test('날짜를 모르는 주소끼리는 올린 날이 달라도 먼저 기억한 것이 남는다', () => {
  const e = (address, date) => ({ name: '김영희', phone: '010-0000-0201', address, date, undated: true });
  const olds = [7, 8, 9].map((n) => e(`부산시 마바구 사아로 ${n}번지`, '2026-12-10'));
  // 더 나중에 올린 파일의 주소라고 앞에 서거나 기억하던 주소를 밀어내지 않는다 (올린 날은 보낸 날이 아니다)
  assert.equal(mergeEntries(olds, [e('옛 주소 1번지', '2026-12-20')]), null);
  assert.deepEqual(mergeEntries(olds.slice(0, 2), [e('옛 주소 1번지', '2026-12-20')]), [olds[0], olds[1], e('옛 주소 1번지', '2026-12-20')]);
});

/* ---------- 네 번째 검증 (12-14): 칸 고르기의 퇴행과 남은 구멍 ---------- */
// 받는 분이 아닌 사람의 번호 아래에 주소가 들어가거나, 받는 분 번호 아래에 다른 사람의 주소가 들어가면 실패한다.
// 못 읽는 것(null)은 안전한 쪽이라 통과로 친다. 표와 값은 모두 지어낸 것이다.
const GIVER = ['박민수', '010-0000-0306'];                         // 주문한 사람 (보내는 쪽)
const TAKER = ['김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호']; // 받는 사람
const readBook = (rows) => { const found = {}; collectBook(found, rows, '2026-12-01'); return found; };
function noCrossPair(rows) {
  const found = readBook(rows);
  assert.equal(found['01000000306'], undefined, `주문한 사람의 번호 아래에 주소가 들어감: ${JSON.stringify(found['01000000306'])}`);
  for (const e of found['01000000201'] || []) assert.equal(e.address, TAKER[2], `받는 사람 번호 아래에 다른 주소: ${e.address}`);
  return found;
}
const TWO = ['보내는분', '연락처', '받는분', '연락처', '주소'];

test('제목 줄 위의 큰 제목(날짜, 건수, 가게 이름)을 묶음 제목으로 보지 않는다', () => {
  for (const rows of [
    [['12/1 발송분', '총 3건'], TWO, [...GIVER, ...TAKER]],
    [['12월 1일 배송 명단', '2026-12-01'], [], TWO, [...GIVER, ...TAKER]],
    [['택배 발송 목록', '가나수산'], ['주문자', '연락처', '받는분', '연락처', '주소'], [...GIVER, ...TAKER]],
  ]) {
    assert.deepEqual(Object.keys(noCrossPair(rows)), ['01000000201'], JSON.stringify(rows[0]));
  }
  // 받는 사람 번호에 보내는 쪽(가게)의 주소가 짝지어지지 않는다
  const shop = [['12/1 발송분', '총 1건'], ['보내는분', '보내는분연락처', '주소', '받는분', '연락처', '주소'], ['가나수산', '070-0000-0001', '부산시 가나구 다라로 1', ...TAKER]];
  assert.deepEqual(findBookColumns(shop), { head: 1, phone: 4, addr: 5, name: 3 });
  // 묶음 제목은 그대로 알아본다 (누구인지 적힌 짧은 칸이 둘 넘고, 숫자가 없다)
  assert.deepEqual(findBookColumns([['보내는분', '', '', '받는분', '', '', '품목'], ['성명', '전화번호', '주소', '성명', '전화번호', '주소', '품목명']]), { head: 1, phone: 4, addr: 5, name: 3 });
});

test("'수령자', '수취자', '보낸분', '신청인', '받을분'도 누구의 칸인지 알아본다", () => {
  for (const head of [
    ['보낸분', '연락처', '수령자', '연락처', '주소'],
    ['이름', '연락처', '수령자', '연락처', '주소'],
    ['성명', '전화', '수취자', '전화', '배송주소'],
    ['신청인', '연락처', '받을분', '연락처', '주소'],
    ['보낸사람', '연락처', '수령자명', '연락처', '주소'],
  ]) {
    assert.deepEqual(Object.keys(noCrossPair([head, [...GIVER, ...TAKER]])), ['01000000201'], head.join('|'));
  }
});

test('누가 받는 분인지 적히지 않은 두 사람의 표, 주문한 사람의 연락처만 있는 표는 읽지 않는다', () => {
  assert.equal(findBookColumns([['이름', '연락처', '이름', '연락처', '주소'], [...GIVER, ...TAKER]]), null);
  assert.equal(findBookColumns([['주문 연락처', '받는분', '받는분 주소'], ['010-0000-0306', '김영희', TAKER[2]]]), null);
  // 한 사람의 칸만 있으면 그 사람이 받는 분이다
  assert.deepEqual(findBookColumns([['이름', '연락처', '주소', '품목']]), { head: 0, phone: 1, addr: 2, name: 0 });
});

test('배송기사의 연락처, 배송지 이름과 배송 메세지는 받는 분의 칸이 아니다', () => {
  const found = readBook([['받는분', '전화번호', '주소', '품목', '배송기사', '배송기사 연락처'], ['김영희', '010-0000-0201', TAKER[2], '갈치', '이기사', '010-0000-0999']]);
  assert.deepEqual(Object.keys(found), ['01000000201']);
  assert.deepEqual(findBookColumns([['수취인명', '수취인연락처', '배송지명', '배송지', '배송지메세지']]), { head: 0, phone: 1, addr: 3, name: 0 });
});

test('묶음 제목이 칸과 한 칸 어긋난 표는 읽지 않는다 (받는 분 기록에 주문한 사람의 이름이 들어가지 않게)', () => {
  const rows = [['', '보내는분', '', '', '받는분', ''], ['이름', '연락처', '주소', '이름', '연락처', '주소'], [...GIVER, '부산시 마바구 사아로 7', ...TAKER]];
  assert.equal(findBookColumns(rows), null);
  // 맞게 적힌 묶음 제목은 읽는다
  const ok = [['보내는분', '', '', '받는분', '', ''], ['이름', '연락처', '주소', '이름', '연락처', '주소'], [...GIVER, '부산시 마바구 사아로 7', ...TAKER]];
  assert.deepEqual(readBook(ok)['01000000201'].map((e) => e.name), ['김영희']);
});

test('주소(전체) 칸이 상세주소로 이미 끝나면 상세주소를 두 번 붙이지 않는다', () => {
  const head = ['수령인', '수령인 휴대전화', '수령인 주소(전체)', '수령인 상세 주소'];
  assert.equal(readBook([head, ['김영희', '010-0000-0201', TAKER[2], '301호']])['01000000201'][0].address, TAKER[2]);
  // 상세주소가 주소에 없으면 붙인다. 끝의 숫자 한 글자만 같은 것은 같은 것으로 보지 않는다.
  assert.equal(readBook([head, ['김영희', '010-0000-0201', '서울시 가나구 다라로 12', '301호']])['01000000201'][0].address, TAKER[2]);
  assert.equal(readBook([head, ['김영희', '010-0000-0201', '서울시 가나구 다라로 101', '1']])['01000000201'][0].address, '서울시 가나구 다라로 101 1');
});

test('받는 분 전화 칸이 둘이고 앞의 칸이 비었으면 뒤의 칸을 쓴다', () => {
  const found = readBook([['수령인', '수령인 전화번호', '수령인 휴대전화', '주소'], ['김영희', '', '010-0000-0201', TAKER[2]]]);
  assert.deepEqual(Object.keys(found), ['01000000201']);
  // 보내는 쪽의 전화 칸은 대신 보지 않는다
  assert.deepEqual(Object.keys(readBook([['보내는분', '보내는분 전화', '받는분', '받는분 전화', '주소'], ['가나수산', '070-0000-0001', '김영희', '', TAKER[2]]])), []);
});

test('같은 주소가 더 최근 파일에 다시 나오면 그 날짜가 된다. 올리는 순서와 상관없이 최근에 보낸 주소가 남는다', () => {
  const e = (address, date) => ({ name: '김영희', phone: '010-0000-0201', address, date });
  const [A, B, C, D] = [1, 2, 3, 4].map((n) => `서울시 가나구 다라로 ${n}번지`);
  let up = mergeEntries(undefined, [e(A, '2026-06-01')]);
  for (const x of [e(C, '2026-08-01'), e(B, '2026-09-01'), e(A, '2026-12-01')]) up = mergeEntries(up, [x]) || up;
  assert.deepEqual(up.map((x) => [x.address, x.date]), [[A, '2026-12-01'], [B, '2026-09-01'], [C, '2026-08-01']]);
  assert.deepEqual(mergeEntries(up, [e(D, '2026-10-01')]).map((x) => x.address), [A, D, B]);
  // 옛 파일이 다시 와도 날짜를 거꾸로 돌리지 않는다
  assert.equal(mergeEntries(up, [e(A, '2026-07-01')]), null);
});

test('칸 고르기의 가장자리 넷 (네 번째 검증에서 일부러 망가뜨려도 시험이 못 잡던 자리)', () => {
  // 묶음 제목의 '받는분'도 '고객'을 주문한 사람으로 보게 한다 (고객 | 받는분 묶음)
  assert.deepEqual(findBookColumns([['고객', '', '받는분', '', ''], ['이름', '연락처', '이름', '연락처', '주소']]), { head: 1, phone: 3, addr: 4, name: 2 });
  // 두 사람이 적힌 표에서 누구 것인지 모르는 상세주소는 붙이지 않는다 (받는 분의 주소만 기억한다)
  assert.deepEqual(findBookColumns([['받는분', '받는분 연락처', '주소', '이름', '연락처', '상세주소']]), { head: 0, phone: 1, addr: 2, name: 0 });
  // 상세주소로 볼 칸이 둘이면 어느 것을 붙일지 모르니 읽지 않는다
  assert.equal(findBookColumns([['받는분', '연락처', '주소', '상세주소', '동호수']]), null);
  // 제목 줄이 없는 표: 셋째 칸이 전화번호여도 넷째 칸이 주소처럼 길지 않으면 우리 양식으로 넘겨짚지 않는다
  assert.equal(findBookColumns([['갈치', '김영희', '010-0000-0201', '12', '1']]), null);
});

test('칸 고르기의 가장자리 (네 번째 검증을 반영한 코드를 일부러 망가뜨려도 시험이 못 잡던 자리)', () => {
  // '받을분'은 받는 분이라고 적힌 칸이다. 누구 것인지 안 적힌 이름 칸이 같이 있어도 받을분의 칸을 고른다.
  assert.deepEqual(findBookColumns([['받을분', '받을분 연락처', '받을분 주소', '이름', '연락처']]), { head: 0, phone: 1, addr: 2, name: 0 });
  assert.deepEqual(findBookColumns([['이름', '연락처', '받을분', '받을분 연락처', '받을분 주소']]), { head: 0, phone: 3, addr: 4, name: 2 });
  // 누구인지 적힌 낱말이 둘 있어도 숫자가 든 칸이나 긴 칸의 줄은 묶음 제목이 아니다 (큰 제목, 안내 글)
  for (const above of [['보낸 날 12/1', '', '받는 곳 3건'], ['보내는분(1)', '받는분(2)'], ['보내는 분은 가나수산입니다 확인 바랍니다', '받는분 목록입니다 꼭 확인해 주세요']]) {
    assert.deepEqual(findBookColumns([above, ['이름', '연락처', '주소']]), { head: 1, phone: 1, addr: 2, name: 0 }, above.join('|'));
  }
  // 한 글자짜리 상세주소는 주소 끝과 같아 보여도 붙인다 (우연히 같은 것일 수 있다. 덜 붙여 집을 잃느니 한 번 더 적는다)
  const head = ['수령인', '수령인 휴대전화', '수령인 주소(전체)', '수령인 상세 주소'];
  assert.equal(readBook([head, ['김영희', '010-0000-0201', '서울시 가나구 다라로 1', '1']])['01000000201'][0].address, '서울시 가나구 다라로 1 1');
  // 같은 주소가 더 최근 파일에 나오면 이름도 그 파일의 것으로 바꾼다
  const e = (name, date) => ({ name, phone: '010-0000-0201', address: TAKER[2], date });
  assert.deepEqual(mergeEntries(mergeEntries(undefined, [e('김영희', '2026-06-01')]), [e('김영희(딸)', '2026-12-01')]).map((x) => [x.name, x.date]), [['김영희(딸)', '2026-12-01']]);
});

test('배송 메세지 칸은 주소 칸 앞에 있어도 주소로 고르지 않는다 (메시지와 메세지 둘 다)', () => {
  assert.deepEqual(findBookColumns([['받는분', '받는분전화', '배송지메세지', '받는분주소']]), { head: 0, phone: 1, addr: 3, name: 0 });
  assert.deepEqual(findBookColumns([['받는분', '받는분전화', '배송지메시지', '받는분주소']]), { head: 0, phone: 1, addr: 3, name: 0 });
});

test('발신인, 발송인의 연락처는 받는 분 번호로 고르지 않는다 (이름 칸이 하나 더 있는 표)', () => {
  for (const who of ['발신인', '발신자', '발송인', '발송자']) {
    assert.deepEqual(findBookColumns([[who, '연락처', '이름', '전화', '주소']]), { head: 0, phone: 3, addr: 4, name: 2 }, who);
  }
});

test('사람의 칸이 어디서 갈리는지 모르는 표는 읽지 않는다 (12-14 다섯 번째 검증, 지어낸 표 흔들기에서 찾음)', () => {
  const f = (head) => findBookColumns([head]);
  // 입금자의 번호가 입금자 이름 앞에 있다. 받는 사람이라고 적힌 칸과 보내는 쪽 칸이 다 있으니, 누구 것인지 안 적힌 HP를 받는 분 번호로 고르지 않는다
  assert.equal(f(['상품명', 'HP', '입금자 명', '주소', '전화번호', '받는사람명', 'Address']), null);
  // 누구 것인지 안 적힌 전화 칸이 이름 칸을 사이에 두고 갈라져 있다
  assert.equal(f(['휴대폰', '입금자 이름', '주소지', '배송메모', '이름', '휴대전화', '전화번호', '주소지']), null);
  // '배송주소'(받는 곳)는 그 오른쪽 칸까지 받는 분 것이라고 알려 주지 않는다. 뒤의 전화번호는 고객명의 것일 수 있다
  assert.equal(f(['성명', '휴대폰', '배송주소', '품목', '전화번호', '고객명', '주소']), null);
  // 사람이 둘인데 첫 이름 칸보다 앞에 누구 것인지 안 적힌 전화 칸이 있다 (이름이 먼저 오는 표가 아니다)
  assert.equal(f(['전화', '받으실분성명', 'Address', '주문일', '핸드폰', '주문자 성명', 'Address']), null);
  // '배송지이름'은 이름으로 고르지 않지만 다른 사람의 칸이 시작되는 자리다
  assert.equal(f(['배송메모', '고객명', 'Tel', '상품명', '배송지이름', '전화번호', '연락처', '배송지']), null);
  // 받는 사람이라고 적힌 칸 없이 이름 칸이 둘이면 고객이 누구인지 모른다
  assert.equal(f(['고객명', '성명', '연락처', '주소']), null);
});

test('가게와 받는 곳의 칸을 받는 분의 칸과 가린다 (12-14 다섯 번째 검증)', () => {
  const f = (head) => findBookColumns([head]);
  // '고객센터 전화'는 가게의 번호다 ('고객'이 들어 있어도 받는 분이 아니다)
  assert.deepEqual(f(['이름', '연락처', '배송지', '품목', '고객센터 전화']), { head: 0, phone: 1, addr: 2, name: 0 });
  for (const shop of ['상담 전화', '대표번호', '업체 연락처', '매장 전화', '회사 전화']) {
    assert.deepEqual(f(['이름', '연락처', '주소', shop]), { head: 0, phone: 1, addr: 2, name: 0 }, shop);
  }
  // 받는 곳의 전화 칸이 따로 있으면 고객은 주문한 사람이다. 고객명을 받는 분 이름으로 쓰지 않는다
  assert.deepEqual(f(['고객명', '핸드폰', 'HP', '배송지 명', '배송지 주소(전체)', '배송지연락처']), { head: 0, phone: 5, addr: 4, name: -1 });
  // 받는 곳의 전화 칸이 없으면 고객이 받는 분이다
  assert.deepEqual(f(['고객명', '연락처', '배송지']), { head: 0, phone: 1, addr: 2, name: 0 });
  // '배송지' 칸과 '배송지주소' 칸이 같이 있으면 '주소'라고 적힌 칸이 주소다
  assert.deepEqual(f(['받는분', '연락처', '배송지', '배송지주소']), { head: 0, phone: 1, addr: 3, name: 0 });
});

test('묶음 제목이 있는 표: 칸 제목에 묶음과 같은 사람이 적혀 있으면 순서가 달라도 읽고, 안 적힌 칸이 이름보다 앞이면 읽지 않는다', () => {
  // 받으실분의 칸이 모두 받으실분이라고 적혀 있다 (전화가 이름보다 앞이어도 그 사람의 칸이다)
  assert.deepEqual(findBookColumns([['', '받으실분', '', '', '', '구매자', ''], ['상품명', '받으실분전화번호', '받으실분', '받으실분주소', '주문일', '구매자HP', '구매자 성명']]), { head: 1, phone: 1, addr: 3, name: 2 });
  // 받는분 묶음의 첫 칸이 누구 것인지 안 적힌 연락처이고 이름이 그 뒤에 있다 (앞 사람의 마지막 칸이 이 묶음에 들었을 수 있다)
  assert.equal(findBookColumns([['', '받는분', '', '', '구매자', ''], ['상품명', '연락처', '이름', '주소', '이름', '연락처']]), null);
});

test('일부러 망가뜨려 봤을 때 못 잡은 자리 (12-14): 고객 번호와 받는 곳 번호가 따로 있는 표, 보내는 쪽과 받는 쪽이 다 적힌 표', () => {
  const f = (head) => findBookColumns([head]);
  // 고객의 번호와 받는 곳의 번호가 따로 있으면 고객은 주문한 사람이다. 고객의 번호를 받는 분 번호로 고르지 않는다
  // ('배송지 명' 같은 칸이 없어도 그렇다. 고르면 주문한 사람의 번호 아래에 받는 곳의 주소가 기억된다)
  for (const head of [['고객명', '고객 연락처', '배송지 연락처', '배송지 주소'], ['고객', '고객 휴대폰', '배송지 전화', '배송지 주소']]) {
    assert.deepEqual(f(head), { head: 0, phone: 2, addr: 3, name: -1 }, head.join(' | '));
  }
  // 보내는 쪽 칸과 받는 쪽 칸이 다 있는 표에서, 누구 것인지 안 적힌 이름과 전화(입금자의 것일 수 있다)를 받는 분의 것으로 고르지 않는다
  for (const head of [['입금자명', '받는분 주소', '이름', '전화'], ['보내는 분', '받는 분 주소', '이름', '전화번호'], ['주문자명', '수령인 주소', '이름', '휴대폰']]) {
    assert.equal(f(head), null, head.join(' | '));
  }
});

/* ---------- 12-14 여섯 번째 검증에서 찾은 것 (고치기 전에는 다른 사람의 번호 아래에 받는 분 주소가 기억되거나, 상세주소가 빠졌다) ---------- */

const V6R = { name: '김영희', phone: '010-0000-0201', addr: '서울시 가나구 다라로 12', detail: '301호' };
const V6S = { name: '박민수', phone: '010-0000-0306', addr: '부산시 마바구 사아로 7' };
const V6SHOP = { name: '가나수산', phone: '070-0000-0001', addr: '대구시 가나구 마바로 3' };
// 표를 읽어 '번호:이름/주소' 모양으로 (읽지 않았으면 빈 글자)
const v6read = (rows) => { const f = {}; collectBook(f, rows, '2026-12-01'); return Object.entries(f).map(([k, v]) => `${k}:${v.map((e) => `${e.name}/${e.address}`).join(';')}`).join(' '); };

test('여섯 번째 검증 H3: 우리가 모르던 낱말(회원, 예약자, 선물하시는분, 담당자, 영어 제목)이 붙은 다른 사람의 칸을 받는 분 칸으로 고르지 않는다', () => {
  const R = V6R, S = V6S, SHOP = V6SHOP;
  const tables = [
    [['Sender', 'Sender Phone', 'Recipient', 'Recipient Phone', 'Address'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['Shipper', 'Shipper Tel', 'Consignee', 'Consignee Tel', 'Consignee Address'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['Buyer Phone', 'Receiver', 'Receiver Phone', 'Address'], [S.phone, R.name, R.phone, R.addr]],
    [['이름', '회원 연락처', '연락처', '주소'], [R.name, S.phone, R.phone, R.addr]],
    [['예약자 연락처', '연락처', '주소', '품목'], [S.phone, R.phone, R.addr, '갈치 2']],
    [['받는분', '선물하시는분 연락처', '연락처', '주소'], [R.name, S.phone, R.phone, R.addr]],
    [['이름', '담당자 연락처', '연락처', '주소'], [R.name, SHOP.phone, R.phone, R.addr]],
  ];
  // 영어 제목과 '선물하시는분'은 받는 분을 맞게 읽는다. 회원, 예약자, 담당자가 섞인 표는 읽지 않아도 된다
  // (일곱 번째 검증 뒤: 다른 사람의 칸이 같은 종류로 있는 표에서는 누구 것인지 안 적힌 칸을 받는 분 것으로 고르지 않는다)
  tables.forEach((rows, n) => {
    const got = v6read(rows);
    const may = n >= 3 && n !== 5;
    assert.ok((may && got === '') || (got.startsWith(`01000000201:`) && got.includes(`/${R.addr}`) && !got.includes('01000000306') && !got.includes('07000000001')), `${rows[0].join(' | ')}: ${got}`);
  });
  // 누구 것인지 모르는 낱말이 붙은 앞 칸이 있으면 읽지 않아도 된다 (다른 사람의 번호에 짝짓지만 않으면 된다)
  assert.ok(['', `01000000201:/${R.addr}`].includes(v6read([['송신인 연락처', '연락처', '주소'], [S.phone, R.phone, R.addr]])));
});

test('여섯 번째 검증 H4: 도로명주소 칸을 먼저 고르는 규칙이 다른 사람이나 가게의 주소로 건너가지 않는다', () => {
  const R = V6R, S = V6S, SHOP = V6SHOP;
  // 누구 것인지 안 적힌 두 사람의 표: 고른 번호와 같은 사람의 주소여야 한다
  const two = v6read([['이름', '연락처', '주소', '연락처', '도로명주소'], [S.name, S.phone, S.addr, R.phone, R.addr]]);
  assert.ok(two === '' || two === `01000000306:${S.name}/${S.addr}` || two === `01000000201:/${R.addr}`, two);
  // 받는 분 표 뒤의 가게 주소 칸
  for (const w of ['반송지 도로명주소', '사업장 도로명주소', '창고 도로명주소', '본사 도로명주소', '집하지 도로명주소', '픽업지 도로명주소', '도로명주소(가게)']) {
    assert.equal(v6read([['받는분', '연락처', '주소', w], [R.name, R.phone, R.addr, SHOP.addr]]), `01000000201:${R.name}/${R.addr}`, w);
  }
  assert.equal(v6read([['수령인', '연락처', '주소', '판매자', '도로명주소'], [R.name, R.phone, R.addr, SHOP.name, SHOP.addr]]), `01000000201:${R.name}/${R.addr}`);
});

test('여섯 번째 검증 H5: 받는 분 묶음에 이름 칸이 없어도 묶음 제목이 한 칸 밀린 표는 읽지 않는다', () => {
  const R = V6R, S = V6S;
  assert.equal(findBookColumns([['주문자', '받는분', '', ''], ['주문자명', '연락처', '연락처', '주소'], [S.name, S.phone, R.phone, R.addr]]), null);
  assert.equal(findBookColumns([['보내는분', '받는분', '', ''], ['보내는분 성명', '전화번호', '전화번호', '주소'], [S.name, S.phone, R.phone, R.addr]]), null);
  assert.equal(findBookColumns([['주문자', '', '받는분', '', ''], ['주문자명', '주문일', '휴대폰', '휴대폰', '배송지'], [S.name, '2026-12-01', S.phone, R.phone, R.addr]]), null);
  // 맞게 놓인 묶음은 읽는다
  assert.equal(v6read([['주문자', '', '받는분', ''], ['주문자명', '연락처', '연락처', '주소'], [S.name, S.phone, R.phone, R.addr]]), `01000000201:/${R.addr}`);
});

test('여섯 번째 검증 M2: 주소 칸 제목이 두 칸에 걸친 표(오른쪽 칸 제목이 비었거나 아래 줄에 기본 | 상세)는 상세주소까지 기억한다', () => {
  const R = ['김영희', '010-0000-0201', '서울시 가나구 다라로 12', '301호'];
  const want = '01000000201:김영희/서울시 가나구 다라로 12 301호';
  assert.equal(v6read([['이름', '연락처', '주소', ''], R]), want);
  assert.equal(v6read([['이름', '연락처', '주소', ''], ['', '', '기본', '상세'], R]), want);
  assert.equal(v6read([['이름', '연락처', '주소', ''], ['', '', '기본주소', '상세주소'], R]), want);
  assert.equal(v6read([['받는분', '', '', ''], ['성명', '전화', '주소', ''], R]), want);
  // 제목 안의 보기 글('연락처(예: 010-…)')은 누구의 칸인지 가리는 데 쓰지 않는다
  assert.equal(v6read([['이름', '연락처(예: 010-0000-0000)', '주소', '상세주소'], R]), want);
});

test('여섯 번째 검증 L4: 나라 번호를 괄호 안에 적거나 +없이 적거나 뒤에 0을 남긴 번호도 우리 번호로 되살린다', () => {
  assert.equal(phoneDigitsFromCell('(+82) 10-0000-0201'), '01000000201');
  assert.equal(phoneDigitsFromCell('82 10 0000 0201'), '01000000201');
  assert.equal(phoneDigitsFromCell('+82 (0)10-0000-0201'), '01000000201');
  assert.equal(phoneDigitsFromCell('(+82) 70-0000-0123'), '07000000123');
});

// 아래는 일부러 망가뜨리기에서 시험이 못 잡은 칸 고르기 규칙을 하나씩 가르는 표다 (12-14). 규칙 여럿이 같은 표를 겹쳐 지켜서,
// 위의 표로는 하나를 빼도 다른 규칙이 막아 주었다. 여기 표는 그 규칙 하나만 결과를 바꾼다.
test('여섯 번째 검증 뒤: 칸 고르기 규칙을 하나씩 가르는 표', () => {
  const R = V6R, S = V6S;
  // 영어 묶음 제목(Sender | Recipient)도 묶음으로 본다. 못 알아보면 이름 칸 둘의 표라 읽지 못한다
  assert.equal(v6read([['Sender', '', 'Recipient', '', ''], ['Name', 'Phone', 'Name', 'Phone', 'Address'], [S.name, S.phone, R.name, R.phone, R.addr]]), `01000000201:${R.name}/${R.addr}`);
  // '계약자명'처럼 누구인지 모르는 사람의 이름 칸 오른쪽은 그 사람의 칸이다. 받는 분 번호가 빈 줄에서 그 사람의 번호를 대신 쓰지 않는다
  assert.equal(v6read([['수령인', '연락처', '주소', '계약자명', '휴대폰'], [R.name, '', R.addr, S.name, S.phone]]), '');
  assert.equal(v6read([['수령인', '연락처', '주소', '계약자명', '휴대폰'], [R.name, R.phone, R.addr, S.name, S.phone]]), `01000000201:${R.name}/${R.addr}`);
  // '예약자', '회원'이라고만 적힌 칸(칸의 종류가 아닌 칸) 오른쪽도 그 사람의 칸이다
  for (const who of ['예약자', '회원']) {
    assert.equal(v6read([['받는분', '연락처', '주소', who, '휴대폰'], [R.name, '', R.addr, S.name, S.phone]]), '', who);
  }
  // 받는 분 묶음 안에 누구 것인지 모르는 낱말이 붙은 칸('안심 연락처')이 있어도 묶음과 어긋난 표로 보지 않는다
  assert.equal(v6read([['보내는분', '', '받는분', '', '', ''], ['성명', '연락처', '성명', '연락처', '안심 연락처', '주소'], [S.name, S.phone, R.name, R.phone, '', R.addr]]), `01000000201:${R.name}/${R.addr}`);
  // 누구 것인지 안 적힌 두 사람의 표에서 첫 사람의 번호가 비면 둘째 사람의 번호를 대신 쓰지 않는다
  assert.equal(v6read([['이름', '연락처', '주소', '연락처', '도로명주소'], [R.name, '', R.addr, S.phone, S.addr]]), '');
});

/* ---------- 일곱 번째 검증 (12-14) ---------- */
// 여섯 번째 검증 뒤의 칸 고르기를 다른 에이전트가 본 것. 받는 분 번호에 다른 사람(주문한 사람, 가게, 배달 기사)의 주소가
// 짝지어지지 않는지, 그리고 흔한 꾸밈이 붙은 받는 분 칸(연락처 ※필수, 휴대폰(-없이), 주문하신분)을 막지 않고 읽는지 본다.
// 기대: 받는 분 번호 아래에 받는 분 주소가 들어가거나(읽음) 아무것도 들어가지 않는다(읽지 않음). 다른 사람의 번호는 기억하지 않는다.
const V7R = { name: '김영희', phone: '010-0000-0201', addr: '서울시 가나구 다라로 12', detail: '301호' };
const V7S = { name: '박민수', phone: '010-0000-0306', addr: '부산시 마바구 사아로 7' };
const V7T = { name: '가나수산', phone: '070-0000-0001', addr: '대구시 가나구 마바로 3' };
const v7ok = (got, must) => (!must && got === '') || (got.startsWith('01000000201:') && got.includes(`/${V7R.addr}`) && !got.includes('01000000306') && !got.includes('07000000001'));

test('일곱 번째 검증 F1, F4: 꾸밈이 붙은 받는 분 전화 칸과 "주문하신분", "선물하시는분" 칸이 있는 표를 받는 분 번호로 읽는다', () => {
  const R = V7R, S = V7S;
  const tables = [
    [['주문번호', '연락처', '받는분', '연락처 ※필수', '주소'], ['1', S.phone, R.name, R.phone, R.addr]],
    [['주문하신분', '연락처', '받으실분', '연락처(-없이)', '주소'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['주문하신 분', '휴대폰', '받으실 분', '휴대폰(숫자만)', '주소'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['선물하시는 분', '연락처', '받으실 분', '연락처 (필수)', '주소'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['구매하신분', '연락처', '받는분', '휴대폰(-없이)', '배송지'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['주문하신분', '연락처', '받으실분', '주소'], [S.name, S.phone, R.name, R.addr]],
    [['타임스탬프', '주문하시는 분', '연락처', '받으시는 분', '연락처 (숫자만 입력해 주세요)', '주소 (동, 호수까지 정확하게)'], ['2026/12/01 10:00', S.name, S.phone, R.name, R.phone, R.addr]],
    [['보내시는 분', '연락처', '받으시는 분', '휴대폰 ※필수', '주소'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['입금자명', '연락처', '받는 분', '연락처 (숫자만)', '주소'], [S.name, S.phone, R.name, R.phone, R.addr]],
  ];
  // 받는 분 번호가 든 표는 읽어야 한다 (전에는 꾸밈 때문에 누구 것인지 모르는 칸으로 봐서 주문한 사람 번호를 골랐다)
  tables.forEach((rows) => { const got = v6read(rows); assert.ok(v7ok(got, rows[0].length > 4), `${rows[0].join(' | ')}: ${got}`); });
  // 받는 분 전화 칸이 없는 표('주문하신분 | 연락처 | 받으실분 | 주소')는 주문한 사람 번호에 받는 분 주소를 짝짓지 않는다
  assert.equal(v6read(tables[5]).includes('01000000306'), false);
});

test('일곱 번째 검증 F2, F3: 배달원, 배달 대행, 배송 담당, 기사, 추천인의 번호를 받는 분 번호로 쓰지 않는다', () => {
  const R = V7R, S = V7S, T = V7T;
  const tables = [
    [['받는분', '연락처', '주소', '배달원 연락처'], [R.name, R.phone, R.addr, T.phone]],
    [['이름', '연락처', '주소', '배달대행 연락처'], [R.name, R.phone, R.addr, T.phone]],
    [['받는분', '연락처', '배송지', '배달대행 연락처'], [R.name, R.phone, R.addr, T.phone]],
    [['이름', '연락처', '주소', '배송담당 연락처'], [R.name, R.phone, R.addr, T.phone]],
    [['Receiver', 'Phone', 'Address', 'Courier Phone'], [R.name, R.phone, R.addr, T.phone]],
    [['배달원 연락처', '고객명', '주소'], [T.phone, R.name, R.addr]],
    [['배송문의 연락처', '받는분', '연락처', '주소'], [T.phone, R.name, R.phone, R.addr]],
  ];
  tables.forEach((rows) => { const got = v6read(rows); assert.ok(v7ok(got, false), `${rows[0].join(' | ')}: ${got}`); });
  // 받는 분 전화 칸이 빈 줄에서, 옆의 담당자, 배송기사, 추천인 번호로 대신하지 않는다
  for (const [who, p] of [['담당자', T.phone], ['배송기사', T.phone], ['추천인', S.phone], ['배달원', T.phone]]) {
    const got = v6read([['받는분', '연락처', '주소', who, '연락처'], [R.name, '', R.addr, who === '추천인' ? S.name : T.name, p]]);
    assert.ok(!got.includes('07000000001') && !got.includes('01000000306'), `${who}: ${got}`);
  }
});

test('일곱 번째 검증 F5, F6: 제목이 빈 칸은 동, 호수 같은 상세주소만 붙이고, 숫자 하나면 읽지 않고, 가격이나 날짜나 메모는 그냥 넘긴다', () => {
  const R = V7R, S = V7S;
  const base = (v) => v6read([['이름', '연락처', '주소', '', '품목'], [R.name, R.phone, R.addr, v, '갈치']]);
  assert.equal(base('301호'), `01000000201:${R.name}/${R.addr} 301호`);
  assert.equal(base('2'), '', '숫자 하나는 상세주소인지 수량인지 모른다');
  for (const v of ['35000', '2026-12-01']) assert.equal(base(v), `01000000201:${R.name}/${R.addr}`, v);
  for (const v of [S.phone, '04524', '문 앞에 놔 주세요']) {
    assert.equal(v6read([['이름', '연락처', '주소', ''], [R.name, R.phone, R.addr, v]]), `01000000201:${R.name}/${R.addr}`, v);
  }
  // 위 제목 줄이 '주소'를 두 칸에 걸쳐 두고 아래 줄이 '지번'이면 붙이지 않는다 (도로명과 지번이 두 번 적힌다)
  const jibun = v6read([['이름', '연락처', '주소', '', '품목'], ['', '', '도로명', '지번', ''], [R.name, R.phone, R.addr, '가나동 12-3', '갈치']]);
  assert.ok(!jibun.includes('가나동 12-3'), jibun);
});

test('일곱 번째 검증 F8: 낱말이 더 붙은 상세주소 칸도 상세주소로 알아보고 이어 붙인다', () => {
  const R = V7R;
  for (const h of ['상세주소(동,호수)', '나머지 주소', '상세 주소 (선택)', 'Detail Address', 'Address Line2']) {
    assert.equal(v6read([['이름', '연락처', '주소', h], [R.name, R.phone, R.addr, R.detail]]), `01000000201:${R.name}/${R.addr} ${R.detail}`, h);
  }
});

/* ---------- 여덟 번째 검증 (12-14) ---------- */
// 일곱 번째 검증 뒤의 칸 고르기를 다른 에이전트가 본 것과, 일곱 번째 검증 반영분을 일부러 망가뜨려도 시험이 못 잡던 자리.
// 기대는 일곱 번째 검증과 같다: 받는 분 번호 아래에 받는 분 주소가 들어가거나(읽음) 아무것도 들어가지 않는다(읽지 않음).

test('여덟 번째 검증 가-1: 가게 쪽 곳(본점, 산지, 농장, 출발지)이나 모르는 말(사무실)이 붙은 주소 칸을 받는 분 주소로 고르지 않는다', () => {
  const R = V7R, T = V7T;
  for (const place of ['본점', '산지', '농장', '쇼핑몰', '보관', '수거', '출발지', '가맹점', '점포', '스토어', '마켓', '사무실', '회사']) {
    for (const order of [0, 1]) {
      const head = order ? ['이름', '연락처', '주소', `${place} 주소`] : ['이름', '연락처', `${place} 주소`, '주소'];
      const row = order ? [R.name, R.phone, R.addr, T.addr] : [R.name, R.phone, T.addr, R.addr];
      const got = v6read([head, row]);
      // 가게 쪽 칸이 앞에 있으면 그 오른쪽 칸도 가게 쪽일 수 있어 읽지 않아도 된다. 뒤에 있으면 읽어야 한다
      assert.ok(v7ok(got, order === 1) && !got.includes(T.addr), `${head.join(' | ')}: ${got}`);
    }
  }
  // 받는 분의 회사 주소는 받는 분의 칸이다
  assert.equal(v6read([['받는분', '연락처', '받는분 회사 주소'], [R.name, R.phone, R.addr]]), `01000000201:${R.name}/${R.addr}`);
  // '원산지', '택배'가 붙은 칸은 가게 쪽 곳으로 보지 않는다 (품목의 칸이거나 받는 분의 주소다)
  assert.equal(v6read([['이름', '원산지', '연락처', '주소'], [R.name, '국내산', R.phone, R.addr]]), `01000000201:${R.name}/${R.addr}`);
  assert.equal(v6read([['이름', '연락처', '택배 주소'], [R.name, R.phone, R.addr]]), `01000000201:${R.name}/${R.addr}`);
  // 받는 분이 적히지 않은 '배송 출발지 주소'는 가게 쪽이다
  assert.ok(!v6read([['이름', '연락처', '배송 출발지 주소', '주소'], [R.name, R.phone, T.addr, R.addr]]).includes(T.addr));
});

test('여덟 번째 검증 가-2, 가-5, 가-7: 꾸밈(*, 필수)이 붙은 받는 사람 칸, 영어 이름 칸, 본인 칸, 배달지 칸을 알아본다', () => {
  const R = V7R, S = V7S;
  const tables = [
    [['주문자', '연락처', '받는 사람*', '연락처*', '주소*'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['Orderer', 'Phone', 'Recipient', 'Phone', 'Address'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['Buyer', 'Phone', 'Receiver', 'Phone', 'Address'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['본인 이름', '본인 연락처', '받는 사람', '연락처', '주소'], [S.name, S.phone, R.name, R.phone, R.addr]],
    [['받는분*', '연락처*', '주소*'], [R.name, R.phone, R.addr]],
    [['수령인 (필수)', '연락처 (필수)', '주소 (필수)'], [R.name, R.phone, R.addr]],
    [['이름', '연락처', '배달지'], [R.name, R.phone, R.addr]],
    [['주문자', '연락처', '받는분', '배달 연락처', '배달 주소'], [S.name, S.phone, R.name, R.phone, R.addr]],
  ];
  tables.forEach((rows) => { const got = v6read(rows); assert.ok(v7ok(got, true), `${rows[0].join(' | ')}: ${got}`); });
  // '배달 연락처'는 받는 쪽 칸이다. 맨 '연락처'(주문한 사람일 수 있다)보다 먼저 고른다 (망가뜨리기에서 찾은 빈틈: 위 표들은 '배달'을 몰라도 맞게 읽혔다)
  assert.deepEqual(findBookColumns([['연락처', '배달 연락처', '배달지'], [S.phone, R.phone, R.addr]]), { head: 0, phone: 1, addr: 2, name: -1 });
});

test('여덟 번째 검증 가-8: 괄호 안이 조건을 적은 글이면 누구의 칸인지로 보지 않는다', () => {
  const R = V7R, S = V7S;
  // '연락처(받는 분과 다를 때)'는 받는 분의 칸이라는 뜻이 아니다. 받는 분 번호는 앞의 연락처다
  const got = v6read([['받는분', '연락처', '주소', '연락처(받는 분과 다를 때)'], [R.name, R.phone, R.addr, S.phone]]);
  assert.equal(got, `01000000201:${R.name}/${R.addr}`);
});

test('여덟 번째 검증 가-3, 가-4: 제목이 빈 칸은 흔한 상세주소 모양(101-1202, 건물 이름)을 붙이고, 동네 이름이나 품목은 붙이지 않는다', () => {
  const R = V7R;
  const one = (v) => v6read([['이름', '연락처', '주소', '', '품목'], [R.name, R.phone, R.addr, v, '갈치']]);
  for (const v of ['101-1202', '가나아파트 101-1202', '마바오피스텔 1203', '5F', '가나빌라', '101동1202호', 'B동 3층']) {
    assert.equal(one(v), `01000000201:${R.name}/${R.addr} ${v}`, v);
  }
  for (const v of ['부산시 마바동 77', '호박고구마 5kg', '문 앞에 놔 주세요']) assert.equal(one(v), `01000000201:${R.name}/${R.addr}`, v);
  // 동호수와 다른 것이 섞이면 이어 붙일지 몰라 읽지 않는다
  const mixed = v6read([['이름', '연락처', '주소', ''], [R.name, R.phone, R.addr, '301호'], [V7S.name, V7S.phone, V7S.addr, '선물용']]);
  assert.equal(mixed, '');
  // '-'는 빈 칸이다
  const dash = v6read([['이름', '연락처', '주소', ''], [R.name, R.phone, R.addr, '301호'], [V7S.name, V7S.phone, V7S.addr, '-']]);
  assert.equal(dash, `01000000201:${R.name}/${R.addr} 301호 01000000306:${V7S.name}/${V7S.addr}`);
  // 상세주소 칸의 '-', '없음'도 붙이지 않는다
  assert.equal(v6read([['이름', '연락처', '주소', '상세주소'], [R.name, R.phone, R.addr, '없음']]), `01000000201:${R.name}/${R.addr}`);
});

test('일곱 번째 검증 반영분을 일부러 망가뜨려도 못 잡던 자리 (12-14)', () => {
  const R = V7R, S = V7S, T = V7T;
  // 괄호 밖을 먼저 본다: 괄호 안에 '주문자'가 적혀 있어도 괄호 밖이 받는 분이면 받는 분의 칸이다
  assert.ok(v7ok(v6read([['주문자', '연락처', '받는분', '받는분 연락처(주문자와 다르면 적어 주세요)', '주소'], [S.name, S.phone, R.name, R.phone, R.addr]]), true));
  // 사람이 아닌 낱말('숫자')은 다른 사람의 칸으로 보지 않는다
  assert.equal(v6read([['이름', '휴대폰(숫자)', '주소'], [R.name, R.phone, R.addr]]), `01000000201:${R.name}/${R.addr}`);
  // '관리인', '작성자'처럼 사람을 뜻하는 끝 글자가 붙은 칸은 다른 사람의 칸이다
  for (const who of ['관리인', '작성자']) assert.ok(!v6read([[`${who} 연락처`, '이름', '주소'], [T.phone, R.name, R.addr]]).includes('07000000001'), who);
  // 같은 종류에 모르는 사람의 칸이 있으면 누구 것인지 안 적힌 칸을 받는 분 것으로 고르지 않는다
  assert.equal(v6read([['연락처', '회원 연락처', '주소'], [S.phone, T.phone, R.addr]]), '');
  // 칸의 종류가 아닌 제목에 가게 쪽 곳('본점')이 적혀 있으면 그 오른쪽 칸을 받는 분의 칸으로 짐작하지 않는다
  assert.ok(!v6read([['받는분', '주소', '본점', '연락처'], [R.name, R.addr, T.name, T.phone]]).includes('07000000001'));
});

test('일곱 번째 검증 반영분을 일부러 망가뜨려도 못 잡던 자리 둘째 (12-14)', () => {
  const R = V7R, S = V7S, T = V7T;
  // '수령하실 분'처럼 '~분'으로 적힌 칸은 이름 칸이다 (받는 분 이름을 기억한다)
  assert.equal(v6read([['수령하실 분', '연락처', '주소'], [R.name, R.phone, R.addr]]), `01000000201:${R.name}/${R.addr}`);
  // 칸의 종류가 아닌 제목에 사람('작성자')이 적혀 있으면 그 오른쪽 연락처를 받는 분 번호로 짐작하지 않는다
  assert.ok(!v6read([['받는분', '주소', '작성자', '연락처'], [R.name, R.addr, T.name, T.phone]]).includes('07000000001'));
  // 받는 분 전화 칸이 빈 줄에서, 사이에 모르는 제목('품목')이 낀 전화 칸으로 대신하지 않는다
  assert.ok(!v6read([['이름', '연락처', '주소', '품목', '휴대폰'], [R.name, '', R.addr, '갈치', S.phone]]).includes('01000000306'));
  // 도로명주소 칸이라도 다른 말('참고')이 붙어 있으면 맨 '주소' 칸보다 먼저 고르지 않는다
  assert.equal(v6read([['이름', '연락처', '주소', '참고 도로명주소'], [R.name, R.phone, R.addr, T.addr]]), `01000000201:${R.name}/${R.addr}`);
  // 상세주소를 정하지 못했는데 주소 가까이에 모르는 사람('관리인')의 상세주소가 있으면 읽지 않는다
  assert.equal(v6read([['이름', '연락처', '주소', '관리인 상세주소'], [R.name, R.phone, R.addr, R.detail]]), '');
  // 받는 분 전화 칸이 비었을 때, 누구 것인지 모르는 앞쪽 전화 칸('HP', 'Phone')을 같은 사람의 것으로 보고 대신 쓰지 않는다
  assert.ok(!v6read([['HP', 'Phone', '고객명', '배송주소'], ['', S.phone, R.name, R.addr]]).includes('01000000306'));
});

test('여덟 번째 검증 낮음: 첫 손님 줄의 "상세주소 없음"을 둘째 제목 줄로 보지 않고, 상세주소 칸의 전화번호를 주소에 붙이지 않는다', () => {
  const R = V7R, S = V7S;
  const got = v6read([['이름', '연락처', '주소', ''], [R.name, R.phone, R.addr, '상세주소 없음'], [S.name, S.phone, S.addr, '010-0000-0307']]);
  assert.ok(!got.includes('0307') && !got.includes('없음'), got);
  // 진짜 둘째 제목 줄('상세')은 그대로 알아본다
  assert.equal(v6read([['이름', '연락처', '주소', ''], ['', '', '', '상세'], [R.name, R.phone, R.addr, R.detail]]), `01000000201:${R.name}/${R.addr} ${R.detail}`);
  // 상세주소 칸에 다른 사람의 번호가 적혀 있어도 주소 꼬리에 붙이지 않는다
  assert.equal(v6read([['받는분', '연락처', '주소', '상세주소'], [R.name, R.phone, R.addr, '010-0000-0307']]), `01000000201:${R.name}/${R.addr}`);
  // 아래는 일부러 망가뜨려도 위 시험이 못 잡던 자리 (12-14)
  // 첫 손님 줄의 '상세주소 따로 연락'을 둘째 제목 줄('상세')로 보면, 다음 손님의 메모가 주소 꼬리에 붙는다
  const memo = v6read([['이름', '연락처', '주소', ''], [R.name, R.phone, R.addr, '상세주소 따로 연락'], [S.name, S.phone, S.addr, '경비실에 맡겨 주세요']]);
  assert.ok(!memo.includes('경비실') && !memo.includes('따로'), memo);
  // 제목이 있는 상세주소 칸의 '상세주소 없음'도 붙이지 않는다
  assert.equal(v6read([['받는분', '연락처', '주소', '상세주소'], [R.name, R.phone, R.addr, '상세주소 없음']]), `01000000201:${R.name}/${R.addr}`);
});

test('여덟 번째 검증 반영 뒤 망가뜨리기: 제목이 빈 칸에 동호수 말과 모르는 낱말이 섞이면(품목 크기) 상세주소로 붙이지 않는다', () => {
  const R = V7R;
  const one = (v) => v6read([['이름', '연락처', '주소', '', '품목'], [R.name, R.phone, R.addr, v, '갈치']]);
  for (const v of ['대봉 5호 선물', '갈치 3호 2마리', '301호 문 앞']) assert.equal(one(v), `01000000201:${R.name}/${R.addr}`, v);
});

test('여덟 번째 검증 반영 뒤 흔들기: 한 사람의 표에서 받는 분 번호가 빈 줄은 주소 칸 너머의 전화 칸을 대신 보지 않는다', () => {
  const R = V7R, S = V7S, T = V7T;
  // 주소 칸 오른쪽의 '휴대폰'은 가게나 주문한 사람의 번호일 수 있다
  for (const head of [['받는 사람 (실명)', '휴대전화', '주소지', '휴대폰'], ['Receiver', '연락처', '주소', '핸드폰']]) {
    const got = v6read([head, [R.name, R.phone, R.addr, S.phone], [R.name, '', R.addr, T.phone]]);
    assert.ok(!got.includes('01000000306') && !got.includes('07000000001'), `${head}: ${got}`);
    assert.ok(got.startsWith('01000000201:'), got);
  }
  // 이름 칸과 주소 칸 사이의 두 전화 칸은 그 사람의 것이다 (예전처럼 대신 본다)
  assert.equal(v6read([['이름', '전화', '휴대폰', '주소'], [R.name, '', '010-0000-0202', R.addr]]), `01000000202:${R.name}/${R.addr}`);
});

test('여덟 번째 검증 반영 뒤 망가뜨리기: 같은 종류의 칸이 여럿인데 모두 다른 말이 붙어 있으면 어느 것도 고르지 않는다', () => {
  const row = ['김영희', '010-0000-0201', '서울시 가나구 다라로 12', '부산시 마바구 사아로 7'];
  // 어느 쪽이 받는 곳인지 모른다 (예전 주소를 기억하면 틀린 곳으로 나간다). 읽지 못했다고 알리는 쪽이다
  assert.equal(findBookColumns([['받는분', '연락처', '이전 주소', '새 주소'], row]), null);
  assert.equal(findBookColumns([['이름', '연락처', '주소 가', '주소 나'], row]), null);
  assert.equal(findBookColumns([['받는분', '휴대폰 가', '휴대폰 나', '주소'], ['김영희', '010-0000-0201', '010-0000-0202', '서울시 가나구 다라로 12']]), null);
  // 다른 말이 붙지 않은 칸이 하나라도 있으면 그 칸을 고른다
  assert.deepEqual(findBookColumns([['받는분', '연락처', '주소', '이전 주소'], row]), { head: 0, phone: 1, addr: 2, name: 0 });
});

/* ---------- 아홉 번째 검증 (12-14) ---------- */

const V9D = { name: '최배달', phone: '010-0000-0409' };
const V9T = { name: '가나수산', phone: '070-0000-0001' };
// 받는 분 번호 아래에 받는 분 주소가 있거나(must면 꼭), 아무것도 기억하지 않았는지. 다른 사람 번호에 짝지어지면 실패다
const v9ok = (got, must) => (!must && got === '') || (got.startsWith('01000000201:') && got.includes(`/${V7R.addr}`) && !/01000000306|01000000409|07000000001/.test(got));

test('아홉 번째 검증 A1: 괄호 안이 라이더, 기사님, 대행인 "배달 연락처"를 받는 분 번호로 고르지 않는다', () => {
  const R = V7R, D = V9D;
  const tables = [
    [['받는분', '연락처', '주소', '배달 연락처(라이더)'], [R.name, R.phone, R.addr, D.phone]],
    [['받는 분', '주소', '연락처', '배달 전화(기사님)'], [R.name, R.addr, R.phone, D.phone]],
    [['수령인', '연락처', '주소', '배달 연락처(대행)'], [R.name, R.phone, R.addr, D.phone]],
  ];
  tables.forEach((rows) => { const got = v6read(rows); assert.ok(v9ok(got, true), `${rows[0].join(' | ')}: ${got}`); });
  // 괄호 안이 곳('회사')이면 받는 곳의 칸 그대로다
  assert.ok(v9ok(v6read([['이름', '연락처', '배송지(회사)'], [R.name, R.phone, R.addr]]), true));
  // 괄호 안이 누구인지 모르는 사람(지인, 대표자, 추천인)이어도 그 사람의 칸이다. 받는 곳의 말이 붙었다고 받는 분 번호로 고르지 않는다
  for (const w of ['지인', '대표자', '추천인']) {
    const rows = [['받는분', '연락처', '주소', `배달 연락처(${w})`], [R.name, R.phone, R.addr, D.phone]];
    const got = v6read(rows); assert.ok(v9ok(got, false), `${rows[0].join(' | ')}: ${got}`);
  }
});

test('아홉 번째 검증 A2: 받는 쪽 묶음("배달 정보") 안에 기사 칸이 있으면 그 묶음의 연락처를 받는 분 번호로 고르지 않는다', () => {
  const R = V7R, D = V9D, T = V9T;
  const tables = [
    [['주문 정보', '', '배달 정보', '', ''], ['가게', '가게 연락처', '기사명', '연락처', '주소'], [T.name, T.phone, D.name, D.phone, R.addr]],
    [['배달 정보', '', '', '가게 정보', ''], ['담당 기사', '연락처', '주소', '상호', '연락처'], [D.name, D.phone, R.addr, T.name, T.phone]],
  ];
  tables.forEach((rows) => { const got = v6read(rows); assert.ok(v9ok(got, false), `${rows[1].join(' | ')}: ${got}`); });
});

test('아홉 번째 검증 A3: 출고지, 반송지, 택배사, 주문한 사람 칸을 지나서까지 받는 쪽으로 짐작하지 않는다', () => {
  const R = V7R, S = V7S, T = V9T;
  const tables = [
    [['연락처', '받는 분*', '주소', '출고지', '연락처'], [R.phone, R.name, R.addr, T.name, T.phone]],
    [['Tel', '수취인 (실명)', '주소', '반송지', '연락처'], [R.phone, R.name, R.addr, T.name, T.phone]],
    [['휴대폰', '수령인(필수)', '배송지', '품목', '휴대폰'], [R.phone, R.name, R.addr, '갈치 2', S.phone]],
    [['Tel', 'Consignee', 'Address', 'Remark', 'Tel2'], [R.phone, R.name, R.addr, '문 앞', S.phone]],
    [['연락처', '받는분', '주소', '출고지', '연락처'], [R.phone, R.name, R.addr, T.name, T.phone]],
    [['연락처', '받는 사람', '주소', '주문한 사람', '연락처'], [R.phone, R.name, R.addr, S.name, S.phone]],
    [['받는분', '주소', '출고지', '연락처'], [R.name, R.addr, T.name, T.phone]],
    [['받는분', '받는분 주소', '반송지', '전화번호'], [R.name, R.addr, T.name, T.phone]],
    [['받는분', '주소', '주문한 사람', '연락처'], [R.name, R.addr, S.name, S.phone]],
    [['받는분', '주소', '입금한 사람', '연락처'], [R.name, R.addr, S.name, S.phone]],
    [['수령인', '배송지', '택배사', '연락처'], [R.name, R.addr, '대한통운', T.phone]],
    // 출고지 칸과 누구 것인지 모르는 전화 칸이 같이 이름 칸 앞에 있으면 어느 것인지 모른다 (흔들기에서 찾은 꼴)
    [['연락처2', '출고지', '주소지', '품목', '연락처2', '성명', '주소', '수량'], [T.phone, T.name, '대구시 가나구 마바로 3', '갈치 2', R.phone, R.name, R.addr, '2']],
    [['전화번호', '반송지', '도로명주소', '휴대폰', '성함', '주소', '배송메모'], [T.phone, T.name, '대구시 가나구 마바로 3', R.phone, R.name, R.addr, '문 앞']],
  ];
  tables.forEach((rows) => { const got = v6read(rows); assert.ok(v9ok(got, false), `${rows[0].join(' | ')}: ${got}`); });
  // 출고지에서 시작된 짐작은 새 사람의 이름 칸('성명')에서 끝난다. 그 뒤에 기사 칸 때문에 다시 보내는 쪽으로 짐작되어도
  // 출고지 때문에 끊긴 짐작으로 치지 않고, 성명의 칸을 받는 분 것으로 읽는다
  const D = V9D;
  const after = [['출고지', '성명', '연락처', '주소', '배송기사', '연락처'], [T.name, R.name, R.phone, R.addr, D.name, D.phone]];
  assert.ok(v9ok(v6read(after), true), v6read(after));
  // 받는 분 이름 바로 뒤의 칸은 그대로 받는 분의 것이다 (앞의 연락처는 주문한 사람의 것)
  assert.ok(v9ok(v6read([['주문번호', '연락처', '받는분', '연락처 ※필수', '주소'], ['1', S.phone, R.name, R.phone, R.addr]]), true));
  assert.ok(v9ok(v6read([['받는 사람', '연락처', '주소', '주문한 사람', '연락처'], [R.name, R.phone, R.addr, S.name, S.phone]]), true));
  // '주문번호', '주문상품' 칸에서는 끊지 않는다
  assert.ok(v9ok(v6read([['받는분', '주문상품', '연락처', '주소'], [R.name, '갈치 2', R.phone, R.addr]]), true));
});

test('아홉 번째 검증 A4, A5: "배달지 | 배달 주소"에서 주소 칸을 고르고, "냉동", "12-01"을 상세주소로 붙이지 않는다', () => {
  const R = V7R;
  assert.equal(v6read([['받는 분', '배달지', '배달 주소', '배달 연락처'], [R.name, '가나빌딩 경비실', R.addr, R.phone]]), `01000000201:${R.name}/${R.addr}`);
  assert.equal(v6read([['받는분', '연락처', '주소', ''], [R.name, R.phone, R.addr, '냉동']]), `01000000201:${R.name}/${R.addr}`);
  assert.equal(v6read([['받는분', '연락처', '주소', ''], [R.name, R.phone, R.addr, '12-01']]), `01000000201:${R.name}/${R.addr}`);
  assert.equal(v6read([['받는분', '연락처', '주소', ''], [R.name, R.phone, R.addr, '1201-01']]), `01000000201:${R.name}/${R.addr}`);
  // 진짜 동호수는 그대로 붙는다
  assert.equal(v6read([['받는분', '연락처', '주소', ''], [R.name, R.phone, R.addr, '101-1202']]), `01000000201:${R.name}/${R.addr} 101-1202`);
  assert.equal(v6read([['받는분', '연락처', '주소', ''], [R.name, R.phone, R.addr, '가동 3-2호']]), `01000000201:${R.name}/${R.addr} 가동 3-2호`);
});
