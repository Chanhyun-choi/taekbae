// 읽기 채점: 시험 문자 묶음을 진짜 AI에게 읽혀, 끝 기준을 통과하는지 잰다.
// 읽는 모델을 고를 때 쓴다 (하이쿠가 통과하면 하이쿠, 아니면 소넷).
//
// 쓰는 법
//   npm run grade                                   하이쿠로 전부 세 번
//   npm run grade -- --model claude-sonnet-5-5      모델을 바꿔서
//   npm run grade -- --model claude-haiku-5-5,claude-sonnet-5-5   두 모델을 나란히
//   npm run grade -- --only 09,13 --runs 1          상황 09와 13만 한 번씩
//   npm run grade -- --effort low                   생각 깊이를 바꿔서 (low, medium, high)
//
// 끝 기준은 세 번을 돌려 세 번 다 통과하는 것이다. AI의 답은 돌릴 때마다 조금씩 달라서, 한 번 통과로는 믿을 수 없다.
// 통과 조건과 전체 상한(표시 남발, 알림 남발)은 tests/lib/tally.js에 있다.
//
// 키: 환경 값 ANTHROPIC_API_KEY에서만 읽는다. 저장소나 명령줄에 적지 않는다.
// Claude Code 클라우드 세션에서는 키를 환경의 비밀 값으로 넣어 두면 네트워크가 요청에 붙여 준다.
// 그때는 NODE_USE_ENV_PROXY=1 npm run grade 로 돌린다 (Node가 세션의 프록시를 타게 하는 값이다).
//
// 채점 방식: 흐름은 정답으로 이어 가고(가짜 AI), 읽을 때마다 같은 문자를 진짜 AI에게도 읽혀 그 답만 채점한다.
// 앞에서 틀린 것이 뒤의 채점을 흐리지 않게 하려는 것이다. 돈이 든다(한 번에 읽기 91번쯤, 기본은 세 번).

import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, runCase } from '../tests/lib/run.js';
import { problemsOf } from '../tests/lib/score.js';
import { newTally, addRead, verdictOf } from '../tests/lib/tally.js';
import { makeClaude, costOf, PRICES } from '../src/ai/claude.js';
import { formatPhone } from '../src/core/util.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------- 명령줄 읽기 ---------- */

const args = { model: 'claude-haiku-5-5', effort: 'medium', only: '', runs: '3', jobs: '4', krw: '1450' };
for (let i = 2; i < process.argv.length; i++) {
  const m = process.argv[i].match(/^--(\w+)(?:=(.*))?$/);
  if (!m || !(m[1] in args)) { console.error(`모르는 옵션: ${process.argv[i]}`); process.exit(2); }
  args[m[1]] = m[2] != null ? m[2] : process.argv[++i];
}
const models = args.model.split(',').map((s) => s.trim()).filter(Boolean);
const runs = Math.max(1, parseInt(args.runs, 10) || 1);
const jobs = Math.max(1, parseInt(args.jobs, 10) || 1);
const krw = Number(args.krw) || 1450; // 달러를 원으로 바꾸는 어림 환율
const only = args.only.split(',').map((s) => s.trim()).filter(Boolean);

// 채점할 상황들 (자리만 잡아 둔 것은 뺀다)
const cases = loadCases().filter((c) => !c.todo && (!only.length || only.some((p) => c.id.startsWith(p))));
if (!cases.length) { console.error('채점할 상황이 없다'); process.exit(2); }

// 키가 환경 값에 없으면 자리만 채우는 값을 보낸다. 클라우드 세션에서는 네트워크가 진짜 키로 바꿔 넣고, 아니면 401로 거절된다.
const apiKey = process.env.ANTHROPIC_API_KEY || 'filled-in-by-the-network';
if (!process.env.ANTHROPIC_API_KEY) console.log('환경 값 ANTHROPIC_API_KEY가 없다. 네트워크가 키를 붙여 주는 환경이 아니면 바로 거절된다.\n');

/* ---------- 돌리기 ---------- */

// 한 번에 몇 개씩만 돌린다 (너무 몰아 보내면 요청이 밀린다)
async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// 모델 하나로 상황 전부를 한 번 돌리고 채점을 모은다
async function gradeOnce(model, runNo) {
  const realAI = makeClaude({ model, effort: args.effort, apiKey });
  const sum = {
    model, effort: args.effort, run: runNo, cases: 0, casesPass: 0, ...newTally(),
    usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, usd: 0,
    fails: [], details: [],
  };
  let authFail = '';

  const results = await pool(cases, jobs, async (c) => {
    if (authFail) return null;
    const { reads } = await runCase(c, { realAI });
    return { c, reads: reads.filter((r) => r.real) };
  });

  for (const res of results) {
    if (!res) continue;
    const { c, reads } = res;
    let casePass = true;
    for (const r of reads) {
      const s = r.real.score;
      if (r.real.error && (['auth', 'network'].includes(r.real.code) || /authentication|api[_ ]?key/i.test(r.real.error))) authFail = r.real.error;
      // 합계에 더한다. 읽기가 통과했는지도 여기서 가린다 (누락, 군더더기, 표시 없이 틀린 칸, 빠진 표시, 꼭 알려야 할 알림).
      const pass = addRead(sum, r);
      if (!pass) casePass = false;
      const u = r.real.usage;
      if (u) { for (const k of Object.keys(sum.usage)) sum.usage[k] += u[k] || 0; sum.usd += costOf(model, u); }
      const who = `${c.id} ${r.step}단계 ${r.who || formatPhone(r.from)}`;
      const problems = r.real.error ? [`${who}: 읽기 실패 (${r.real.error})`] : problemsOf(s, who);
      if (r.real.attnMissed) problems.push(`${who}: 사장이 꼭 봐야 할 내용을 알리지 않음`);
      const detail = { case: c.id, step: r.step, from: r.who || formatPhone(r.from), pass, problems, attention: { want: r.wantAttention, got: !!r.real.attention }, answer: r.real.answer || null, usage: u || null };
      sum.details.push(detail);
      if (!pass) sum.fails.push(detail);
    }
    sum.cases += 1;
    if (casePass) sum.casesPass += 1;
  }
  sum.authFail = authFail;
  // 끝 기준: 누락 0, 군더더기(중복) 0, 표시 없이 틀린 칸 0, 붙어야 할 표시 빠짐 0, 읽기 실패 0, 알림 빠짐 0, 그리고 전체 상한
  const verdict = verdictOf(sum);
  sum.passed = verdict.passed;
  sum.why = verdict.why;
  return sum;
}

/* ---------- 보여 주기 ---------- */

const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : '-');
function report(sum) {
  const won = sum.usd * krw;
  console.log(`\n[${sum.model} / 생각 깊이 ${sum.effort} / ${sum.run}번째]`);
  console.log(`  이번 채점: ${sum.passed ? '통과' : `실패 (${sum.why.join(', ')})`}`);
  console.log(`  상황 ${sum.casesPass}/${sum.cases} 통과, 읽기 ${sum.readsPass}/${sum.reads} 통과`);
  console.log(`  누락 ${sum.missing}건, 군더더기(중복) ${sum.extra}건, 표시 없이 틀린 칸 ${sum.wrongUnflagged}개, 붙어야 할 표시 빠짐 ${sum.mustMissing}개, 읽기 실패 ${sum.errors}번`);
  console.log(`  칸 정답률 ${pct(sum.fieldsOk, sum.fields)} (${sum.fieldsOk}/${sum.fields}), 표시가 있어서 넘어간 틀린 칸 ${sum.wrongFlagged}개, 쓸데없는 표시 ${sum.needless}개`);
  console.log(`  꼭 봐야 할 내용 알림: ${sum.attnHit}/${sum.attnWant} 알림, 알릴 것이 없는데 알림 ${sum.attnNoise}번`);
  const u = sum.usage;
  console.log(`  토큰: 입력 ${u.input_tokens}, 출력 ${u.output_tokens}, 캐시 읽기 ${u.cache_read_input_tokens}, 캐시 쓰기 ${u.cache_creation_input_tokens}`);
  if (PRICES[sum.model]) console.log(`  값(어림): 모두 ${won.toFixed(0)}원, 읽기 한 번에 ${(won / Math.max(1, sum.reads)).toFixed(2)}원 (1달러 ${krw}원으로 셈)`);
  else console.log('  값: 이 모델의 값이 표(src/ai/claude.js의 PRICES)에 없어 셈하지 않았다');
  for (const f of sum.fails) {
    console.log(`\n  실패: ${f.case} ${f.step}단계 ${f.from}`);
    for (const p of f.problems) console.log(`    ${p.replace(/^.*?: /, '')}`);
    if (f.answer) console.log(`    AI의 답: ${JSON.stringify(f.answer.orders)}${f.answer.attention ? ` / 알림: ${f.answer.attention}` : ''}`);
  }
}

const all = [];
for (const model of models) {
  for (let n = 1; n <= runs; n++) {
    console.log(`${model} ${n}번째 채점을 돌리는 중 (상황 ${cases.length}개)...`);
    const sum = await gradeOnce(model, n);
    if (sum.authFail) {
      console.error(`\nAI를 부르지 못했다: ${sum.authFail}`);
      console.error('키가 없거나 맞지 않거나, AI 주소(api.anthropic.com)에 닿지 못한 것이다.');
      console.error('내 컴퓨터에서는 환경 값 ANTHROPIC_API_KEY를 넣고, Claude Code 클라우드 세션에서는 환경의 비밀 값으로 키를 넣은 뒤 NODE_USE_ENV_PROXY=1을 붙여 돌린다.');
      process.exit(2);
    }
    report(sum);
    all.push(sum);
  }
}

// 결과를 파일로 남긴다 (시험 자료는 전부 지어낸 것이라 저장소에 올려도 된다)
const stamp = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
const outDir = path.join(ROOT, 'grades');
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `${stamp}-${models.join('+')}-${args.effort}.json`);
writeFileSync(outFile, `${JSON.stringify({ at: stamp, cases: cases.length, only, krw, results: all.map(({ fails, ...rest }) => rest) }, null, 2)}\n`);
console.log(`\n자세한 결과: ${path.relative(ROOT, outFile)}`);
console.log('\n모아 보기');
for (const s of all) console.log(`  ${s.model} ${s.run}번째: ${s.passed ? '통과' : '실패'}, 읽기 ${s.readsPass}/${s.reads}, 누락 ${s.missing}, 군더더기 ${s.extra}, 표시 없이 틀림 ${s.wrongUnflagged}, 표시 빠짐 ${s.mustMissing}, 알림 빠짐 ${s.attnMissed}, ${(s.usd * krw / Math.max(1, s.reads)).toFixed(2)}원/읽기`);
// 끝 기준: 모델마다 돌린 횟수가 세 번 이상이고 전부 통과해야 한다. 상황을 골라 돌렸으면(--only) 끝 기준 판정이 아니다.
for (const model of models) {
  const mine = all.filter((s) => s.model === model);
  const ok = mine.every((s) => s.passed);
  const full = !only.length && mine.length >= 3;
  console.log(`  ${model} 끝 기준: ${!ok ? '실패' : full ? `통과 (${mine.length}번 모두)` : '판정 안 함 (상황 전부를 세 번 이상 돌려야 한다)'}`);
}
process.exit(all.every((s) => s.passed) ? 0 : 1);
