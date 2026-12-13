// 읽기 채점: 시험 문자 묶음을 진짜 AI에게 읽혀, 끝 기준을 통과하는지 잰다.
// 읽는 모델을 고를 때 쓴다 (하이쿠가 통과하면 하이쿠, 아니면 소넷).
//
// 쓰는 법
//   npm run grade                                   하이쿠로 전부 한 번
//   npm run grade -- --model claude-sonnet-5-5      모델을 바꿔서
//   npm run grade -- --model claude-haiku-5-5,claude-sonnet-5-5   두 모델을 나란히
//   npm run grade -- --only 09,13 --runs 3          상황 09와 13만 세 번씩
//   npm run grade -- --effort low                   생각 깊이를 바꿔서 (low, medium, high)
//
// 키: 환경 값 ANTHROPIC_API_KEY에서만 읽는다. 저장소나 명령줄에 적지 않는다.
// Claude Code 클라우드 세션에서는 키를 환경의 비밀 값으로 넣어 두면 네트워크가 요청에 붙여 준다.
// 그때는 NODE_USE_ENV_PROXY=1 npm run grade 로 돌린다 (Node가 세션의 프록시를 타게 하는 값이다).
//
// 채점 방식: 흐름은 정답으로 이어 가고(가짜 AI), 읽을 때마다 같은 문자를 진짜 AI에게도 읽혀 그 답만 채점한다.
// 앞에서 틀린 것이 뒤의 채점을 흐리지 않게 하려는 것이다. 돈이 든다(상황 60개에 읽기 80번쯤).

import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, runCase } from '../tests/lib/run.js';
import { problemsOf } from '../tests/lib/score.js';
import { makeClaude, costOf, PRICES } from '../src/ai/claude.js';
import { formatPhone } from '../src/core/util.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------- 명령줄 읽기 ---------- */

const args = { model: 'claude-haiku-5-5', effort: 'medium', only: '', runs: '1', jobs: '4', krw: '1450' };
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
    model, effort: args.effort, run: runNo, cases: 0, casesPass: 0, reads: 0, readsPass: 0,
    missing: 0, extra: 0, wrongUnflagged: 0, mustMissing: 0, wrongFlagged: 0, fields: 0, fieldsOk: 0, needless: 0,
    errors: 0, attnWant: 0, attnHit: 0, attnNoise: 0,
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
      sum.reads += 1;
      if (r.real.error) {
        sum.errors += 1;
        if (['auth', 'network'].includes(r.real.code) || /authentication|api[_ ]?key/i.test(r.real.error)) authFail = r.real.error;
      }
      const pass = s.pass && !r.real.error;
      if (pass) sum.readsPass += 1; else casePass = false;
      sum.missing += s.missing.length; sum.extra += s.extra.length;
      for (const k of ['wrongUnflagged', 'mustMissing', 'wrongFlagged', 'fields', 'fieldsOk', 'needless']) sum[k] += s[k];
      // '사장이 꼭 봐야 할 내용' 알림: 있어야 하는데 없으면 놓친 것, 없어야 하는데 있으면 군말 (통과 조건은 아니다)
      if (r.wantAttention) { sum.attnWant += 1; if (r.real.attention) sum.attnHit += 1; } else if (r.real.attention) sum.attnNoise += 1;
      const u = r.real.usage;
      if (u) { for (const k of Object.keys(sum.usage)) sum.usage[k] += u[k] || 0; sum.usd += costOf(model, u); }
      const who = `${c.id} ${r.step}단계 ${formatPhone(r.from)}`;
      const problems = r.real.error ? [`${who}: 읽기 실패 (${r.real.error})`] : problemsOf(s, who);
      const detail = { case: c.id, step: r.step, from: formatPhone(r.from), pass, problems, attention: { want: r.wantAttention, got: !!r.real.attention }, answer: r.real.answer || null, usage: u || null };
      sum.details.push(detail);
      if (!pass) sum.fails.push(detail);
    }
    sum.cases += 1;
    if (casePass) sum.casesPass += 1;
  }
  sum.authFail = authFail;
  // 끝 기준: 누락 0, 군더더기(중복) 0, 표시 없이 틀린 칸 0, 붙어야 할 표시 빠짐 0, 읽기 실패 0
  sum.passed = !sum.missing && !sum.extra && !sum.wrongUnflagged && !sum.mustMissing && !sum.errors;
  return sum;
}

/* ---------- 보여 주기 ---------- */

const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : '-');
function report(sum) {
  const won = sum.usd * krw;
  console.log(`\n[${sum.model} / 생각 깊이 ${sum.effort} / ${sum.run}번째]`);
  console.log(`  끝 기준: ${sum.passed ? '통과' : '실패'}`);
  console.log(`  상황 ${sum.casesPass}/${sum.cases} 통과, 읽기 ${sum.readsPass}/${sum.reads} 통과`);
  console.log(`  누락 ${sum.missing}건, 군더더기(중복) ${sum.extra}건, 표시 없이 틀린 칸 ${sum.wrongUnflagged}개, 붙어야 할 표시 빠짐 ${sum.mustMissing}개, 읽기 실패 ${sum.errors}번`);
  console.log(`  칸 정답률 ${pct(sum.fieldsOk, sum.fields)} (${sum.fieldsOk}/${sum.fields}), 표시가 있어서 넘어간 틀린 칸 ${sum.wrongFlagged}개, 쓸데없는 표시 ${sum.needless}개`);
  console.log(`  꼭 봐야 할 내용 알림: ${sum.attnHit}/${sum.attnWant} 알림, 군말 ${sum.attnNoise}번`);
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
if (all.length > 1) {
  console.log('\n모아 보기');
  for (const s of all) console.log(`  ${s.model} ${s.run}번째: ${s.passed ? '통과' : '실패'}, 읽기 ${s.readsPass}/${s.reads}, 누락 ${s.missing}, 군더더기 ${s.extra}, 표시 없이 틀림 ${s.wrongUnflagged}, 표시 빠짐 ${s.mustMissing}, ${(s.usd * krw / Math.max(1, s.reads)).toFixed(2)}원/읽기`);
}
process.exit(all.every((s) => s.passed) ? 0 : 1);
