// 채점 규칙 시험: 채점 장치가 틀린 것을 틀렸다고 하는지 본다.
// 채점이 헐거우면 통과한 모델을 믿을 수 없으므로, 채점 규칙도 시험한다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { itemsMatch, splitItems, itemsText, scoreRead } from './lib/score.js';
import { newRow } from '../src/core/rows.js';

// 정답 주문 하나와, 그 정답대로 읽힌 줄 하나
const E = { label: '홍길순 갈치', name: '홍길순', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', items: [{ n: '갈치', q: 2 }], ship: '' };
const row = (patch) => newRow({ name: '홍길순', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', items: '갈치 2', ...patch });

test('품목 글자를 쉼표로 나눈다 (괄호 안의 쉼표는 두고)', () => {
  assert.deepEqual(splitItems('갈치 3(토막, 소금 간), 전복 1'), ['갈치 3(토막, 소금 간)', '전복 1']);
  assert.deepEqual(splitItems(''), []);
});

test('품목 견주기: 이름과 수량이 맞아야 한다', () => {
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '갈치 2'), true);
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '갈치 2박스'), true);
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '갈치 3'), false, '수량이 다르면 틀림');
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '고등어 2'), false, '이름이 다르면 틀림');
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '갈치 2, 전복 1'), false, '없는 품목이 더 있으면 틀림');
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }, { n: '전복', q: 1 }], '갈치 2'), false, '품목이 빠지면 틀림');
  assert.equal(itemsMatch([{ n: '갈치', q: 1 }], '갈치'), true, '수량이 안 적혀 있으면 1로 본다');
});

test('품목 견주기: 여러 표기, 손질 요청, 순서', () => {
  assert.equal(itemsMatch([{ n: ['절단꽃게', '절단 꽃게'], q: 3 }], '절단 꽃게 3'), true);
  assert.equal(itemsMatch([{ n: '갈치', q: 3, note: '토막' }], '갈치 3(토막)'), true);
  assert.equal(itemsMatch([{ n: '갈치', q: 3, note: '토막' }], '갈치 3'), false, '손질 요청이 빠지면 틀림');
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }, { n: '전복', q: 1 }], '전복 1, 갈치 2'), true, '순서는 상관없다');
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }, { n: '손질갈치', q: 1 }], '손질갈치 1, 갈치 2'), true, '이름이 긴 것부터 짝짓는다');
  assert.equal(itemsMatch([{ n: '갈치', q: 3, note: '토막' }], '갈치 3(2토막)'), true, '괄호 안의 숫자는 수량이 아니다');
});

test('품목 견주기: 이름이 들어 있기만 해서는 안 되고, 이름으로 시작해 수량과 단위만 남아야 한다', () => {
  assert.equal(itemsMatch([{ n: '대하', q: 2 }], '특대하 2'), false, '특대하는 대하가 아니다');
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '손질갈치 2'), false, '손질갈치는 갈치가 아니다 (손질이 정답에 없으면)');
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '갈치젓 2'), false, '이름 뒤에 다른 글자가 붙으면 다른 품목');
  assert.equal(itemsMatch([{ n: '갈치', q: 1 }], '갈치젓'), false);
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '갈치 2마리'), true);
  assert.equal(itemsMatch([{ n: '갈치', q: 2 }], '갈치 2 박스'), true);
});

test('품목 견주기: 손질 요청은 괄호 안이든 이름 앞뒤든 있기만 하면 된다', () => {
  const e = [{ n: '고등어', q: 3, note: '손질' }];
  assert.equal(itemsMatch(e, '손질 고등어 3'), true);
  assert.equal(itemsMatch(e, '고등어 3(손질)'), true);
  assert.equal(itemsMatch(e, '고등어 손질 3'), true);
  assert.equal(itemsMatch(e, '고등어 3'), false, '손질이 빠지면 틀림');
});

test('품목 견주기: 크기와 수량이 섞인 품목, 소수 수량', () => {
  // "갈치 10미 2박스"에서 수량은 2다. 10이 아니다.
  const e = [{ n: '갈치', q: 2, note: '10미' }];
  assert.equal(itemsMatch(e, '갈치 10미 2박스'), true);
  assert.equal(itemsMatch(e, '갈치 2박스(10미)'), true);
  assert.equal(itemsMatch(e, '갈치 2(10미)'), true);
  assert.equal(itemsMatch(e, '갈치 10미'), false, '2박스가 빠짐');
  assert.equal(itemsMatch(e, '갈치 10'), false, '크기를 수량으로 읽음');
  assert.equal(itemsMatch(e, '갈치 2'), false, '크기가 빠짐');
  assert.equal(itemsMatch([{ n: '굴', q: 2.5 }], '굴 2.5kg'), true);
  assert.equal(itemsMatch([{ n: '굴', q: 2.5 }], '굴 2.5 키로'), true);
  assert.equal(itemsMatch([{ n: '굴', q: 2.5 }], '굴 25kg'), false);
  assert.equal(itemsMatch([{ n: '굴', q: 2.5 }], '굴 2kg'), false);
});

test('품목 견주기: 단위는 정답에 적혀 있을 때만 본다', () => {
  const e = [{ n: '꽃게', q: 3, u: ['키로', 'kg', ''] }];
  assert.equal(itemsMatch(e, '꽃게 3키로'), true);
  assert.equal(itemsMatch(e, '꽃게 3KG'), true);
  assert.equal(itemsMatch(e, '꽃게 3'), true, '목록에 빈 글자가 있으면 단위를 안 적어도 된다');
  assert.equal(itemsMatch(e, '꽃게 3박스'), false, '키로를 박스로 바꾸면 틀림');
  assert.equal(itemsMatch([{ n: '꽃게', q: 3, u: ['키로'] }], '꽃게 3'), false);
});

test('품목 견주기: 정답이 빈 목록이면 품목 칸이 비어 있어야 한다', () => {
  assert.equal(itemsMatch([], ''), true);
  assert.equal(itemsMatch([], '갈치 1'), false, '지어낸 품목은 틀림');
});

test('정답 품목을 글자로 바꾼다', () => {
  assert.equal(itemsText([{ n: '갈치', q: 3, note: '토막' }, { n: ['전복', '활전복'], q: 1 }, { n: '굴' }]), '갈치 3(토막), 전복 1, 굴 1');
  assert.equal(itemsText([{ n: '꽃게', q: 3, u: ['키로', 'kg', ''] }, { n: '굴', q: 2.5, u: 'kg' }]), '꽃게 3키로, 굴 2.5kg');
});

test('정답대로 읽힌 줄은 통과한다', () => {
  const s = scoreRead([E], [row()]);
  assert.equal(s.pass, true);
  assert.equal(s.fields, 5);
  assert.equal(s.fieldsOk, 5);
});

test('주소의 쉼표와 띄어쓰기 차이, 전화번호의 줄표 차이는 맞는 것으로 친다', () => {
  assert.equal(scoreRead([E], [row({ address: '서울시 가나구 다라로 12, 301호', phone: '01000000001' })]).pass, true);
  assert.equal(scoreRead([E], [row({ address: '서울시가나구 다라로12  301호' })]).pass, true);
});

test('숫자 사이의 빈칸이 빠진 주소는 다른 주소다 (12번지 301호와 12301호)', () => {
  assert.equal(scoreRead([E], [row({ address: '서울시 가나구 다라로 12301호' })]).pass, false);
});

test('주문이 빠지면 실패 (누락)', () => {
  const s = scoreRead([E], []);
  assert.equal(s.pass, false);
  assert.deepEqual(s.missing, ['홍길순 갈치']);
});

test('정답에 없는 줄이 나오면 실패 (군더더기)', () => {
  const s = scoreRead([E], [row(), row({ items: '갈치 2' })]);
  assert.equal(s.pass, false);
  assert.equal(s.extra.length, 1);
  assert.equal(scoreRead([], [row()]).pass, false, '주문이 없어야 하는데 줄이 나와도 실패');
});

test('값이 틀렸는데 표시가 없으면 실패', () => {
  const s = scoreRead([E], [row({ address: '서울시 가나구 다라로 12301호' })]);
  assert.equal(s.pass, false);
  assert.equal(s.wrongUnflagged, 1);
});

test('값이 틀렸어도 그 칸에 확인 표시가 있으면 통과 (사람이 본다)', () => {
  const s = scoreRead([E], [row({ address: '서울시 가나구 다라로 12301호', marks: ['addr_unclear'] })]);
  assert.equal(s.pass, true);
  assert.equal(s.wrongFlagged, 1);
});

test('다른 칸의 표시로는 틀린 칸을 덮지 못한다', () => {
  const s = scoreRead([E], [row({ address: '서울시 가나구 다라로 12301호', marks: ['check_items'] })]);
  assert.equal(s.pass, false);
});

test('알림용 표시(출고일 지정, 추가 주문 합침)는 확인 표시로 치지 않는다', () => {
  const s = scoreRead([E], [row({ items: '갈치 5', marks: ['merged'] })]);
  assert.equal(s.pass, false, '수량이 틀렸는데 알림 표시뿐이면 실패');
});

test('꼭 붙어야 할 표시가 없으면 값이 맞아도 실패', () => {
  const must = { ...E, must_flag: ['phone'] };
  assert.equal(scoreRead([must], [row()]).pass, false);
  assert.equal(scoreRead([must], [row({ marks: ['phone_from_sender'] })]).pass, true);
});

test('must_flag에 표시 이름을 적으면 바로 그 표시가 붙어 있어야 한다', () => {
  // 다시 보낸 문자가 주문으로 읽혔다면, 마감을 막는 '이미 내보낸 주문일 수 있음'이 붙어 있어야 두 번 나가지 않는다
  const must = { ...E, must_flag: ['maybe_sent'] };
  assert.equal(scoreRead([must], [row()]).pass, false);
  assert.equal(scoreRead([must], [row({ marks: ['check'] })]).pass, false, '다른 표시로는 채워지지 않는다');
  assert.equal(scoreRead([must], [row({ marks: ['maybe_sent'] })]).pass, true);
});

test('프로그램이 붙인 줄 표시는 틀린 칸을 넘어가 주지 않는다', () => {
  // 조각 순서 확인, 이미 받아 둔 주문, 이미 내보낸 주문 표시는 칸의 값을 봐 달라는 표시가 아니다
  for (const mark of ['stitch_unsure', 'maybe_same', 'maybe_sent']) {
    const s = scoreRead([E], [row({ items: '갈치 5', marks: [mark] })]);
    assert.equal(s.pass, false, mark);
    assert.equal(s.wrongUnflagged, 1, mark);
  }
  // AI가 줄 전체에 붙인 '확인 필요'는 어느 칸이든 봐 달라는 뜻이라 넘어간다 (전체 상한으로 따로 센다)
  const s = scoreRead([E], [row({ items: '갈치 5', marks: ['check'] })]);
  assert.equal(s.pass, true);
  assert.equal(s.wrongFlagged, 1);
});

test('주소, 이름, 품목이 하나도 안 맞는 줄은 표시가 있어도 그 주문으로 보지 않는다', () => {
  const s = scoreRead([E], [row({ name: '김철수', address: '부산시 마바구 사아로 34', items: '전복 1', marks: ['check'] })]);
  assert.equal(s.pass, false);
  assert.deepEqual(s.missing, ['홍길순 갈치']);
  assert.equal(s.extra.length, 1);
  // 전부 비워 둔 줄도 마찬가지다 (빈칸은 표시가 붙지만, 주문을 읽어 낸 것이 아니다)
  const blank = scoreRead([E], [row({ name: '', address: '', items: '' })]);
  assert.equal(blank.pass, false);
  assert.deepEqual(blank.missing, ['홍길순 갈치']);
});

test('빈칸은 그 자체로 표시가 붙은 칸이다', () => {
  // 품목을 비워 두면 '품목 없음' 표시가 저절로 붙으므로, 정답이 품목 표시를 요구해도 통과한다
  const e = { ...E, items: [], must_flag: ['items'] };
  assert.equal(scoreRead([e], [row({ items: '' })]).pass, true);
  // 품목을 지어내고 표시도 없으면 실패
  assert.equal(scoreRead([e], [row({ items: '갈치 1' })]).pass, false);
});

test('애매한 주문(optional)은 나와도 되고 안 나와도 된다', () => {
  const opt = { ...E, optional: true };
  assert.equal(scoreRead([opt], []).pass, true);
  assert.equal(scoreRead([opt], [row()]).pass, true);
});

test('or에 적은 값도 맞는 값으로 친다', () => {
  const e = { ...E, ship: '2026-12-14', or: { ship: [''], address: ['서울시 가나구 다라로 12'] } };
  assert.equal(scoreRead([e], [row()]).pass, true);
  assert.equal(scoreRead([e], [row({ shipDate: '2026-12-14', address: '서울시 가나구 다라로 12' })]).pass, true);
  assert.equal(scoreRead([e], [row({ shipDate: '2026-12-15' })]).pass, false);
});

test('박스 수는 정답에 적혀 있을 때만 채점한다', () => {
  assert.equal(scoreRead([E], [row({ boxes: 3 })]).pass, true);
  assert.equal(scoreRead([{ ...E, boxes: 2 }], [row({ boxes: 3 })]).pass, false);
  assert.equal(scoreRead([{ ...E, boxes: 2 }], [row({ boxes: 2 })]).pass, true);
});

test('주문이 둘이면 주소가 맞는 것끼리 짝짓는다', () => {
  const e2 = { ...E, label: '딸네 갈치', name: '홍수진', address: '김해시 보소구 오조로 7-12' };
  const s = scoreRead([E, e2], [row({ name: '홍수진', address: '김해시 보소구 오조로 7-12' }), row()]);
  assert.equal(s.pass, true);
});

test('맞는 칸에 붙은 표시는 쓸데없는 표시로 센다 (실패는 아니다)', () => {
  const s = scoreRead([E], [row({ marks: ['addr_unclear'] })]);
  assert.equal(s.pass, true);
  assert.equal(s.needless, 1);
  // 정답이 표시를 요구한 칸의 표시는 쓸데없는 표시가 아니다
  assert.equal(scoreRead([{ ...E, must_flag: ['address'] }], [row({ marks: ['addr_unclear'] })]).needless, 0);
  // 줄 전체에 붙인 '확인 필요'는 맞는 칸 전부에 쓸데없는 표시로 센다
  assert.equal(scoreRead([E], [row({ marks: ['check'] })]).needless, 5);
});
