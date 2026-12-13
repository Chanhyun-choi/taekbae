// 자료 지킴이: 시험 자료와 저장소에 넣으면 안 되는 것이 들어가지 않았는지, 시험 자료가 제 모양인지 본다.
//
// 공개 저장소다. 진짜 전화번호와 API 키가 한 글자도 들어가면 안 된다.
// 시험 자료의 전화번호는 010-0000-으로 시작하는 없는 번호만 쓴다 (가게 번호는 070-0000-).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, CASES_DIR, SHOTS_DIR } from './lib/run.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cases = loadCases();

// CLAUDE.md의 '확인 장치'에 적힌, 시험 묶음에 꼭 넣을 상황들
const SITUATIONS = [
  '쪼개져 온 긴 문자', '순서가 바뀐 조각', '사진만 온 문자', '주문이 아닌 질문 문자',
  '주소 없이 품목만 말하는 단골', '한 손님의 여러 주소', '같은 주소의 추가 주문', '날짜 지정',
  '입금 알림뿐인 문자', '카카오톡 캡처', '붙여 넣은 글', '여러 통으로 나눠 온 주문', '이틀 연속 같은 주문을 하는 단골',
];
// 아직 자리만 잡아 둔 상황. 채우면 여기서 뺀다. (카카오톡 캡처는 지어낸 대화 화면 사진을 그려 채웠다)
const WAITING = [];

/* ---------- 넣으면 안 되는 것 ---------- */

// 글에서 전화번호처럼 생긴 것을 전부 찾는다
function phonesIn(text) {
  const dashed = text.match(/(?<![\d-])0\d{1,2}-\d{3,4}-\d{3,4}(?![\d-])/g) || [];
  const plain = text.match(/(?<!\d)0\d{9,10}(?!\d)/g) || [];
  const intl = text.match(/\+82[\d-]{8,}/g) || [];
  return [...dashed, ...plain, ...intl];
}
// 지어낸 번호인지: 010-0000-…, 070-0000-… (+82로 적은 것은 0으로 바꿔서 본다)
const madeUp = (p) => /^0[17]0-?0000/.test(p.replace(/^\+82-?/, '0'));

// API 키처럼 생긴 글자
const SECRET = /sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9]{32,}|Bearer\s+[A-Za-z0-9._-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

// 저장소의 글 파일을 전부 모은다 (받아 온 도구 폴더와 git 폴더는 뺀다)
function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.wrangler') continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else if (/\.(js|mjs|json|jsonc|md|toml|txt|html|css|svg|webmanifest|yml|yaml)$/.test(name) || name.startsWith('.') || name.startsWith('_')) out.push(p);
  }
  return out;
}

test('저장소 어디에도 진짜 전화번호가 없다', () => {
  const bad = [];
  for (const f of filesUnder(ROOT)) {
    if (path.basename(f) === 'package-lock.json') continue; // 꾸러미 지문(해시)이 번호처럼 보일 수 있다
    for (const p of phonesIn(readFileSync(f, 'utf8'))) if (!madeUp(p)) bad.push(`${path.relative(ROOT, f)}: ${p}`);
  }
  assert.deepEqual(bad, [], '010-0000- 또는 070-0000-으로 시작하지 않는 번호가 있다');
});

test('저장소 어디에도 API 키처럼 생긴 글자가 없다', () => {
  const bad = filesUnder(ROOT).filter((f) => SECRET.test(readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f));
  assert.deepEqual(bad, []);
});

test('지킴이가 진짜처럼 생긴 번호와 키를 잡아낸다', () => {
  // 지킴이 자체가 헐거우면 소용이 없다. 잡아야 할 모양을 넣어 본다. (아래 번호도 지어낸 것이라 글자를 이어 붙여 만든다)
  const fake = ['010', '1234', '5678'];
  assert.equal(phonesIn(`연락처 ${fake.join('-')} 입니다`).filter((p) => !madeUp(p)).length, 1);
  assert.equal(phonesIn(`연락처 ${fake.join('')} 입니다`).filter((p) => !madeUp(p)).length, 1);
  assert.equal(phonesIn(`+82${fake.join('').slice(1)}`).filter((p) => !madeUp(p)).length, 1);
  assert.equal(phonesIn('010-0000-0101, 070-0000-0000, 2026-12-14, 123-4').filter((p) => !madeUp(p)).length, 0);
  assert.equal(SECRET.test(['sk', 'ant', 'api03', 'abcdefgh1234'].join('-')), true);
});

/* ---------- 시험 자료의 모양 ---------- */

test('시험 상황 파일이 충분히 있다', () => {
  assert.ok(cases.length >= 40, `상황이 ${cases.length}개뿐이다`);
});

test('상황마다 이름, 설명, 날짜가 있고 파일 이름과 id가 같다', () => {
  const ids = new Set();
  for (const c of cases) {
    assert.equal(`${c.id}.json`, c.file);
    assert.ok(!ids.has(c.id), `${c.id}가 두 번 있다`);
    ids.add(c.id);
    assert.ok(c.title && c.why, `${c.id}: 제목이나 설명이 없다`);
    assert.match(c.today, /^\d{4}-\d{2}-\d{2}$/, `${c.id}: 날짜`);
    assert.ok(Array.isArray(c.messages) && Array.isArray(c.covers), `${c.id}: messages와 covers`);
  }
});

test('문자마다 이름표가 하나뿐이고 보낸 번호와 시각이 제 모양이다', () => {
  const seen = new Map();
  for (const c of cases) {
    for (const m of [...c.messages, ...((c.seed && c.seed.old) || [])]) {
      assert.ok(m.id && !seen.has(m.id), `${c.id}: 문자 ${m.id}가 ${seen.get(m.id) || ''}와 겹친다`);
      seen.set(m.id, c.id);
      assert.match(m.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/, `${c.id}: ${m.id}의 시각`);
      // 사장이 붙여 넣은 글은 보낸 번호도 문자 종류도 없다. 글만 있다.
      if (m.paste) {
        assert.ok(!('from' in m) && !('type' in m) && String(m.body || '').trim(), `${c.id}: ${m.id}는 붙여 넣은 글인데 보낸 번호나 종류가 있거나 글이 비었다`);
        continue;
      }
      // 사장이 올린 캡처는 사진만 있다. 사진은 tests/cases/shots/ 아래에 있어야 하고, 서버가 받는 종류와 크기여야 한다.
      if (m.shot) {
        assert.ok(!('from' in m) && !('type' in m) && !('body' in m), `${c.id}: ${m.id}는 올린 캡처인데 보낸 번호나 종류나 글이 있다`);
        assert.ok(Array.isArray(m.files) && m.files.length >= 1 && m.files.length <= 10, `${c.id}: ${m.id}의 사진은 1~10장이어야 한다`);
        for (const name of m.files) {
          assert.match(name, /^[a-z0-9-]+\.(jpg|png)$/, `${c.id}: ${m.id}의 사진 이름 ${name}`);
          const b = readFileSync(path.join(SHOTS_DIR, name));
          const jpg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
          const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
          assert.ok(name.endsWith('.jpg') ? jpg : png, `${c.id}: ${name}은 이름과 다른 종류의 파일이다`);
          assert.ok(b.length <= 3500 * 1024, `${c.id}: ${name}이 너무 크다 (서버는 한 장에 3.5MB까지 받는다)`);
        }
        continue;
      }
      assert.match(m.from, /^010-0000-\d{4}$/, `${c.id}: ${m.id}의 보낸 번호`);
      assert.ok(['sms', 'lms', 'mms'].includes(m.type), `${c.id}: ${m.id}의 종류`);
      // 짧은 문자(sms)가 한 통 길이를 넘으면 자료가 잘못된 것이다 (한글 2, 영문 1로 세어 90까지)
      const bytes = [...m.body].reduce((n, ch) => n + (ch.codePointAt(0) < 0x80 ? 1 : 2), 0);
      if (m.type === 'sms') assert.ok(bytes <= 90, `${c.id}: ${m.id}는 짧은 문자인데 ${bytes}바이트다`);
    }
  }
});

test('정답과 흐름이 자료에 있는 손님과 문자만 가리킨다', () => {
  for (const c of cases) {
    // 붙여 넣은 글은 "paste:문자 id"로, 올린 캡처는 "shot:문자 id"로 가리킨다
    const senders = new Set(c.messages.map((m) => (m.paste ? `paste:${m.id}` : m.shot ? `shot:${m.id}` : m.from)));
    const ids = new Set(c.messages.map((m) => m.id));
    const expects = [c.expect || {}, ...(c.steps || []).filter((s) => s.do === 'read' && s.expect && s.expect !== 'case').map((s) => s.expect)];
    for (const exp of expects) {
      for (const [from, orders] of Object.entries(exp)) {
        assert.ok(senders.has(from), `${c.id}: 정답의 ${from}은 문자를 보낸 적이 없다`);
        for (const o of orders) {
          assert.ok(o.label, `${c.id}: 이름표 없는 정답 주문`);
          assert.ok(Array.isArray(o.items), `${c.id}: "${o.label}"의 품목은 목록이어야 한다`);
          assert.match(o.ship || '', /^(\d{4}-\d{2}-\d{2})?$/, `${c.id}: "${o.label}"의 출고일`);
        }
      }
    }
    for (const s of c.steps || []) for (const id of s.ids || []) assert.ok(ids.has(id), `${c.id}: 흐름의 문자 ${id}가 자료에 없다`);
    if (!c.todo && !c.steps) assert.ok(c.expect, `${c.id}: 정답이 없다`);
  }
});

test('캡처 사진 폴더에 쓰이지 않는 사진이 없다', () => {
  const used = new Set(cases.flatMap((c) => c.messages.filter((m) => m.shot).flatMap((m) => m.files)));
  for (const name of readdirSync(SHOTS_DIR)) assert.ok(used.has(name), `tests/cases/shots/${name}을 쓰는 상황이 없다`);
});

test('CLAUDE.md에 적힌 상황이 전부 들어 있다', () => {
  const live = new Set(cases.filter((c) => !c.todo).flatMap((c) => c.covers));
  const all = new Set(cases.flatMap((c) => c.covers));
  for (const s of all) assert.ok(SITUATIONS.includes(s), `covers에 모르는 상황 이름: ${s}`);
  for (const s of SITUATIONS) {
    assert.ok(all.has(s), `"${s}" 상황이 시험 묶음에 없다`);
    if (WAITING.includes(s)) assert.ok(!live.has(s), `"${s}"가 채워졌다. 이 파일의 WAITING에서 뺄 것`);
    else assert.ok(live.has(s), `"${s}" 상황이 자리만 있고 돌아가는 시험이 없다`);
  }
});

test('시험 자료 폴더에는 상황 파일과 캡처 사진 폴더만 있다', () => {
  for (const f of readdirSync(CASES_DIR)) {
    if (f === 'shots') continue; // 올린 캡처 상황에 쓰는 지어낸 대화 화면 사진
    assert.match(f, /^\d{2}-[a-z0-9-]+\.json$/, f);
  }
});
