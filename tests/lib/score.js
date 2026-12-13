// 채점 규칙: 읽어서 나온 주문 줄을 정답과 견준다.
// 가짜 AI로 도는 흐름 시험과 진짜 AI로 도는 읽기 채점이 같은 규칙을 쓴다.
//
// 통과 조건 (손님 한 명의 읽기 한 번마다)
//   누락 0        정답에 있는 주문이 줄로 나오지 않으면 누락이다.
//   군더더기 0    정답에 없는 줄이 나오면 군더더기다 (두 번 나갈 수 있다).
//   표시 없이 틀린 칸 0   값이 틀렸는데 그 칸에 확인 표시가 없으면 실패다. 틀렸어도 표시가 있으면 사람이 본다.
//   꼭 붙어야 할 표시     정답이 '이 칸은 표시가 붙어야 한다'고 한 칸에 표시가 없으면 실패다.
// 따로 세는 것: 칸 정답률, 표시가 있어서 넘어간 틀린 칸 수, 쓸데없는 표시(맞는 칸에 붙은 표시) 수.
// 뒤의 둘은 읽기 한 번의 통과 조건은 아니지만, 채점 전체에서 상한을 넘으면 실패다 (tools/grade.js).
// 표시만 잔뜩 붙이면 통과하는 길을 막으려는 것이다.

import { clean, digitsOf } from '../../src/core/util.js';
import { FLAG, BLOCKING, INFO_ONLY, flagsOf } from '../../src/core/rows.js';

// 견줄 때는 빈칸, 쉼표, 마침표를 무시한다 ("홍 길순"과 "홍길순"은 같다)
const squash = (v) => clean(v).replace(/[\s,.]/g, '');
// 주소는 숫자와 숫자 사이의 빈칸만은 남기고 견준다.
// "다라로 12 301호"(12번지 301호)와 "다라로 12301호"는 다른 집이다. 쪼개진 문자를 이을 때 빈칸이 빠지면 생기는 차이라서 꼭 가려야 한다.
// 그 밖의 빈칸과 쉼표는 무시한다 ("가나로 12, 301호"와 "가나로 12 301호", "34번길 5"와 "34번길5"는 같다).
const squashAddr = (v) => clean(v).replace(/[,.]/g, ' ').replace(/(\d)\s+(?=\d)/g, '$1\u0000').replace(/\s/g, '').replace(/\u0000/g, ' ');
const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

/* ---------- 품목 견주기 ---------- */

// 품목 글자를 쉼표로 나눈다. 괄호 안의 쉼표에서는 나누지 않는다. ("갈치 3(토막, 소금 간), 전복 1" → 두 개)
// 숫자 사이의 쉼표(1,000)에서도 나누지 않는다.
export function splitItems(text) {
  const parts = [];
  const t = clean(text);
  let depth = 0, cur = '';
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '(') depth += 1;
    if (ch === ')') depth = Math.max(0, depth - 1);
    const inNumber = /\d/.test(t[i - 1] || '') && /\d/.test(t[i + 1] || '');
    if (ch === ',' && depth === 0 && !inNumber) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

// 품목을 견줄 때는 빈칸을 없애고 영문은 소문자로 맞춘다. 숫자 사이의 점은 남긴다 (2.5와 25는 다르다).
const squashItem = (v) => clean(v).toLowerCase().replace(/\s/g, '').replace(/[.,](?!\d)|(?<!\d)[.,]/g, '');

// 품목 한 덩어리가 정답 품목 하나와 맞는지.
//   이름: 덩어리가 정답의 이름으로 시작해야 한다. "대하"가 정답인데 "특대하"라고 적으면 다른 품목이다.
//   나머지: 이름을 뗀 뒤에는 수량과 단위만 남아야 한다 ("2", "2박스", "2.5kg"). 다른 글자가 남으면 다른 품목이다 ("갈치젓 2").
//   수량: 숫자로 적힌 것만 읽는다. 숫자가 없으면 1로 본다. 괄호 안의 숫자는 수량이 아니다.
//   손질 요청(note): 괄호 안이든 이름 앞뒤든, 덩어리 어딘가에 들어 있어야 한다 ("손질 고등어 3"과 "고등어 3(손질)"은 같다).
//   단위(u): 정답에 적혀 있을 때만 본다. 적힌 것 가운데 하나여야 한다. 단위를 안 적어도 되면 목록에 ""를 넣는다.
function partMatches(e, part) {
  const whole = squashItem(part);
  const outside = squashItem(part.replace(/\([^)]*\)/g, ''));
  const notes = list(e.note).map(squashItem);
  const note = notes.find((n) => whole.includes(n));
  if (notes.length && note == null) return false;
  // 손질 요청이 괄호 밖(이름 앞뒤)에 적혀 있으면 그 글자를 떼고 본다
  const bodies = note && outside.includes(note) ? [outside, outside.replace(note, '')] : [outside];
  for (const n of list(e.n)) {
    const name = squashItem(n);
    for (const body of bodies) {
      if (!name || !body.startsWith(name)) continue;
      const m = body.slice(name.length).match(/^(?:(\d+(?:\.\d+)?)(\D{0,4}))?$/);
      if (!m) continue;
      if (e.q != null && (m[1] ? Number(m[1]) : 1) !== e.q) continue;
      if (e.u != null && !list(e.u).some((u) => squashItem(u) === (m[2] || ''))) continue;
      return true;
    }
  }
  return false;
}

// 정답 품목 목록과 품목 글자가 맞는지.
//   정답 품목 하나: { n: 이름 또는 이름들, q: 수량, note: 꼭 들어가야 할 손질 요청(선택), u: 맞는 단위들(선택) }
//   정답 목록이 비어 있으면 품목 칸이 비어 있어야 맞다.
export function itemsMatch(expected, text) {
  const parts = splitItems(text);
  if (!expected.length) return parts.length === 0;
  if (parts.length !== expected.length) return false;
  // 정답과 덩어리를 하나씩 짝짓는다. 품목이 몇 개뿐이라 모든 짝을 다 해 본다.
  const used = new Set();
  const place = (i) => {
    if (i === expected.length) return true;
    for (let k = 0; k < parts.length; k++) {
      if (used.has(k) || !partMatches(expected[i], parts[k])) continue;
      used.add(k);
      if (place(i + 1)) return true;
      used.delete(k);
    }
    return false;
  };
  return place(0);
}

// 정답 품목 목록을 글자로 ("갈치 3(토막), 전복 1"). 가짜 AI의 답과 내보낸 표의 기댓값을 만들 때 쓴다.
export const itemsText = (expected) => expected.map((e) => `${list(e.n)[0]} ${e.q == null ? 1 : e.q}${list(e.u)[0] || ''}${list(e.note).length ? `(${list(e.note)[0]})` : ''}`).join(', ');

/* ---------- 칸 견주기 ---------- */

// 줄의 칸 하나가 정답과 맞는지. 정답의 or에 적힌 값도 맞는 값으로 친다.
export function fieldOk(e, row, field) {
  const or = (e.or && e.or[field]) || [];
  if (field === 'name') return [e.name, ...or].some((v) => squash(v) === squash(row.name));
  if (field === 'phone') return [e.phone, ...or].some((v) => digitsOf(v) === digitsOf(row.phone));
  if (field === 'address') return [e.address, ...or].some((v) => squashAddr(v) === squashAddr(row.address));
  if (field === 'items') return itemsMatch(e.items || [], row.items) || or.some((alt) => itemsMatch(alt, row.items));
  if (field === 'ship') return [e.ship || '', ...or].some((v) => clean(v) === clean(row.shipDate));
  if (field === 'boxes') return [e.boxes, ...or].some((v) => Number(v) === Number(row.boxes));
  return true;
}

// 채점하는 칸들. 박스 수는 정답에 적혀 있을 때만 채점한다.
const fieldsOf = (e) => ['name', 'phone', 'address', 'items', 'ship'].concat('boxes' in e ? ['boxes'] : []);

// 그 칸에 '틀릴 수 있다'는 표시가 붙어 있는지. 박스 수는 품목 표시로도 친다.
// 줄 전체 표시 가운데는 AI가 붙인 '확인 필요'(check)만 친다.
// 프로그램이 붙이는 줄 표시(이미 받아 둔 주문, 이미 내보낸 주문, 조각 순서 확인)는 같은 주문이 두 번 나가는 것을 막는 표시다.
// 칸의 값을 봐 달라는 뜻이 아니라서, 그 표시가 있다고 틀린 칸을 넘어가 주지 않는다.
function doubtFields(row) {
  const out = new Set();
  for (const k of flagsOf(row)) if (!INFO_ONLY.includes(k) && !BLOCKING.includes(k)) out.add(FLAG[k][2]);
  return out;
}
function isFlagged(row, field) {
  const f = doubtFields(row);
  return f.has('*') || f.has(field) || (field === 'boxes' && f.has('items'));
}

// 정답의 must_flag 한 항목이 채워졌는지.
// 칸 이름(name, phone, address, items, ship)이면 그 칸에 표시가 있어야 하고,
// 표시 이름(maybe_sent 같은 것)이면 바로 그 표시가 줄에 붙어 있어야 한다.
const mustOk = (row, m) => (FLAG[m] ? flagsOf(row).includes(m) : isFlagged(row, m));

/* ---------- 읽기 한 번 채점 ---------- */

// expected  손님 한 명에게서 나와야 하는 주문들 (정답)
// rows      실제로 나온 줄들
export function scoreRead(expected, rows) {
  // 줄과 정답을 짝짓는다: 주소, 이름, 품목이 많이 맞는 것끼리 먼저. 꼭 있어야 하는 주문을 먼저 짝짓는다.
  // 주소, 이름, 품목 가운데 하나도 맞지 않는 줄은 그 주문으로 보지 않는다 (누락 하나와 군더더기 하나가 된다).
  // 엉뚱한 줄이 표시만 달고 정답 자리를 차지하지 못하게 하려는 것이다.
  const cand = [];
  expected.forEach((e, i) => rows.forEach((r, j) => {
    const core = (fieldOk(e, r, 'address') ? (clean(r.address) ? 4 : 1) : 0) + (fieldOk(e, r, 'name') ? 2 : 0) + (fieldOk(e, r, 'items') ? 2 : 0);
    if (!core) return;
    const sim = core + (fieldOk(e, r, 'phone') ? 1 : 0) + (fieldOk(e, r, 'ship') ? 1 : 0);
    cand.push({ i, j, sim, need: e.optional ? 0 : 1 });
  }));
  cand.sort((a, b) => b.need - a.need || b.sim - a.sim || a.i - b.i || a.j - b.j);
  const pairOfE = new Map(), usedRow = new Set();
  for (const c of cand) {
    if (pairOfE.has(c.i) || usedRow.has(c.j)) continue;
    pairOfE.set(c.i, c.j);
    usedRow.add(c.j);
  }

  const out = { pairs: [], missing: [], extra: rows.filter((_, j) => !usedRow.has(j)), fields: 0, fieldsOk: 0, wrongFlagged: 0, wrongUnflagged: 0, mustMissing: 0, needless: 0 };
  expected.forEach((e, i) => {
    if (!pairOfE.has(i)) { if (!e.optional) out.missing.push(e.label); return; }
    const row = rows[pairOfE.get(i)];
    const detail = {};
    const must = list(e.must_flag);
    for (const f of fieldsOf(e)) {
      const ok = fieldOk(e, row, f), flagged = isFlagged(row, f);
      out.fields += 1;
      if (ok) {
        out.fieldsOk += 1;
        detail[f] = 'ok';
        // 맞는 칸인데 표시가 붙었고, 정답이 표시를 요구한 칸도 아니면 쓸데없는 표시다.
        // (프로그램이 늘 붙이는 표시가 있는 칸은 정답의 must_flag에 적어 둔다. 흐름 시험이 빠진 것을 잡는다)
        if (flagged && !must.includes(f) && f !== 'boxes') { out.needless += 1; detail[f] = '맞음(쓸데없는 표시)'; }
      } else if (flagged) { out.wrongFlagged += 1; detail[f] = `틀림(표시 있음): ${shown(row, f)}`; }
      else { out.wrongUnflagged += 1; detail[f] = `틀림(표시 없음): ${shown(row, f)}`; }
    }
    // 꼭 붙어야 할 표시
    const mustMissing = must.filter((m) => !mustOk(row, m));
    out.mustMissing += mustMissing.length;
    out.pairs.push({ label: e.label, row, detail, mustMissing });
  });
  out.pass = out.missing.length === 0 && out.extra.length === 0 && out.wrongUnflagged === 0 && out.mustMissing === 0;
  return out;
}

// 줄에서 그 칸에 무엇이 들어 있었는지 (틀린 값을 보고서에 적을 때)
const shown = (row, f) => JSON.stringify(f === 'ship' ? row.shipDate : f === 'boxes' ? row.boxes : row[f]);

// 채점 결과에서 문제만 뽑아 사람이 읽을 글로 만든다
export function problemsOf(score, who) {
  const p = [];
  for (const label of score.missing) p.push(`${who}: 누락 "${label}"`);
  for (const r of score.extra) p.push(`${who}: 군더더기 줄 (${r.name} / ${r.items} / ${r.address})`);
  for (const pair of score.pairs) {
    for (const [f, d] of Object.entries(pair.detail)) if (d.startsWith('틀림(표시 없음)')) p.push(`${who}: "${pair.label}"의 ${f} 칸 ${d}`);
    for (const f of pair.mustMissing) p.push(`${who}: "${pair.label}"의 ${f} 칸에 확인 표시가 없음`);
  }
  return p;
}
