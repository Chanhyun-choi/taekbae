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
