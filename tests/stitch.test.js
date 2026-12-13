// 조각 잇기 시험: 쪼개져 온 긴 문자는 잇고, 손님이 따로 보낸 문자는 붙이지 않는지 본다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { stitch, looksFull, smsBytes, seamKeys } from '../src/core/stitch.js';

// 시험용 문자 하나. sec는 기준 시각에서 몇 초 뒤인지.
const T0 = Date.parse('2026-12-14T10:00:00+09:00');
let seq = 0;
const sms = (id, sec, body, extra = {}) => ({ id, from: '01000000001', at: T0 + sec * 1000, seq: ++seq, type: 'sms', body, media: [], ...extra });

// 꽉 찬 조각(한글 45자 = 90바이트)과 짧은 조각
const FULL = '가'.repeat(45);
const FULL2 = '나'.repeat(45);
const SHORT = '다라마바사';
const bodies = (list) => list.map((m) => m.body);

test('길이 세기: 한글은 2, 영문과 숫자는 1', () => {
  assert.equal(smsBytes('가나다'), 6);
  assert.equal(smsBytes('abc 12'), 6);
  assert.equal(smsBytes('갈치 2박스'), 10);
});

test('꽉 찬 조각 판정의 경계', () => {
  assert.equal(looksFull('가'.repeat(35)), true, '한글 35자(70바이트)는 꽉 찬 조각');
  assert.equal(looksFull('가'.repeat(34)), false, '한글 34자(68바이트)는 아님');
  assert.equal(looksFull('a'.repeat(40)), true, '40글자는 꽉 찬 조각');
  assert.equal(looksFull('a'.repeat(39)), false, '39글자는 아님');
});

test('두 조각을 빈칸 없이 잇는다', () => {
  const out = stitch([sms('a', 0, FULL), sms('b', 1, SHORT)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].body, FULL + SHORT);
  assert.deepEqual(out[0].ids, ['a', 'b']);
  assert.equal(out[0].joined, true);
  assert.equal(out[0].unsure, false);
  // 원문 조각은 그대로 남는다 (화면에 원문을 보여 주려고)
  assert.deepEqual(out[0].parts.map((p) => p.body), [FULL, SHORT]);
});

test('세 조각을 잇는다', () => {
  const out = stitch([sms('a', 0, FULL), sms('b', 1, FULL2), sms('c', 2, SHORT)]);
  assert.deepEqual(bodies(out), [FULL + FULL2 + SHORT]);
});

test('도착한 순서가 뒤바뀌어도 적힌 시각대로 잇는다', () => {
  const tail = sms('b', 1, SHORT); // 뒷조각이 먼저 도착
  const head = sms('a', 0, FULL);
  const out = stitch([tail, head]);
  assert.deepEqual(bodies(out), [FULL + SHORT]);
  assert.equal(out[0].unsure, false);
});

test('시각 차이가 10초면 잇고 11초면 잇지 않는다', () => {
  assert.equal(stitch([sms('a', 0, FULL), sms('b', 10, SHORT)]).length, 1);
  assert.equal(stitch([sms('a', 0, FULL), sms('b', 11, SHORT)]).length, 2);
});

test('앞 문자가 짧으면 붙이지 않는다 (손님이 짧은 문자 두 통을 연달아 보낸 것)', () => {
  const out = stitch([sms('a', 0, '갈치 2박스 주문이요'), sms('b', 3, '전복도 1박스 추가요')]);
  assert.deepEqual(bodies(out), ['갈치 2박스 주문이요', '전복도 1박스 추가요']);
  assert.equal(out[0].joined, false);
});

test('긴 문자(lms)와 사진 문자(mms)는 잇지 않는다', () => {
  assert.equal(stitch([sms('a', 0, FULL, { type: 'lms' }), sms('b', 1, SHORT)]).length, 2);
  assert.equal(stitch([sms('a', 0, FULL), sms('b', 1, SHORT, { type: 'mms' })]).length, 2);
  assert.equal(stitch([sms('a', 0, FULL), sms('b', 1, SHORT, { media: [{ url: '' }] })]).length, 2);
});

test('번호가 다르면 잇지 않는다', () => {
  const out = stitch([sms('a', 0, FULL), sms('b', 1, SHORT, { from: '01000000002' })]);
  assert.equal(out.length, 2);
});

test('짧은 조각의 시각이 앞서 적혀 오면 순서를 바꿔 잇고 확인 표시를 남긴다', () => {
  const out = stitch([sms('b', 0, SHORT), sms('a', 1, FULL)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].body, FULL + SHORT);
  assert.equal(out[0].unsure, true);
});

test('쪼개진 문자 두 통이 연달아 와도 통마다 따로 잇는다', () => {
  const out = stitch([sms('a', 0, FULL), sms('b', 1, SHORT), sms('c', 4, FULL2), sms('d', 5, '끝')]);
  assert.deepEqual(bodies(out), [FULL + SHORT, FULL2 + '끝']);
});

test('본문의 빈칸과 줄바꿈은 손대지 않는다', () => {
  const head = `${'가'.repeat(40)} 다라로 12 `; // 끝에 빈칸
  const out = stitch([sms('a', 0, head), sms('b', 1, '301호\n입니다')]);
  assert.equal(out[0].body, `${head}301호\n입니다`);
});

test('이음 자리에 걸친 글자를 돌려준다 (주소에 걸렸는지 볼 때 쓴다)', () => {
  const [m] = stitch([sms('a', 0, `${'가'.repeat(40)} 다라로 12`), sms('b', 1, '301호 입니다')]);
  assert.deepEqual(seamKeys(m), ['123', '230']); // 빈칸을 뺀 끝 2글자 + 첫 1글자, 끝 1글자 + 첫 2글자
  assert.deepEqual(seamKeys(stitch([sms('z', 100, '혼자 온 문자')])[0]), []);
});

test('이음 자리가 주소의 맨 끝이나 맨 앞 가까이에 있어도 걸친 글자가 주소에 들어 있다', () => {
  const inAddr = (head, tail, addr) => seamKeys(stitch([sms('a', 0, head), sms('b', 1, tail)])[0]).some((k) => addr.replace(/\s/g, '').includes(k));
  const pad = '가'.repeat(40);
  // 주소가 이음 자리 바로 뒤에서 끝난다 ("…아파트 3" + "01호입니다")
  assert.equal(inAddr(`${pad} 무지개아파트 3`, '01호입니다', '무지개아파트 301호'), true);
  // 주소가 이음 자리 바로 앞에서 시작한다 ("…주소는 서" + "울시 …")
  assert.equal(inAddr(`${pad} 주소는 서`, '울시 가나구 다라로 12', '서울시 가나구 다라로 12'), true);
  // 주소가 이음 자리에서 한 글자 뒤에 끝난다 ("…다라로 1" + "2 갈치 2박스")
  assert.equal(inAddr(`${pad} 서울시 가나구 다라로 1`, '2 갈치 2박스', '서울시 가나구 다라로 12'), true);
  // 이음 자리가 주소 밖이면 걸리지 않는다
  assert.equal(inAddr(`${pad} 서울시 가나구 다라로 12 갈치 2박스 입금자는 한`, '미숙입니다', '서울시 가나구 다라로 12'), false);
});

test('알려진 약점: 40글자가 넘는 한 줄 문자 뒤 10초 안에 온 짧은 문자는 한 통으로 붙는다', () => {
  // 손님이 따로 보낸 두 통이지만, 앞 문자가 꽉 찬 길이라 쪼개진 문자와 가릴 수 없다.
  // 조각 원본을 보고 길이 기준을 맞출 때까지는 이렇게 둔다 (못 이어서 주소가 갈리는 쪽이 더 나쁘다).
  // 원문 조각은 그대로 남아 화면에서 볼 수 있고, 이음 자리가 주소에 걸리면 주소에 확인 표시가 붙는다.
  const first = '갈치 1박스 주문해요 받는분 은정순 010-0000-0001 주소 경주시 너더로 7길 15';
  const [m, ...rest] = stitch([sms('a', 0, first), sms('b', 4, '2층이에요')]);
  assert.equal(rest.length, 0);
  assert.equal(m.body, `${first}2층이에요`);
  assert.deepEqual(m.parts.map((p) => p.body), [first, '2층이에요']);
  assert.ok(seamKeys(m).some((k) => '경주시너더로7길152층'.includes(k)), '"152층"으로 읽히면 주소에 표시가 붙는다');
});

test('한 통뿐이면 그대로 돌려준다', () => {
  const out = stitch([sms('a', 0, '갈치 2박스')]);
  assert.equal(out.length, 1);
  assert.equal(out[0].joined, false);
  assert.deepEqual(out[0].ids, ['a']);
});
