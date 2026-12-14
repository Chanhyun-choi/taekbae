// 주소록 칸 고르기를 지어낸 표 여러 개로 흔들어 보는 시험 (12-14 다섯 번째 검증의 검증자가 만든 퍼저를 옮김)
// 받는 사람(R)과 다른 사람(S: 보내는 분, 주문자, 가게)의 칸을 여러 모양으로 섞어 표를 만들고,
// 받는 분 번호 아래에 다른 사람의 주소나 이름이 짝지어지는 표가 하나도 없는지 본다.
// 못 읽는 것(null)은 괜찮다. 틀린 사람의 주소를 기억하는 것(bad)은 안 된다.
// 값은 모두 지어낸 것이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectBook } from '../src/core/book.js';

const R = { name: '김영희', phone: '010-0000-0201', phone2: '010-0000-0202', addr: '서울시 가나구 다라로 12', detail: '301호' };
const S = { name: '박민수', phone: '010-0000-0306', phone2: '010-0000-0307', addr: '부산시 마바구 사아로 7', detail: '2층' };
const digits = (p) => p.replace(/\D/g, '');

// 사람마다 칸 이름 앞붙이
const R_MARK = ['받는분', '받는 분', '받는사람', '수취인', '수령인', '수령자', '받으실분', '수하인', '배송지', '수취자', '받을분', '수화인', '받는이'];
const S_MARK = ['보내는분', '보내는 분', '주문자', '구매자', '송하인', '발송인', '입금자', '보낸분', '보내시는분', '신청인', '주문인', '발신인', '보낸사람', '의뢰인', '판매자'];
const NAME_SUF = ['성명', '이름', '명', ''];
const PHONE_SUF = ['전화번호', '연락처', '휴대폰', '핸드폰', 'HP', 'H.P', 'TEL', '휴대전화', '전화', '연락처1', '휴대폰번호'];
const ADDR_SUF = ['주소', '주소(전체)', '도로명주소', '배송주소'];
const DETAIL_SUF = ['상세주소', '주소2', '나머지주소', '상세'];
const PLAIN_R = { name: ['이름', '성명', '성함', '고객명', 'Name'], phone: ['연락처', '전화번호', '휴대폰', '핸드폰', 'HP', '전화', 'Tel', '휴대전화'], addr: ['주소', '배송지', '주소지', '도로명주소', 'Address', '배송주소'], detail: ['상세주소', '주소2', '상세'] };
const PLAIN_S = { name: ['이름', '성명', '성함', 'Name', '고객명'], phone: ['연락처', '전화번호', '휴대폰', '핸드폰', 'HP', '전화', 'Tel', '휴대전화'], addr: ['주소', '주소지', '도로명주소', 'Address'], detail: ['상세주소', '상세'] };
const OTHER_COLS = [['품목', '갈치 2'], ['상품명', '제주 은갈치 2박스'], ['수량', '2'], ['주문번호', '20261201-0001'], ['우편번호', '01234'], ['배송메모', '문 앞에 놓아 주세요'], ['주문일', '2026-12-01'], ['금액', '30000'], ['비고', '']];

// 정해진 씨앗으로 도는 난수 (돌릴 때마다 같은 표가 나온다)
function makeRng(seed) {
  let state = seed;
  const rnd = () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state / 0x7fffffff; };
  return { rnd, pick: (a) => a[Math.floor(rnd() * a.length)] };
}

// 한 사람의 칸 묶음. mark는 앞붙이(빈 글자면 누구 칸인지 안 적음), markAll이면 모든 칸에, 아니면 이름 칸에만 적는다.
function block({ rnd, pick }, who, fields, mark, markAll) {
  return fields.map((f) => {
    let label;
    if (mark && (markAll || f === 'name')) {
      const suf = f === 'name' ? pick(NAME_SUF) : f === 'phone' || f === 'phone2' ? pick(PHONE_SUF) : f === 'addr' ? pick(ADDR_SUF) : pick(DETAIL_SUF);
      label = suf === '' && f === 'name' ? mark : `${mark}${rnd() < 0.3 ? ' ' : ''}${suf}`;
    } else {
      label = pick((who === R ? PLAIN_R : PLAIN_S)[f === 'phone2' ? 'phone' : f]);
    }
    const value = f === 'name' ? who.name : f === 'phone' ? who.phone : f === 'phone2' ? who.phone2 : f === 'addr' ? who.addr : who.detail;
    return { label, value, who: who === R ? 'R' : 'S' };
  });
}

// 표 하나를 읽어 보고 결과를 가른다: ok(받는 분 것만 바르게), null(못 읽음), bad(다른 사람의 것이 섞임), empty(읽었는데 넣은 것 없음)
function judge(rows, meta) {
  const found = {};
  if (!collectBook(found, rows, '2026-12-01')) return { kind: 'null' };
  const keys = Object.keys(found);
  const problems = [];
  for (const k of keys) {
    const who = k === digits(R.phone) || k === digits(R.phone2) ? 'R' : k === digits(S.phone) || k === digits(S.phone2) ? 'S' : '?';
    for (const e of found[k]) {
      const me = { R, S }[who];
      if (!me) { problems.push(`모르는 번호 ${k}`); continue; }
      const other = who === 'R' ? S : R;
      const hasDetail = who === 'R' ? meta.hasRDetail : meta.hasSDetail;
      if (e.address.includes(other.addr) || e.address.includes(other.detail)) problems.push(`${who} 번호에 남의 주소`);
      else if (!(e.address === `${me.addr} ${me.detail}` || (e.address === me.addr && !hasDetail))) problems.push(`${who} 번호에 다른 주소 '${e.address}'`);
      if (e.name && e.name !== me.name) problems.push(`${who} 번호에 남의 이름`);
    }
  }
  if (!keys.length) return { kind: 'empty' };
  return problems.length ? { kind: 'bad', problems } : { kind: 'ok' };
}

// 표를 n개 만들어 읽어 본다. nameFirst면 사람마다 이름 칸이 먼저 오는 표만 만든다.
function run(n, seed, nameFirst) {
  const rng = makeRng(seed);
  const { rnd, pick } = rng;
  const out = { counts: { ok: 0, null: 0, bad: 0, empty: 0 }, bads: [], labeledNull: [] };
  for (let t = 0; t < n; t++) {
    const shape = pick(['R', 'R+S', 'S+R', 'R+S', 'S+R']);
    const rFields = pick(nameFirst
      ? [['name', 'phone', 'addr'], ['name', 'phone', 'addr', 'detail'], ['name', 'phone', 'phone2', 'addr'], ['name', 'addr', 'phone']]
      : [['name', 'phone', 'addr'], ['name', 'phone', 'addr', 'detail'], ['name', 'phone', 'phone2', 'addr'], ['phone', 'name', 'addr'], ['name', 'addr', 'phone']]);
    const sFields = pick(nameFirst
      ? [['name', 'phone', 'addr'], ['name', 'phone'], ['name', 'phone', 'addr', 'detail'], ['name', 'phone', 'phone2']]
      : [['name', 'phone', 'addr'], ['name', 'phone'], ['name', 'phone', 'addr', 'detail'], ['phone', 'name', 'addr'], ['name', 'phone', 'phone2']]);
    const rMarkMode = pick(['all', 'name', 'none']);
    const sMarkMode = pick(['all', 'name', 'none']);
    const rMark = rMarkMode === 'none' ? '' : pick(R_MARK);
    const sMark = sMarkMode === 'none' ? '' : pick(S_MARK);
    const rb = block(rng, R, rFields, rMark, rMarkMode === 'all');
    const sb = shape === 'R' ? [] : block(rng, S, sFields, sMark, sMarkMode === 'all');
    const blocks = shape === 'S+R' ? [sb, rb] : [rb, sb];
    // 다른 칸(품목, 메모 같은 것)을 사이사이에 끼운다
    const extra = () => (rnd() < 0.5 ? [] : [pick(OTHER_COLS)].map(([label, value]) => ({ label, value, who: '' })));
    const cols = [...extra(), ...blocks[0], ...extra(), ...blocks[1], ...extra()];
    // 묶음 제목 줄: 없음, 맞게 적힘, 한 칸 왼쪽, 한 칸 오른쪽, 묶음 가운데
    const groupMode = shape === 'R' ? 'none' : pick(['none', 'none', 'aligned', 'left1', 'right1', 'middle']);
    const rows = [];
    const title = pick([null, null, ['택배 발송 목록'], ['12/1 발송분', '총 3건'], ['가나수산 주문서', '', '', '2026-12-01']]);
    if (title) rows.push(title);
    if (groupMode !== 'none') {
      const group = cols.map(() => '');
      const gl = { R: pick(['받는분', '받는 분', '수령인', '받는사람', '수화인', '받으실 분', '배송지 정보', '수취인 정보']), S: pick(['보내는분', '보내는 분', '주문자', '구매자 정보', '송화인', '보내실 분', '주문자 정보', '발송인']) };
      for (const who of ['R', 'S']) {
        const idxs = cols.map((c, i) => (c.who === who ? i : -1)).filter((i) => i >= 0);
        if (!idxs.length) continue;
        let at = idxs[0];
        if (groupMode === 'left1') at -= 1;
        if (groupMode === 'right1') at += 1;
        if (groupMode === 'middle') at = idxs[Math.floor(idxs.length / 2)];
        group[Math.max(0, Math.min(cols.length - 1, at))] = gl[who];
      }
      rows.push(group);
    }
    rows.push(cols.map((c) => c.label));
    rows.push(cols.map((c) => c.value));
    const res = judge(rows, { hasRDetail: rFields.includes('detail'), hasSDetail: shape !== 'R' && sFields.includes('detail') });
    out.counts[res.kind] += 1;
    if (res.kind === 'bad' && out.bads.length < 5) out.bads.push({ head: rows[rows.length - 2], problems: res.problems });
    // 사람마다 모든 칸에 누구 것인지 적혀 있고 묶음 제목이 없거나 맞게 적힌 표는 읽혀야 한다 (못 읽는 쪽으로 너무 기울지 않았는지)
    const clear = rMarkMode === 'all' && (shape === 'R' || sMarkMode === 'all') && (groupMode === 'none' || groupMode === 'aligned');
    if (clear && res.kind !== 'ok' && out.labeledNull.length < 5) out.labeledNull.push(rows[rows.length - 2]);
  }
  return out;
}

test('지어낸 표 6000개(사람마다 칸 순서를 섞음): 받는 분 번호에 다른 사람의 주소나 이름이 짝지어진 것이 없다', () => {
  const r = run(6000, 12345, false);
  assert.equal(r.counts.bad, 0, JSON.stringify(r.bads));
  assert.deepEqual(r.labeledNull, []);
  // 못 읽는 표만 늘어서 통과하는 것은 아닌지 (12-14에 잰 값: 6000개 가운데 3300개쯤 읽힌다)
  assert.ok(r.counts.ok > 3000, JSON.stringify(r.counts));
});

test('지어낸 표 6000개(사람마다 이름 칸이 먼저): 짝지어 틀린 것이 없고, 누구 것인지 다 적힌 표는 읽힌다', () => {
  const r = run(6000, 777, true);
  assert.equal(r.counts.bad, 0, JSON.stringify(r.bads));
  assert.deepEqual(r.labeledNull, []);
  assert.ok(r.counts.ok > 3500, JSON.stringify(r.counts));
});
