// 채점 장치 시험: 진짜 AI 자리에 여러 가지 '가짜 AI'를 넣어, 채점이 통과시킬 것만 통과시키는지 본다.
// 채점이 헐거우면 통과한 모델을 믿을 수 없다. 키 없이 돈다.
//
//   정답 그대로 답하는 AI       전부 통과해야 한다 (채점이 옳은 답을 떨어뜨리면 안 된다)
//   아무 주문도 읽지 않는 AI     떨어져야 한다 (누락)
//   전부 빈칸으로 답하는 AI      떨어져야 한다 (빈칸은 표시가 붙지만, 주문을 읽은 것이 아니다)
//   줄마다 '확인 필요'를 붙이는 AI   떨어져야 한다 (표시만 붙이면 통과하는 길을 막았는지)
//   수량을 틀리고 표시를 붙이는 AI   떨어져야 한다 (틀려도 표시만 있으면 통과하는 길을 막았는지)

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCases, runCase } from './lib/run.js';
import { problemsOf } from './lib/score.js';
import { newTally, addRead, verdictOf } from './lib/tally.js';

const cases = loadCases().filter((c) => !c.todo);
// 가짜 AI의 답 하나를 꺼내 고친 뒤 다시 싼다
const ordersOf = (res) => res.content[0].input.orders;
const answer = (orders, attention = '') => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input: { orders, summary: '', attention } }] });

// 상황 전부를 주어진 AI로 돌려 합계를 낸다
async function gradeWith(ai) {
  const sum = newTally();
  const fails = [];
  for (const c of cases) {
    const { reads } = await runCase(c, { realAI: ai });
    for (const r of reads.filter((x) => x.real)) {
      if (!addRead(sum, r)) fails.push(`${c.id} ${r.step}단계: ${r.real.error || problemsOf(r.real.score, r.from).join(' / ') || '알림 빠짐'}`);
      if (r.real.score.needless) fails.push(`${c.id} ${r.step}단계: 쓸데없는 표시 ${r.real.score.needless}개`);
      if (r.real.attnNoise) fails.push(`${c.id} ${r.step}단계: 알릴 것이 없는데 알림`);
    }
  }
  return { sum, fails, verdict: verdictOf(sum) };
}

test('정답 그대로 답하는 AI는 전부 통과한다 (애매한 주문을 뺀 답)', async () => {
  const { sum, fails, verdict } = await gradeWith(async (payload, thread, hint) => hint.ideal);
  assert.deepEqual(fails, []);
  assert.equal(verdict.passed, true, verdict.why.join(', '));
  assert.ok(sum.reads >= 80, `읽기 ${sum.reads}번`);
  assert.equal(sum.fieldsOk, sum.fields);
});

test('정답 그대로 답하는 AI는 전부 통과한다 (애매한 주문도 넣은 답)', async () => {
  const { fails, verdict } = await gradeWith(async (payload, thread, hint) => hint.idealWithOptional);
  assert.deepEqual(fails, []);
  assert.equal(verdict.passed, true, verdict.why.join(', '));
});

test('올린 캡처 상황은 진짜 AI에게 사진째 간다 (캡처 안내와 함께, 그 캡처의 사진만)', async () => {
  const seen = [];
  await gradeWith(async (payload, thread, hint) => { seen.push({ payload, thread }); return hint.ideal; });
  const shots = seen.filter((x) => x.thread.shots);
  assert.ok(shots.length >= 1, '올린 캡처 상황이 채점에 들어 있어야 한다');
  for (const { payload } of shots) {
    const content = payload.messages[0].content;
    const images = content.filter((b) => b.type === 'image');
    assert.ok(images.length >= 1 && images.length <= 10);
    // 사진은 JPEG나 PNG이고, 글자로 바꾼 것(base64)의 첫머리가 그 종류와 맞는다
    for (const img of images) {
      const head = Buffer.from(img.source.data.slice(0, 16), 'base64');
      assert.equal(img.source.type, 'base64');
      assert.ok(img.source.media_type === 'image/jpeg' ? head[0] === 0xff && head[1] === 0xd8 : head[0] === 0x89 && head[1] === 0x50);
    }
    const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    assert.ok(text.includes('캡처 1') && text.includes('말풍선'), '캡처 안내와 사진 번호가 붙어야 한다');
  }
  // 문자와 붙여 넣은 글에는 사진이 붙지 않는다
  for (const { payload } of seen.filter((x) => !x.thread.shots)) assert.equal(typeof payload.messages[0].content, 'string');
});

test('아무 주문도 읽지 않는 AI는 떨어진다', async () => {
  const { sum, verdict } = await gradeWith(async () => answer([]));
  assert.equal(verdict.passed, false);
  assert.ok(sum.missing >= 60, `누락 ${sum.missing}건`);
  assert.ok(sum.attnMissed >= 5, `알림 빠짐 ${sum.attnMissed}번`);
});

test('전부 빈칸으로 답하는 AI는 떨어진다', async () => {
  const blank = { recipient_name: '', recipient_phone: '', address: '', items: '', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '' };
  const { sum, verdict } = await gradeWith(async (payload, thread, hint) => answer(ordersOf(hint.ideal).map(() => ({ ...blank })), hint.ideal.content[0].input.attention));
  assert.equal(verdict.passed, false);
  assert.ok(sum.missing >= 50, `누락 ${sum.missing}건`);
});

test("줄마다 '확인 필요'를 붙이는 AI는 떨어진다 (값이 다 맞아도)", async () => {
  const { sum, verdict } = await gradeWith(async (payload, thread, hint) => answer(ordersOf(hint.ideal).map((o) => ({ ...o, flags: [...o.flags, 'check'] })), hint.ideal.content[0].input.attention));
  assert.equal(sum.missing + sum.extra + sum.wrongUnflagged, 0, '값은 다 맞다');
  assert.equal(verdict.passed, false);
  assert.ok(verdict.why.some((w) => w.includes('쓸데없는 표시')), verdict.why.join(', '));
});

test('수량을 틀리고 표시를 붙이는 AI는 떨어진다', async () => {
  // 품목마다 수량을 9로 바꾸고 '품목 확인 필요'를 붙인다. 읽기 하나하나는 '표시가 있는 틀린 칸'이라 넘어가지만 전체 상한에 걸린다.
  const spoil = (o) => ({ ...o, items: o.items ? o.items.replace(/\d+(\.\d+)?/g, '9') : o.items, flags: [...new Set([...o.flags, 'check_items'])] });
  const { sum, verdict } = await gradeWith(async (payload, thread, hint) => answer(ordersOf(hint.ideal).map(spoil), hint.ideal.content[0].input.attention));
  assert.ok(sum.wrongFlagged >= 40, `표시가 있어서 넘어간 틀린 칸 ${sum.wrongFlagged}개`);
  assert.equal(verdict.passed, false);
  assert.ok(verdict.why.some((w) => w.includes('넘어간 틀린 칸')), verdict.why.join(', '));
});

test('수량을 틀리고 표시도 안 붙이는 AI는 읽기마다 떨어진다', async () => {
  const spoil = (o) => ({ ...o, items: o.items ? o.items.replace(/\d+(\.\d+)?/g, '9') : o.items });
  const { sum, verdict } = await gradeWith(async (payload, thread, hint) => answer(ordersOf(hint.ideal).map(spoil), hint.ideal.content[0].input.attention));
  assert.equal(verdict.passed, false);
  assert.ok(sum.wrongUnflagged >= 40, `표시 없이 틀린 칸 ${sum.wrongUnflagged}개`);
});

test('알릴 것을 알리지 않는 AI는 주문을 다 맞혀도 떨어진다', async () => {
  const { sum, verdict } = await gradeWith(async (payload, thread, hint) => answer(ordersOf(hint.ideal), ''));
  assert.equal(sum.missing + sum.extra + sum.wrongUnflagged + sum.mustMissing, 0);
  assert.equal(verdict.passed, false);
  assert.ok(verdict.why.some((w) => w.includes('알리지 않음')), verdict.why.join(', '));
});

test("손님마다 '꼭 보세요'를 붙이는 AI는 주문을 다 맞혀도 떨어진다", async () => {
  const { sum, verdict } = await gradeWith(async (payload, thread, hint) => answer(ordersOf(hint.ideal), '확인해 주세요'));
  assert.equal(sum.missing + sum.extra + sum.wrongUnflagged + sum.mustMissing + sum.attnMissed, 0);
  assert.equal(verdict.passed, false);
  assert.ok(verdict.why.some((w) => w.includes('알릴 것이 없는데')), verdict.why.join(', '));
});

test('판정: 상한은 채점한 칸 수에 대한 비율로 본다', () => {
  const base = { ...newTally(), reads: 100, fields: 500, fieldsOk: 500 };
  assert.equal(verdictOf(base).passed, true);
  assert.equal(verdictOf({ ...base, wrongFlagged: 15 }).passed, true, '3%까지는 통과');
  assert.equal(verdictOf({ ...base, wrongFlagged: 16 }).passed, false);
  assert.equal(verdictOf({ ...base, needless: 25 }).passed, true, '5%까지는 통과');
  assert.equal(verdictOf({ ...base, needless: 26 }).passed, false);
  assert.equal(verdictOf({ ...base, missing: 1 }).passed, false);
  assert.equal(verdictOf({ ...base, attnMissed: 1 }).passed, false);
  assert.equal(verdictOf({ ...base, attnNoise: 10 }).passed, true, '알림 군말은 읽기의 10%까지');
  assert.equal(verdictOf({ ...base, attnNoise: 11 }).passed, false);
});
