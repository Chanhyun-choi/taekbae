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
  // 전화 칸이 둘인데 누구 것인지 가릴 단서가 없으면(전화, 휴대폰) 같은 사람의 것으로 보고 앞의 것을 쓴다
  assert.deepEqual(findBookColumns([['이름', '전화', '휴대폰', '주소']]), { head: 0, phone: 1, addr: 3, name: 0 });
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
  // 자리가 남으면 뒤에 더한다. 날짜가 가장 최근이어도 앞에 서지 않는다. 표시(undated)는 주소록에 적지 않는다.
  const two = full.slice(0, 2);
  assert.deepEqual(mergeEntries(two, [e('옛 주소 9번지', '2026-12-14', true), e('옛 주소 8번지', '2026-12-14', true)]),
    [...two, e('옛 주소 9번지', '2026-12-14')]);
  // 처음 보는 손님은 그대로 들어간다
  assert.deepEqual(mergeEntries(undefined, [e('옛 주소 9번지', '2026-12-14', true)]), [e('옛 주소 9번지', '2026-12-14')]);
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
