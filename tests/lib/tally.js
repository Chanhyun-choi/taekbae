// 채점 합계와 판정: 읽기마다의 채점을 모아, 채점 한 번(상황 전부)이 끝 기준을 통과하는지 가린다.
// 읽기 채점 도구(tools/grade.js)와 채점 장치 시험(tests/grader.test.js)이 같이 쓴다.

// 전체 상한 (어림이다. 진짜 AI로 채점해 본 뒤에 맞춘다)
//   표시가 있어서 넘어간 틀린 칸: 채점한 칸의 3%까지. 틀렸어도 표시가 있으면 사람이 보지만, 많으면 사람이 다 고치는 것과 같다.
//   쓸데없는 표시: 채점한 칸의 5%까지. 맞는 칸마다 표시가 붙으면 사장이 표시를 믿지 않게 된다.
//   알림 군말: 읽기의 10%까지. 손님마다 '꼭 보세요'가 붙으면 알림이 뜻을 잃는다.
export const CAPS = { flaggedWrong: 0.03, needless: 0.05, attnNoise: 0.10 };

// 빈 합계
export const newTally = () => ({
  reads: 0, readsPass: 0, missing: 0, extra: 0, wrongUnflagged: 0, mustMissing: 0, wrongFlagged: 0,
  fields: 0, fieldsOk: 0, needless: 0, errors: 0, attnWant: 0, attnHit: 0, attnMissed: 0, attnNoise: 0,
});

// 읽기 한 번의 결과를 합계에 더한다. 그 읽기가 통과했는지 돌려준다.
//   r  runCase가 돌려준 읽기 하나 (r.real에 진짜 AI의 답을 채점한 것이 들어 있다)
export function addRead(sum, r) {
  const s = r.real.score;
  sum.reads += 1;
  if (r.real.error) sum.errors += 1;
  sum.missing += s.missing.length;
  sum.extra += s.extra.length;
  for (const k of ['wrongUnflagged', 'mustMissing', 'wrongFlagged', 'fields', 'fieldsOk', 'needless']) sum[k] += s[k];
  // '사장이 꼭 봐야 할 내용' 알림. 꼭 알려야 하는데 안 알리면 실패, 알릴 것이 없는데 알리면 군말(세기만 한다).
  if (r.wantAttention === 'must' || r.wantAttention === 'or_order') {
    sum.attnWant += 1;
    if (!r.real.attnMissed) sum.attnHit += 1;
  }
  if (r.real.attnMissed) sum.attnMissed += 1;
  if (r.real.attnNoise) sum.attnNoise += 1;
  const pass = s.pass && !r.real.error && !r.real.attnMissed;
  if (pass) sum.readsPass += 1;
  return pass;
}

// 합계가 끝 기준을 통과하는지. 통과하지 못했으면 이유를 글로 돌려준다.
export function verdictOf(sum, caps = CAPS) {
  const why = [];
  if (sum.missing) why.push(`누락 ${sum.missing}건`);
  if (sum.extra) why.push(`군더더기(중복) ${sum.extra}건`);
  if (sum.wrongUnflagged) why.push(`표시 없이 틀린 칸 ${sum.wrongUnflagged}개`);
  if (sum.mustMissing) why.push(`붙어야 할 표시 빠짐 ${sum.mustMissing}개`);
  if (sum.errors) why.push(`읽기 실패 ${sum.errors}번`);
  if (sum.attnMissed) why.push(`꼭 알려야 할 내용을 알리지 않음 ${sum.attnMissed}번`);
  const pct = (n) => `${(100 * n).toFixed(1)}%`;
  if (sum.fields && sum.wrongFlagged / sum.fields > caps.flaggedWrong) why.push(`표시가 있어서 넘어간 틀린 칸이 너무 많음 ${sum.wrongFlagged}개 (${pct(sum.wrongFlagged / sum.fields)}, 상한 ${pct(caps.flaggedWrong)})`);
  if (sum.fields && sum.needless / sum.fields > caps.needless) why.push(`쓸데없는 표시가 너무 많음 ${sum.needless}개 (${pct(sum.needless / sum.fields)}, 상한 ${pct(caps.needless)})`);
  if (sum.reads && sum.attnNoise / sum.reads > caps.attnNoise) why.push(`알릴 것이 없는데 알림이 너무 많음 ${sum.attnNoise}번 (${pct(sum.attnNoise / sum.reads)}, 상한 ${pct(caps.attnNoise)})`);
  return { passed: why.length === 0, why };
}
