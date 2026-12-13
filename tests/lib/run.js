// 시험 상황 파일을 읽어 가게 흐름을 그대로 돌려 보는 장치.
// 흐름 시험(가짜 AI)과 읽기 채점(진짜 AI)이 같이 쓴다.
//
// 시험 상황 파일(tests/cases/*.json)의 모양
//   id, title, why      이름, 한 줄 설명, 왜 넣었는지
//   covers              CLAUDE.md의 '확인 장치'에 적힌 상황 가운데 어느 것을 맡는지
//   today               마감하는 날 (YYYY-MM-DD, 한국 날짜)
//   products            품목 표기 목록 (선택)
//   seed.book           미리 깔아 둘 단골 주소록 (선택)
//   seed.old            미리 깔아 둘 끝난 문자 (선택). AI에게 [이전]으로 보인다.
//   messages            들어올 문자들. 통신 업체가 넘겨주는 것과 같은 칸이다.
//                       "paste": true인 것은 문자가 아니라 사장이 붙여 넣은 글이다(카카오톡 주문 등). 보낸 번호(from)가 없다.
//                       정답과 흐름에서 그 글을 가리킬 때는 손님 번호 자리에 "paste:문자 id"를 적는다.
//                       "shot": true인 것은 사장이 올린 캡처 사진이다. "files"에 tests/cases/shots/ 아래의 사진 이름을 적는다.
//                       글(body)도 보낸 번호도 없다. 정답과 흐름에서는 "shot:문자 id"로 가리킨다. 진짜 AI에게는 사진째 보낸다.
//   expect              손님별 정답 주문 (한 번 읽었을 때 나와야 하는 것)
//   attention           '사장이 꼭 봐야 할 내용이 있다'고 꼭 알려야 하는 손님들 (선택). 안 알리면 채점에서 실패다.
//   attention_or_order  주문 줄로 기록하거나, 아니면 알려야 하는 손님들 (선택). 둘 다 안 하면 실패다.
//   attention_ok        알려도 되고 안 알려도 되는 손님들 (선택). 여기에도 없는 손님에게 알림이 붙으면 군말로 센다.
//   blocked             그대로 마감하면 막혀야 하는 이유 (선택)
//   steps               여러 날에 걸친 흐름 (선택). 없으면 "전부 받기 → 읽기 → 마감"으로 돌린다.
//
// 정답 주문 하나의 모양
//   label      사람이 알아볼 이름표. 가짜 AI의 답에서는 reason 칸에 들어가고, 흐름 시험에서 줄을 가리킬 때 쓴다.
//   name, phone, address, ship   읽기가 끝난 줄에 들어 있어야 하는 값 (보낸 번호와 주소록으로 채운 뒤의 값)
//   items      [{ n: 이름(여러 표기 가능), q: 수량, note: 손질 요청이나 크기, u: 맞는 단위들 }]. 빈 목록이면 품목 칸이 비어 있어야 한다.
//              이름은 정확히 맞아야 한다(tests/lib/score.js). u는 적혀 있을 때만 보고, 단위를 안 적어도 되면 ""를 넣는다.
//   boxes      박스 수. 적혀 있을 때만 채점한다.
//   or         이것도 맞는 값으로 치는 다른 값들 (칸별)
//   must_flag  확인 표시가 꼭 붙어야 하는 칸들(name, phone, address, items, ship). 표시 이름(maybe_sent 같은 것)을 적으면 바로 그 표시가 있어야 한다.
//              프로그램이 늘 붙이는 표시(보낸 번호로 채움, 이음 자리 주소 확인 등)가 있는 칸도 여기에 적는다. 안 적으면 흐름 시험이 알려 준다.
//   optional   주문으로 읽혀도 되고 안 읽혀도 되는 애매한 것 (안 나와도 누락으로 치지 않는다). 주문이 빠져도 되는 길을 여는 것이라 아껴 쓴다.
//   ai         가짜 AI의 답이 줄의 값과 달라야 하는 칸 (예: 전화번호는 AI가 비워 두고 프로그램이 채운다)

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { clean, digitsOf, formatPhone } from '../../src/core/util.js';
import { ReadError, extractResult } from '../../src/core/read.js';
import { flagsOf } from '../../src/core/rows.js';
import { newShop, receive, receivePaste, pasteIdOf, askAll, applyAnswers, closeOut, editRow, holdRow, dropRow, dismissMark, addRow, threadsOf, rowsOfAnswer, purge } from '../../src/core/shop.js';
import { scoreRead, problemsOf, itemsText } from './score.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CASES_DIR = path.join(here, '..', 'cases');
export const SHOTS_DIR = path.join(CASES_DIR, 'shots'); // 올린 캡처 상황에 쓰는 지어낸 대화 화면 사진 (tools/draw-shots.js가 그린다)

// 시험 상황 파일을 전부 읽는다
export function loadCases() {
  return readdirSync(CASES_DIR).filter((f) => f.endsWith('.json')).sort()
    .map((f) => Object.assign(JSON.parse(readFileSync(path.join(CASES_DIR, f), 'utf8')), { file: f }));
}

// 시험 자료의 시각은 한국 시각으로 적는다 ("2026-12-14T10:02:11")
export const timeOfCase = (s) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}+09:00`);

// 정답 주문 하나를 가짜 AI가 적어 낼 답으로 바꾼다
export function idealOrder(e) {
  const ai = e.ai || {};
  const pick = (k, fallback) => (k in ai ? ai[k] : fallback);
  return {
    recipient_name: pick('name', e.name || ''),
    recipient_phone: pick('phone', e.phone || ''),
    address: pick('address', e.address || ''),
    items: pick('items', typeof e.items === 'string' ? e.items : itemsText(e.items || [])),
    box_count: pick('boxes', e.boxes || 1),
    nickname: e.nickname || '',
    ship_date: pick('ship', e.ship || ''),
    ship_note: ai.ship_note || '',
    flags: ai.flags || [],
    reason: e.label || '',
  };
}

// 가짜 AI의 답을 진짜 AI의 답과 같은 모양으로 싼다
const asResponse = (answer) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_orders', input: answer }] });

// 손님 번호로 된 묶음의 열쇠를 숫자만 남긴 것으로 바꾼다 ("010-0000-0001" → "01000000001")
const byDigits = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [digitsOf(k), v]));

// 흐름이 따로 없는 상황은 "전부 받기 → 오후 5시에 읽기 → 5분 뒤 마감"으로 돌린다
function defaultSteps(c) {
  const steps = [
    { do: 'receive', ids: c.messages.map((m) => m.id) },
    { do: 'read', at: `${c.today}T17:00:00`, expect: c.expect || {}, attention: c.attention || [], attention_ok: c.attention_ok || [], attention_or_order: c.attention_or_order || [] },
  ];
  if (c.blocked) steps.push({ do: 'close', at: `${c.today}T17:05:00`, blocked: c.blocked });
  else steps.push({ do: 'close', at: `${c.today}T17:05:00`, auto: true });
  return steps;
}

// 시험 상황 하나를 돌린다.
//   opts.realAI  진짜 AI를 부르는 함수(선택). 주면 읽을 때마다 진짜 AI에게도 물어 따로 채점한다.
//                흐름 자체는 정답(가짜 AI의 답)으로 이어 간다. 앞에서 틀린 것이 뒤의 채점을 흐리지 않게 하려는 것이다.
//                셋째 인자로 { ideal, idealWithOptional }(정답 그대로의 답)을 같이 넘긴다. 채점 장치 자체를 시험할 때 쓴다.
//   opts.cfg     가게 설정을 바꿔 돌릴 때 (예: strictMarks를 켜서 빨간 표시가 남으면 마감을 막게)
// 돌려주는 값: { problems(흐름에서 어긋난 것들), reads(읽기마다의 채점), state }
export async function runCase(c, opts = {}) {
  const state = newShop(Object.assign({ products: c.products || '' }, opts.cfg || {}));
  const problems = [];
  const reads = [];
  const msgById = new Map(c.messages.map((m) => [m.id, m]));
  // 붙여 넣은 글의 이름표 (글과 들어온 날로 정해진다. 서버가 만드는 것과 같은 값이다)
  const pasteKey = new Map(c.messages.filter((m) => m.paste).map((m) => [m.id, pasteIdOf(m.body, timeOfCase(m.at)).key]));
  // 올린 캡처의 이름표 (서버는 날짜와 사진 내용으로 만든다. 여기서는 문자 id로 만든다. 이름표의 모양만 같으면 된다)
  const shotKey = new Map(c.messages.filter((m) => m.shot).map((m) => [m.id, `s${String(m.id).toLowerCase().replace(/[^a-z0-9]/g, '')}shot`]));
  const shotFiles = new Map(c.messages.filter((m) => m.shot).map((m) => [shotKey.get(m.id), m.files || []]));
  // 상황 파일에서 손님을 가리키는 글자를 묶음의 이름표로 바꾼다: 손님 번호는 숫자만, "paste:문자 id"와 "shot:문자 id"는 그것의 이름표
  const keyOf = (k) => {
    const t = String(k);
    if (t.startsWith('paste:')) return pasteKey.get(t.slice(6)) || t;
    if (t.startsWith('shot:')) return shotKey.get(t.slice(5)) || t;
    return digitsOf(k);
  };
  const byKey = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [keyOf(k), v]));
  // 사람이 읽을 이름: 손님 번호, 또는 "붙여 넣은 글 (문자 id)"
  const whoOf = (key) => {
    for (const [id, k] of pasteKey) if (k === key) return `붙여 넣은 글 ${id}`;
    for (const [id, k] of shotKey) if (k === key) return `올린 캡처 ${id}`;
    return formatPhone(key);
  };
  // 올린 캡처의 사진을 AI에게 보낼 모양으로 꺼낸다 (서버의 shotImages가 하는 일)
  const imagesOf = (thread) => (thread.shots ? (shotFiles.get(thread.key) || []).map((name) => ({
    mediaType: /\.png$/i.test(name) ? 'image/png' : 'image/jpeg',
    data: readFileSync(path.join(SHOTS_DIR, name)).toString('base64'),
  })) : []);
  const toMsg = (m) => ({
    id: m.id, from: m.from, to: m.to || '070-0000-0000', type: m.type || 'sms', body: m.body == null ? '' : m.body,
    media: Array.from({ length: m.media || 0 }, () => ({ url: '' })), at: timeOfCase(m.at),
  });

  // 미리 깔아 둘 자료
  if (c.seed && c.seed.book) state.book = JSON.parse(JSON.stringify(byDigits(c.seed.book)));
  for (const m of (c.seed && c.seed.old) || []) {
    receive(state, toMsg(m));
    const saved = state.messages[state.messages.length - 1];
    saved.settled = -1; // 이 시험이 시작되기 전에 이미 끝난 문자
    saved.settledOn = m.at.slice(0, 10);
  }

  // 이름표로 줄을 찾는다. 같은 이름표가 여럿이면 nth번째(0부터).
  const findRow = (step, n) => {
    const hits = state.rows.filter((r) => !r.exported && r.reason === step.label).sort((a, b) => a.id - b.id);
    const row = hits[step.nth || 0];
    if (!row) problems.push(`${n}단계: "${step.label}" 줄을 찾지 못함`);
    return row;
  };

  const steps = c.steps || defaultSteps(c);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const n = i + 1;

    if (step.do === 'receive') {
      for (const id of step.ids) {
        const m = msgById.get(id);
        if (!m) { problems.push(`${n}단계: 문자 ${id}가 자료에 없음`); continue; }
        if (m.paste) receivePaste(state, m.body, timeOfCase(m.at));
        else if (m.shot) receive(state, { id: `shot-${m.id}`, from: shotKey.get(m.id), to: '', type: 'shot', body: '', media: (m.files || []).map(() => ({ url: '' })), at: timeOfCase(m.at) });
        else receive(state, toMsg(m));
      }
    } else if (step.do === 'read') {
      const now = timeOfCase(step.at);
      const expect = byKey(step.expect === 'case' ? c.expect : step.expect); // "case"라고 적으면 파일 맨 위의 정답을 쓴다
      const fake = byKey(step.ai);
      // 알림 정답: must(꼭 알림), or_order(주문 줄이 없으면 알림), ok(어느 쪽이든), no(알리면 군말)
      const attn = { must: (step.attention || []).map(keyOf), orOrder: (step.attention_or_order || []).map(keyOf), ok: (step.attention_ok || []).map(keyOf) };
      const attnOf = (key) => (attn.must.includes(key) ? 'must' : attn.orOrder.includes(key) ? 'or_order' : attn.ok.includes(key) ? 'ok' : 'no');
      const seen = []; // 이번에 읽힌 손님들
      const ai = async (payload, thread) => {
        const key = thread.key;
        const want = expect[key] || [];
        // 가짜 답을 따로 적어 둔 손님은 '잘못 읽는 AI'를 흉내 낸 것이다. 정답이 같이 적혀 있을 때만 채점한다.
        const rec = { step: n, from: key, who: whoOf(key), expected: want, wantAttention: attnOf(key), scored: key in expect || !(key in fake) };
        seen.push(rec);
        // 정답 그대로의 답 (애매한 주문을 뺀 것과 넣은 것). 알림은 꼭 알려야 할 때만 적는다.
        const idealOf = (list) => asResponse({
          orders: list.map(idealOrder), summary: '',
          attention: rec.wantAttention === 'must' || (rec.wantAttention === 'or_order' && list.length === 0) ? '사장이 봐야 할 내용이 있음' : '',
        });
        // 진짜 AI에게도 물어본다 (채점용). 결과는 흐름에 쓰지 않는다.
        if (opts.realAI && rec.scored) {
          try {
            const data = await opts.realAI(payload, thread, { ideal: idealOf(want.filter((e) => !e.optional)), idealWithOptional: idealOf(want) });
            const answer = extractResult(data);
            const rows = rowsOfAnswer(state, thread, answer, now);
            const told = !!answer.attention;
            rec.real = {
              answer, rows, score: scoreRead(want, rows), usage: data.usage || null, model: data.model || '', attention: told,
              // 꼭 알려야 하는데 안 알렸는지, 알릴 것이 없는데 알렸는지
              attnMissed: (rec.wantAttention === 'must' && !told) || (rec.wantAttention === 'or_order' && !told && rows.length === 0),
              attnNoise: rec.wantAttention === 'no' && told,
            };
          } catch (e) {
            rec.real = { error: (e && e.message) || String(e), code: (e && e.code) || '', score: scoreRead(want, []) };
          }
        }
        // 흐름은 가짜 AI의 답으로 잇는다: 따로 적어 둔 답이 있으면 그것, 없으면 정답 그대로
        const scripted = fake[key];
        if (scripted === 'error') throw new ReadError('api', '시험용 오류: AI가 답하지 못함');
        const orders = (scripted || want.filter((e) => !e.optional)).map(idealOrder);
        const tell = rec.wantAttention === 'must' || (rec.wantAttention === 'or_order' && orders.length === 0);
        return asResponse({ orders, summary: '', attention: tell ? '사장이 봐야 할 내용이 있음' : '' });
      };
      applyAnswers(state, await askAll(state, now, ai, { images: imagesOf }), now);
      // 정답 그대로 답했을 때 흐름이 정답과 같은 줄을 만드는지 본다 (정답과 프로그램이 서로 어긋나지 않는지)
      for (const rec of seen) {
        // 사람이 줄을 고치거나 뺀 뒤의 다시 읽기는 줄이 정답과 달라지는 것이 맞다. 그런 단계는 skip_fake_check로 건너뛴다.
        if (!rec.scored || rec.from in fake || step.skip_fake_check) continue;
        const rows = state.rows.filter((r) => r.threadKey === rec.from && r.open && !r.exported && r.status !== 'drop');
        const want = rec.expected.filter((e) => !e.optional);
        const score = scoreRead(want, rows);
        rec.fake = { rows, score };
        problems.push(...problemsOf(score, `${n}단계 읽기 ${rec.who}`));
        for (const pair of score.pairs) {
          for (const [f, d] of Object.entries(pair.detail)) {
            if (d.startsWith('틀림(표시 있음)')) problems.push(`${n}단계 읽기 ${rec.who}: "${pair.label}"의 ${f} 칸 ${d}`);
            // 정답대로 답했는데도 표시가 붙는 칸은 프로그램이 늘 표시하는 칸이다. 정답의 must_flag에 적어 두어야
            // 진짜 AI를 채점할 때 '쓸데없는 표시'로 잘못 세지 않는다.
            if (d.startsWith('맞음(쓸데없는 표시)')) problems.push(`${n}단계 읽기 ${rec.who}: "${pair.label}"의 ${f} 칸에 프로그램이 표시를 붙이는데 정답의 must_flag에 없음`);
          }
        }
      }
      // 정답에 적어 둔 손님인데 읽히지 않았으면 자료가 잘못된 것이다
      for (const key of Object.keys(expect)) if (!seen.some((r) => r.from === key)) problems.push(`${n}단계 읽기: ${whoOf(key)}의 새 문자가 없어 읽히지 않음`);
      reads.push(...seen);
    } else if (step.do === 'check') {
      // 지금 줄들의 상태를 본다
      if (step.count != null) {
        const live = state.rows.filter((r) => !r.exported && r.status !== 'drop').length;
        if (live !== step.count) problems.push(`${n}단계: 살아 있는 줄이 ${live}개 (기대 ${step.count}개)`);
      }
      for (const want of step.rows || []) {
        const row = findRow(want, n);
        if (!row) continue;
        const flags = flagsOf(row);
        if (want.status && row.status !== want.status) problems.push(`${n}단계: "${want.label}" 상태가 ${row.status} (기대 ${want.status})`);
        for (const f of want.has || []) if (!flags.includes(f)) problems.push(`${n}단계: "${want.label}"에 ${f} 표시가 없음 (지금: ${flags.join(', ') || '없음'})`);
        for (const f of want.not || []) if (flags.includes(f)) problems.push(`${n}단계: "${want.label}"에 ${f} 표시가 있으면 안 됨`);
        for (const [k, v] of Object.entries(want.value || {})) if (clean(row[k]) !== clean(v)) problems.push(`${n}단계: "${want.label}"의 ${k}가 ${JSON.stringify(row[k])} (기대 ${JSON.stringify(v)})`);
      }
      if (step.rowsTotal != null && state.rows.length !== step.rowsTotal) problems.push(`${n}단계: 남아 있는 줄이 ${state.rows.length}개 (기대 ${step.rowsTotal}개)`);
      if (step.bookSize != null && Object.keys(state.book).length !== step.bookSize) problems.push(`${n}단계: 주소록의 손님이 ${Object.keys(state.book).length}명 (기대 ${step.bookSize}명)`);
      if (step.messages != null && state.messages.length !== step.messages) problems.push(`${n}단계: 쌓인 문자가 ${state.messages.length}건 (기대 ${step.messages}건)`);
      if (step.threads) {
        // 손님별로 AI에게 보일 문자 본문 (조각을 이은 뒤)
        const threads = threadsOf(state);
        for (const [from, bodies] of Object.entries(byKey(step.threads))) {
          const t = threads.find((x) => x.key === from);
          const got = t ? t.msgs.filter((m) => m.isNew).map((m) => m.body) : [];
          if (JSON.stringify(got) !== JSON.stringify(bodies)) problems.push(`${n}단계: ${whoOf(from)}의 새 문자가 ${JSON.stringify(got)} (기대 ${JSON.stringify(bodies)})`);
        }
      }
    } else if (['edit', 'hold', 'drop', 'dismiss'].includes(step.do)) {
      const row = findRow(step, n);
      if (!row) continue;
      const ok = step.do === 'edit' ? editRow(state, row.id, step.set || {}, timeOfCase(step.at || `${c.today}T17:02:00`))
        : step.do === 'hold' ? holdRow(state, row.id, step.date || '')
          : step.do === 'drop' ? dropRow(state, row.id)
            : dismissMark(state, row.id, step.mark);
      if (!ok) problems.push(`${n}단계: "${step.label}"에 ${step.do}를 하지 못함`);
    } else if (step.do === 'add') {
      addRow(state, Object.assign({}, step.row), timeOfCase(step.at || `${c.today}T17:02:00`)).reason = step.row.label || '';
    } else if (step.do === 'purge') {
      purge(state, timeOfCase(step.at));
    } else if (step.do === 'close') {
      const res = closeOut(state, timeOfCase(step.at));
      if (step.blocked) {
        if (res.ok) problems.push(`${n}단계 마감: 막혀야 하는데(${step.blocked}) 내보내짐 (${res.lines.length}줄)`);
        else if (res.reason !== step.blocked) problems.push(`${n}단계 마감: 막힌 이유가 ${res.reason} (기대 ${step.blocked})`);
        continue;
      }
      if (!res.ok) { problems.push(`${n}단계 마감: 내보내져야 하는데 막힘 (${res.reason})`); continue; }
      const got = res.lines.map((l) => JSON.stringify(l)).sort();
      // 기댓값: 따로 적은 줄들, 또는 이름표 목록, 또는 (기본 흐름에서) 오늘 보낼 정답 주문 전부
      let want = null;
      if (step.lines) want = step.lines.map((l) => JSON.stringify(l)).sort();
      else if (step.auto) {
        want = Object.values(c.expect || {}).flat().filter((e) => !e.optional && (!e.ship || e.ship <= c.today))
          .map((e) => JSON.stringify([itemsText(e.items || []), e.name, formatPhone(e.phone), clean(e.address).replace(/\s+/g, ' '), e.boxes || 1])).sort();
      }
      if (want && JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${n}단계 마감: 내보낸 줄이 다름\n      나온 것: ${got.join(' | ') || '(없음)'}\n      기대:   ${want.join(' | ') || '(없음)'}`);
      if (step.labels) {
        const gotLabels = res.rows.map((r) => r.reason).sort();
        const wantLabels = [...step.labels].sort();
        if (JSON.stringify(gotLabels) !== JSON.stringify(wantLabels)) problems.push(`${n}단계 마감: 내보낸 주문이 [${gotLabels.join(', ')}] (기대 [${wantLabels.join(', ')}])`);
      }
    } else {
      problems.push(`${n}단계: 모르는 동작 ${step.do}`);
    }
  }
  return { problems, reads, state };
}
