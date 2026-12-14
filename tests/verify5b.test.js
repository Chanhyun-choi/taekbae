// 다섯 번째 검증(12-14)의 주소록 칸 고르기와 합치기 지적을 규칙으로 본다. 검증한 에이전트가 짠 재현 시험을 옮긴 것이다.
// 받는 분 번호 아래에 다른 사람(가게, 주문한 사람)의 주소나 이름이 들어가거나,
// 다른 사람의 번호 아래에 받는 분의 주소가 들어가면 실패한다. 못 읽는 것(null)은 안전한 쪽이라 통과로 친다.
// 자료는 모두 지어낸 것이다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { findBookColumns, collectBook, trimBook, mergeEntries } from '../src/core/book.js';

const R = { name: '김영희', phone: '010-0000-0201', phone2: '010-0000-0202', addr: '서울시 가나구 다라로 12', detail: '301호' };
const S = { name: '박민수', phone: '010-0000-0306', phone2: '010-0000-0307', addr: '부산시 마바구 사아로 7', detail: '2층' };
const SHOP = { name: '가나수산', phone: '070-0000-0001', addr: '부산시 가나구 다라로 1' };
const FULL = `${R.addr} ${R.detail}`;
const digits = (p) => p.replace(/\D/g, '');

// 표를 읽어 번호별 [이름, 주소]. 못 읽었으면 null.
function readBook(rows) {
  const found = {};
  return collectBook(found, rows, '2026-12-01') ? Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.map((e) => [e.name, e.address])])) : null;
}
// 받는 분이 아닌 사람과 섞여 짝지어진 것이 없는지 (못 읽었으면 통과)
function noMix(rows, msg = '') {
  const got = readBook(rows);
  if (!got) return got;
  for (const [k, list] of Object.entries(got)) {
    for (const [name, address] of list) {
      const isR = k === digits(R.phone) || k === digits(R.phone2);
      if (isR) {
        assert.equal(address, FULL, `${msg} 받는 분 번호 아래에 다른 주소: ${address}`);
        if (name) assert.equal(name, R.name, `${msg} 받는 분 번호 아래에 다른 이름: ${name}`);
      } else {
        assert.ok(!address.includes(R.addr), `${msg} 받는 분이 아닌 번호(${k}) 아래에 받는 분의 주소: ${address} / ${name}`);
      }
    }
  }
  return got;
}

/* ---------- 1. 묶음 제목이 칸과 어긋난 표 (네 번째 검증의 반대쪽) ---------- */

test('묶음 제목이 왼쪽으로 한 칸 밀린 표: 받는 분 번호에 가게 주소를 짝짓지 않는다 (번호 칸이 맨 앞)', () => {
  // 손으로 칸을 합치다 '보내는분'을 A부터, '받는분'을 D부터 합친 표. D는 가게 주소 칸이다.
  noMix([['보내는분', '', '', '받는분', '', '', ''],
    ['번호', '이름', '연락처', '주소', '이름', '연락처', '주소'],
    ['1', SHOP.name, SHOP.phone, SHOP.addr, R.name, R.phone, FULL]]);
});

test('묶음 제목이 왼쪽으로 한 칸 밀린 표: 받는분 묶음이 보내는 분의 주소 칸에서 시작해도 받는 분 번호에 보내는 분 주소를 짝짓지 않는다', () => {
  noMix([['보내는분', '', '받는분', '', '', ''],
    ['이름', '연락처', '주소', '이름', '연락처', '주소'],
    [S.name, S.phone, S.addr, R.name, R.phone, FULL]]);
});

test('묶음 제목을 묶음 가운데 칸에 적은 표: 주문한 사람 번호에 받는 분 주소와 이름을 짝짓지 않는다', () => {
  // 이름 칸에 누구인지 적혀 있다(구매자이름, 받는이이름). 그래도 묶음 제목의 자리가 이름 칸 옆의 HP를 누구 것도 아닌 칸으로 만든다.
  noMix([['', '', '', '송화인', '', '', '', '받으실 분', ''],
    ['주문번호', '구매자이름', 'HP', '주소지', '상세주소', '받는이이름', '전화', '배송주소', '상세'],
    ['20261201-0001', S.name, S.phone, S.addr, S.detail, R.name, R.phone, R.addr, R.detail]]);
});

test('묶음 제목이 왼쪽으로 밀려 보내는 분의 상세주소 칸이 받는 분 묶음에 든 표: 받는 분 주소에 남의 호수를 붙이지 않는다', () => {
  noMix([['송화인', '', '', '받는 분', '', '', ''],
    ['의뢰인 명', 'HP', 'Address', '상세주소', '받는분이름', '주소지', '핸드폰'],
    [S.name, S.phone, S.addr, S.detail, R.name, R.addr, R.phone]]);
});

/* ---------- 2. 제목 줄 없는 표를 우리 양식으로 넘겨짚기 ---------- */

test('제목 줄 없는 주문서(주문일 | 주문자 | 주문자 연락처 | 배송지 주소 | 수령인 | 수령인 연락처)를 우리 양식으로 넘겨짚지 않는다', () => {
  // 셋째 칸이 전화번호이고 넷째 칸이 6글자 넘는다는 것만으로 우리 양식으로 본다. 주문한 사람 번호에 받는 분 주소가 들어간다.
  noMix([
    ['2026-12-01', S.name, S.phone, FULL, R.name, R.phone],
    ['2026-12-02', S.name, S.phone, FULL, R.name, R.phone],
  ]);
});

/* ---------- 3. 같은 사람의 다른 전화 칸 (이번에 더한 길) ---------- */

test('받는 분 전화 칸이 비었을 때 다른 사람의 번호(비상연락처)를 대신 보지 않는다', () => {
  // 받는분 | 연락처(빈칸) | 비상연락처(다른 사람) | 주소: 비상연락처 번호 아래에 받는 분의 주소와 이름이 들어간다.
  noMix([['받는분', '연락처', '비상연락처', '주소'], [R.name, '', S.phone, FULL]]);
});

/* ---------- 4. 주소가 빠지거나 다른 것이 주소로 들어감 ---------- */

test('아파트 동과 호수가 따로 적힌 표에서 동, 호수가 빠진 주소를 기억하지 않는다', () => {
  const got = readBook([['성명', '휴대폰번호', '주소', '동', '호수', '품목'], [R.name, R.phone, R.addr, '101동', R.detail, '갈치']]);
  if (got) assert.notEqual(got[digits(R.phone)][0][1], R.addr, '동과 호수가 빠진 주소가 들어감');
});

test("'배송지 수령인', '배송지 성명'처럼 배송지가 붙은 이름 칸을 주소로 보지 않는다", () => {
  for (const head of [['배송지 수령인', '배송지 연락처', '배송지 주소', '배송지 상세주소'], ['배송지 성명', '배송지 전화번호', '배송지주소', '배송지주소2']]) {
    const got = readBook([head, [R.name, R.phone, R.addr, R.detail]]);
    // 읽어야 하고(받는 분이라고 적힌 표다), 이름 칸은 이름으로 읽는다 (일부러 망가뜨려 봤을 때 '못 읽음'도 통과로 쳐서 못 잡았다)
    assert.ok(got, head.join('|'));
    assert.deepEqual(got[digits(R.phone)][0], [R.name, FULL], head.join('|'));
  }
});

test('묶음 제목이 왼쪽으로 밀려 보내는 분의 상세주소 칸이 이름 칸 없는 받는 분 묶음에 든 표: 받는 분 주소에 남의 호수를 붙이지 않는다', () => {
  const got = readBook([['보내는분', '', '', '받는분', '', ''],
    ['이름', '연락처', '주소', '상세주소', '연락처', '주소'],
    [S.name, S.phone, S.addr, S.detail, R.phone, R.addr]]);
  if (got && got[digits(R.phone)]) assert.equal(got[digits(R.phone)][0][1], R.addr, '받는 분 주소에 보내는 분의 상세주소가 붙었다');
});

test('상세주소가 주소 끝의 건물 번호와 같은 숫자면(다라로 101 + 101) 상세주소를 버리지 않는다', () => {
  const got = readBook([['수령인', '연락처', '주소', '상세주소'], [R.name, R.phone, '서울시 가나구 다라로 101', '101']]);
  assert.equal(got[digits(R.phone)][0][1], '서울시 가나구 다라로 101 101');
});

test("'배송사 연락처'(택배 회사 번호)를 받는 분 번호로 고르지 않는다", () => {
  const got = readBook([['받는분', '연락처', '주소', '배송사', '배송사 연락처', '송장번호'], [R.name, R.phone, FULL, '택배회사', '070-0000-0999', '1']]);
  if (got) assert.deepEqual(Object.keys(got), [digits(R.phone)]);
});

/* ---------- 5. 지나치게 막는 것 (안전한 쪽이지만 흔한 양식을 못 읽음) ---------- */

test('(지나치게 막음) 흔한 가게 표를 읽는다: 핸폰, 고객명 | 연락처 | 배송지, 고객명 | 고객 연락처 | 배송 주소', () => {
  const miss = [];
  for (const head of [['이름', '핸폰', '주소', '품목'], ['고객명', '연락처', '배송지', '품목'], ['고객명', '고객 연락처', '배송 주소', '품목']]) {
    const got = readBook([head, [R.name, R.phone, FULL, '갈치']]);
    if (!got) miss.push(head.join(' | '));
  }
  assert.deepEqual(miss, []);
});

/* ---------- 6. 지어낸 표 모양을 많이 만들어 넣기 ---------- */

let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const R_MARK = ['받는분', '받는 분', '받는사람', '수취인', '수령인', '수령자', '받으실분', '수하인', '수취자', '받을분', '수화인', '받는이'];
const S_MARK = ['보내는분', '보내는 분', '주문자', '구매자', '송하인', '발송인', '입금자', '보낸분', '보내시는분', '신청인', '주문인', '발신인', '보낸사람', '의뢰인'];
const SUF = { name: ['성명', '이름', '명', ''], phone: ['전화번호', '연락처', '휴대폰', '핸드폰', 'HP', 'H.P', 'TEL', '휴대전화', '전화', '연락처1'], addr: ['주소', '주소(전체)', '도로명주소', '배송주소'], detail: ['상세주소', '주소2', '나머지주소'] };
const PLAIN = { name: ['이름', '성명', '성함', 'Name'], phone: ['연락처', '전화번호', '휴대폰', '핸드폰', 'HP', '전화', 'Tel', '휴대전화'], addr: ['주소', '주소지', '도로명주소', 'Address'], detail: ['상세주소', '상세'] };
const OTHER = [['품목', '갈치 2'], ['수량', '2'], ['주문번호', '20261201-0001'], ['우편번호', '01234'], ['배송메모', '문 앞'], ['금액', '30000']];
function makeTable(groupModes) {
  const block = (who, fields, mark, all) => fields.map((f) => {
    const kind = f === 'phone2' ? 'phone' : f;
    let label = mark && (all || f === 'name') ? `${mark}${pick(SUF[kind])}` : pick(PLAIN[kind]);
    if (label === mark && kind !== 'name') label = `${mark}${SUF[kind][0]}`;
    return { label, value: who[f], who: who === R ? 'R' : 'S' };
  });
  const rf = pick([['name', 'phone', 'addr', 'detail'], ['name', 'phone', 'phone2', 'addr', 'detail'], ['name', 'addr', 'detail', 'phone']]);
  const sf = pick([['name', 'phone', 'addr'], ['name', 'phone'], ['name', 'phone', 'addr', 'detail']]);
  const rm = pick(['all', 'name', 'none']), sm = pick(['all', 'name', 'none']);
  const rb = block(R, rf, rm === 'none' ? '' : pick(R_MARK), rm === 'all');
  const sb = block(S, sf, sm === 'none' ? '' : pick(S_MARK), sm === 'all');
  const extra = () => (rnd() < 0.5 ? [] : [pick(OTHER)].map(([label, value]) => ({ label, value, who: '' })));
  const [a, b] = rnd() < 0.5 ? [rb, sb] : [sb, rb];
  const cols = [...extra(), ...a, ...extra(), ...b, ...extra()];
  const mode = pick(groupModes);
  const rows = [];
  if (rnd() < 0.3) rows.push(pick([['택배 발송 목록'], ['12/1 발송분', '총 3건']]));
  if (mode !== 'none') {
    const g = cols.map(() => '');
    for (const who of ['R', 'S']) {
      const idx = cols.map((c, i) => (c.who === who ? i : -1)).filter((i) => i >= 0);
      let at = mode === 'left' ? idx[0] - 1 : mode === 'right' ? idx[0] + 1 : mode === 'middle' ? idx[Math.floor(idx.length / 2)] : idx[0];
      at = Math.max(0, Math.min(cols.length - 1, at));
      g[at] = who === 'R' ? pick(['받는분', '받으실 분', '수령인', '배송지 정보']) : pick(['보내는분', '주문자 정보', '송화인', '구매자']);
    }
    rows.push(g);
  }
  rows.push(cols.map((c) => c.label), cols.map((c) => c.value));
  return rows;
}
function mixed(rows) {
  try { noMix(rows); return false; } catch (e) { return true; }
}

test('지어낸 표 3000개 (묶음 제목 없음이나 맞게 적힌 묶음 제목): 사람이 섞여 짝지어진 것이 없다', () => {
  seed = 777;
  let bad = 0, nulls = 0;
  const first = [];
  for (let n = 0; n < 3000; n++) {
    const rows = makeTable(['none', 'aligned']);
    if (!readBook(rows)) nulls += 1;
    if (mixed(rows)) { bad += 1; if (first.length < 2) first.push(rows.map((r) => r.join(' | ')).join('\n')); }
  }
  assert.equal(bad, 0, `섞인 표 ${bad}개 (못 읽은 표 ${nulls}개)\n${first.join('\n---\n')}`);
});

test('지어낸 표 3000개 (묶음 제목이 한 칸 밀렸거나 가운데에 적힘): 사람이 섞여 짝지어진 것이 없다', () => {
  seed = 888;
  let bad = 0, nulls = 0;
  const first = [];
  for (let n = 0; n < 3000; n++) {
    const rows = makeTable(['left', 'right', 'middle']);
    if (!readBook(rows)) nulls += 1;
    if (mixed(rows)) { bad += 1; if (first.length < 3) first.push(rows.map((r) => r.join(' | ')).join('\n')); }
  }
  assert.equal(bad, 0, `섞인 표 ${bad}개 (못 읽은 표 ${nulls}개)\n${first.join('\n---\n')}`);
});

/* ---------- 7. 합치기는 올리는 순서와 상관없다 (버틴 것) ---------- */

test('날짜 있는 파일을 어떤 순서와 묶음으로 올려도 같은 날짜들의 주소가 남는다 (같은 날짜끼리의 자리 다툼만 다르다)', () => {
  const HEAD = ['품목명', '받는분성명', '받는분전화번호', '받는분주소', '박스수량'];
  const DATES = ['2026-11-01', '2026-11-10', '2026-11-20', '2026-12-01', '2026-12-05'];
  const upload = (book, files) => {
    const found = {};
    for (const f of files) collectBook(found, [HEAD, ...f.lines], f.date || '2026-12-14', !f.date);
    trimBook(found);
    for (const k of Object.keys(found)) { const m = mergeEntries(book[k], found[k]); if (m) book[k] = m; }
  };
  const datesOf = (book) => JSON.stringify(Object.fromEntries(Object.keys(book).sort().map((k) => [k, book[k].filter((e) => !e.undated).map((e) => e.date).sort()])));
  seed = 4242;
  for (let t = 0; t < 500; t++) {
    const files = Array.from({ length: 2 + Math.floor(rnd() * 4) }, () => ({
      date: rnd() < 0.25 ? '' : pick(DATES),
      lines: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ['갈치', R.name, pick([R.phone, R.phone2]), `서울시 가나구 다라로 ${1 + Math.floor(rnd() * 6)}번지`, 1]),
    }));
    const ref = {};
    upload(ref, files);
    const order = [...files].sort(() => rnd() - 0.5);
    const book = {};
    for (let i = 0; i < order.length;) { const n = 1 + Math.floor(rnd() * 2); upload(book, order.slice(i, i + n)); i += n; }
    assert.equal(datesOf(book), datesOf(ref));
  }
});
