// 가게 한 곳의 흐름: 문자 받기, 읽기, 사람이 고치기, 보류, 마감(내보내기), 기한 지난 자료 지우기.
//
// 여기서는 자료를 메모리의 묶음(state) 하나에 담아 다룬다. 서버에서는 같은 규칙을 DB 위에서 돌린다.
// 가장 나쁜 사고는 주문이 빠지거나 두 번 나가는 것이다. 이 파일의 규칙은 전부 그 두 가지를 막으려는 것이다.
//
// 문자의 한살이
//   받음(마감 전) → AI가 [신규]로 읽음 → 마감하면 '끝난 문자'가 됨 → 그 뒤로는 [이전]으로만 보임
//   마감 전에는 같은 손님의 새 문자가 오면 그 손님의 마감 전 문자를 통째로 다시 읽는다.
//   (추가 주문과 고친 주문을 한 번에 바르게 읽으려는 것이다)
// 주문 줄의 한살이
//   오늘 보낼 줄(today) / 맡아 둔 줄(hold: 출고일이 뒤이거나 사장이 보류함) / 뺀 줄(drop) → 내보내면 exported

import { clean, digitsOf, localDigits, formatPhone, isValidPhone, dayOf, addDays, isPasted, tagOf } from './util.js';
import { stitch, STITCH_DEFAULTS } from './stitch.js';
import { buildPayload, extractResult } from './read.js';
import { newRow, rowFromAI, hasBlank, hasRed, flagsOf, exportLine, EXPORT_HEADERS, BLOCKING, CONFIRMABLE } from './rows.js';
import { maybeSame, maybeSent, maybeDropped, maybeDroppedStrict, maybeTwice, likeAddr, likeItems, sameCustomer, firmSpot } from './dedupe.js';

/* ---------- 가게 자료 ---------- */

// 빈 가게 하나를 만든다
export function newShop(cfg) {
  return {
    // strictMarks: 빨간 확인 표시가 남은 줄이 있으면 마감을 막을지 (서버의 기본은 막는 쪽이다)
    cfg: Object.assign({ products: '', stitch: STITCH_DEFAULTS, keepDays: 7, bookDays: 365, strictMarks: false }, cfg || {}),
    messages: [],  // 받은 문자. settled가 0이면 마감 전, 숫자면 몇 번째 마감에서 끝났는지
    rows: [],      // 주문 줄
    book: {},      // 단골 주소록: 보낸 번호 → [{ name, phone, address, date }] (최근 것부터, 많아야 3개)
    reads: {},     // 손님별 마지막 읽기: { sig(읽은 새 문자들의 이름표), failed(실패 이유), summary, attention }
    // 그제보다 앞서 내보낸 줄의 간추린 모습({ items, phone, address }). 서버가 필요할 때만 따로 꺼내 채운다.
    // 붙여 넣은 글과 캡처에서 나온 줄을 견줄 때만 쓴다 (메모리에서 돌 때는 rows에 다 들어 있어 비어 있다).
    sentOld: [],
    seq: 0, nextRowId: 1, readNo: 0, closeNo: 0,
  };
}

/* ---------- 문자 받기 ---------- */

// 통신 업체가 웹훅으로 보내는 칸들을 우리 모양으로 바꾼다 (형식은 업체 문서의 message.received)
export function messageFromWebhook(f) {
  const n = parseInt(f.NumMedia, 10) || 0;
  return {
    id: clean(f.MessageId), from: f.From, to: f.To, type: clean(f.Type).toLowerCase() || 'sms',
    subject: f.Subject || '', body: f.Body == null ? '' : String(f.Body),
    media: Array.from({ length: n }, (_, i) => ({ url: f[`MediaUrl${i}`] || '' })),
    at: Date.parse(f.Timestamp),
  };
}

// 문자 한 건을 받아 쌓는다. 같은 문자(같은 MessageId)가 다시 오면 쌓지 않는다.
// 업체는 전달에 실패하면 같은 문자를 다시 보내므로, 여기서 한 번만 받게 막아야 주문이 두 번 생기지 않는다.
export function receive(state, msg) {
  const id = clean(msg && msg.id);
  if (!id || !Number.isFinite(Number(msg.at))) return false;
  if (state.messages.some((m) => m.id === id)) return false;
  const type = clean(msg.type).toLowerCase() || 'sms';
  state.messages.push({
    // 붙여 넣은 글(paste)과 올린 캡처(shot)의 from은 번호가 아니라 그것의 이름표다. 숫자만 남기지 않고 그대로 둔다.
    id, from: isPasted(type) ? clean(msg.from) : localDigits(msg.from), to: localDigits(msg.to), type,
    subject: msg.subject || '', body: msg.body == null ? '' : String(msg.body), // 원문은 빈칸 하나도 손대지 않는다
    media: Array.isArray(msg.media) ? msg.media : [],
    at: Number(msg.at), seq: ++state.seq, settled: 0, settledOn: '',
  });
  return true;
}

// 사장이 붙여 넣은 글(카카오톡 주문 등)을 문자처럼 받아 둔다. 그 뒤는 손님 문자와 똑같이 흐른다(읽기, 미리보기, 마감, 지우기).
// 글의 이름표는 날짜와 글 내용으로 만든다. 그래서 같은 날 같은 글을 두 번 넣어도 한 번만 들어간다(단추를 두 번 누른 경우).
// 돌려주는 값: { id, key } 또는 이미 들어 있는 글이면 null
export function pasteIdOf(text, now) {
  const src = `${dayOf(now)}\n${clean(text).replace(/\s+/g, ' ')}`;
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 2246822519) + 0x9e3779b9;
  }
  const tag = `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${src.length.toString(36)}`;
  return { id: `paste-${tag}`, key: `p${tag}` };
}
export function receivePaste(state, text, now) {
  const { id, key } = pasteIdOf(text, now);
  return receive(state, { id, from: key, to: '', type: 'paste', body: String(text), media: [], at: now }) ? { id, key } : null;
}

/* ---------- 손님별로 묶기 ---------- */

// 받은 문자를 조각을 이은 뒤 손님(보낸 번호)별로 묶는다.
// 문자마다 isNew가 붙는다: 조각 가운데 하나라도 마감 전이면 새 문자다.
// 사장이 붙여 넣은 글(카카오톡 주문 등)은 글 하나가 묶음 하나다. 보낸 번호가 없어서 phone은 비고 pasted가 붙는다.
// 올린 캡처도 같다. 캡처 묶음에는 shots도 붙는다(AI에게 사진을 같이 보여 준다).
export function threadsOf(state) {
  const byId = new Map(state.messages.map((m) => [m.id, m]));
  const threads = new Map();
  for (const s of stitch(state.messages, state.cfg.stitch)) {
    const isNew = s.ids.some((id) => !byId.get(id).settled);
    const pasted = isPasted(s.type);
    if (!threads.has(s.from)) threads.set(s.from, { key: s.from, phone: pasted ? '' : s.from, pasted, shots: s.type === 'shot', msgs: [] });
    threads.get(s.from).msgs.push(Object.assign(s, { isNew, dir: 'in' }));
  }
  return [...threads.values()];
}

// 손님의 새 문자들을 가리키는 이름표. 새 문자가 더 오면 이 값이 달라져서 다시 읽게 된다.
export const sigOf = (thread) => thread.msgs.filter((m) => m.isNew).flatMap((m) => m.ids).join(',');

// 화면이 손님 문자 묶음에 대해 보여 준 것의 이름표: 마감 전 문자들과, 읽은 기록에 적힌 '꼭 봐야 할 내용'.
// 넘기기와 봤어요 단추에 실어 보냈다가, 누른 순간의 것과 다르면(그사이 새 문자가 왔거나 다시 읽혔으면) 하지 않는다.
export const shownTag = (state, thread) => {
  const rd = state.reads[thread.key] || {};
  return tagOf(`${sigOf(thread)}|${rd.attention || ''}|${rd.carry || ''}`);
};

// '다시 읽기' 단추에 싣는 이름표: 위의 것에 더해 읽은 기록의 상태(읽지 못했는지, 언제 적혔는지)까지 담는다.
// 화면을 연 뒤에 그 손님이 다시 읽혔으면(예약 실행이 읽어 냈거나 다른 기기에서 읽혔으면) 옛 화면의 다시 읽기를 하지 않는다.
// 사장이 그 결과에 손을 댄 뒤(겹친 줄 하나를 뺐다)에 옛 화면이 그것을 뒤집지 않게 한다 (12-14 다섯 번째 검증에서 찾음).
export const readTag = (state, thread) => {
  const rd = state.reads[thread.key] || {};
  return tagOf(`${shownTag(state, thread)}|${rd.failed ? 1 : 0}|${rd.at || 0}`);
};

// 문자 이름표 둘에 같은 문자가 하나라도 들어 있는지 ('A1,A2'와 'A2,A3'은 A2가 같다)
const sharesMsg = (a, b) => {
  const ids = new Set(String(b || '').split(','));
  return String(a || '').split(',').some((id) => id && ids.has(id));
};

// 아직 '봤어요'를 누르지 않은 알림을 이어 간다 (12-14 검증에서 찾음).
// 읽은 기록은 손님마다 하나라서, 새로 적으면 옛 알림이 지워진다. 옛 알림이 이미 정리된 지난 문자에 대한 것이면
// 새 문자를 읽어도 그 내용은 다시 나오지 않는다. 그래서 carry 칸에 옮겨 두고 사람이 '봤어요'를 누를 때까지 보여 준다.
// 옛 알림이 지금 문자에 대한 것이면(같은 문자를 다시 읽는 것이면) 새로 읽은 알림이 대신하므로 옮기지 않는다.
//   all  새 기록이 AI가 읽은 것이 아닐 때(사람이 넘김). 대신할 새 알림이 없으므로 지금 문자에 대한 옛 알림도 옮긴다.
//   이어 둔 알림은 하나씩 줄을 바꿔 적는다. 알림 글 안에 ' / '가 들어 있어도 알림 하나로 남는다
//   (전에는 ' / '로 이어서, 알림 하나가 둘로 갈려 같은 알림이 두 칸에 두 번 보였다. 12-14 다섯 번째 검증에서 찾음).
function carryOf(last, sig, all) {
  if (!last) return '';
  const old = last.attention && (all || !sharesMsg(last.sig, sig)) ? last.attention : '';
  return fitNotes([...notesOf(last.carry), ...notesOf(old)], 600).join('\n');
}
// 이어 둔 알림 글을 알림 하나씩으로 나눈다 (AI가 적은 알림 하나에는 줄바꿈이 없다. 받을 때 한 칸으로 줄인다)
export const notesOf = (text) => String(text || '').split('\n').map((t) => t.trim()).filter(Boolean);
// 알림들을 길이 한도에 맞춘다. 넘치면 가장 긴 알림의 뒤를 덜어 내고 '…'을 붙인다. 알림마다 첫머리(무엇에 대한 알림인지)는 남긴다.
// (전에는 이어 둔 글의 앞쪽을 덜어 내서, 가장 오래된 알림이 첫머리 없이 꼬리만 남았다. 12-14 다섯 번째 검증에서 찾음)
// 알림이 너무 많아 첫머리만 남겨도 넘치면 가장 오래된 알림부터 덜어 내고 맨 앞에 '…'을 둔다 (말없이 자르지 않는다).
// 글자 단위로 세어서 이모지 같은 글자가 반으로 갈리지 않게 한다.
const NOTE_HEAD = 40;
function fitNotes(list, max) {
  let notes = list.map((t) => Array.from(t));
  const size = () => notes.reduce((n, c) => n + c.length, 0) + Math.max(0, notes.length - 1);
  let cut = false;
  while (size() > max) {
    const longest = notes.reduce((a, c, i) => (c.length > notes[a].length ? i : a), 0);
    const over = size() - max;
    if (notes[longest].length > NOTE_HEAD + 1) {
      const keep = Math.max(NOTE_HEAD, notes[longest].length - over - 1);
      notes[longest] = [...notes[longest].slice(0, keep), '…'];
    } else { notes = notes.slice(1); cut = true; }
  }
  const out = notes.map((c) => c.join(''));
  return cut ? ['…', ...out] : out;
}
// 읽은 기록을 새로 적을 때 쓴다. 이어 갈 알림이 있을 때만 carry 칸을 단다.
const withCarry = (rec, last, all = false) => { const c = carryOf(last, rec.sig, all); return c ? { ...rec, carry: c } : rec; };
// 읽기가 실패했거나 다시 읽을 차례가 된 기록에 맡아 두는 알림: 지난 기록의 알림이 지금 문자에 대한 것이면 그대로 들고 간다.
// 다시 읽어 내면 새 알림이 대신하고, 끝내 못 읽어 사람이 넘기면 carry로 옮겨진다.
// (전에는 읽기가 한 번 실패하면 '봤어요'를 누르지 않은 알림이 사라졌다. 12-14 세 번째 검증에서 찾음)
const heldOf = (last, sig) => (last && last.attention && sharesMsg(last.sig, sig) ? last.attention : '');

// 손님 묶음에 대해 사장이 아직 '봤어요'를 누르지 않은 알림.
//   now   지금 마감 전 문자를 읽고 적힌 알림 (읽은 결과가 지금 문자와 맞을 때만. 새 문자가 와서 아직 안 읽었으면 비어 있다.
//         곧 다시 읽혀 새 알림으로 바뀔 것이고, 새 문자가 먼젓번 문자를 거두는 내용일 수도 있어서다)
//   past  이미 정리된 지난 문자에 대한 알림 (파일을 만들어도, 그 손님의 새 문자가 와도 남는다).
//         읽지 못하고 있는 동안 맡아 둔 먼젓번 알림도 여기로 보여 준다 (읽지 못한 채로 오래 남을 수 있어서 숨기지 않는다)
export function noticeOf(state, thread) {
  const rd = state.reads[thread.key];
  if (!rd) return { now: '', past: '' };
  const sig = sigOf(thread);
  const mine = rd.attention || '';
  const fresh = !!sig && rd.sig === sig && !rd.failed; // 읽은 결과가 지금 문자와 맞는지
  const settled = !sig || !sharesMsg(rd.sig, sig);     // 읽은 기록이 지난 문자에 대한 것인지
  const now = fresh ? mine : '';
  // 넘긴 문자의 알림을 이어 둔 뒤에 같은 문자가 다시 읽혀 같은 알림이 또 나오면, 두 칸에 같은 글이 두 번 보인다.
  // 보여 줄 때만 겹친 것을 덜어 낸다 (이어 둔 알림은 '봤어요'를 누를 때까지 그대로 둔다. 12-14 네 번째 검증에서 찾음).
  // 알림 하나씩 견준다 (알림 글 안의 ' / '로 가르지 않는다. 12-14 다섯 번째 검증에서 찾음).
  const past = [...notesOf(rd.carry), ...(settled || rd.failed ? notesOf(mine) : [])].filter((t) => t !== now);
  return { now, past: [...new Set(past)].join(' / ') };
}

// 읽어야 할 손님들: 새 문자가 있는데 아직 안 읽었거나, 읽은 뒤에 새 문자가 더 왔거나, 지난번 읽기가 실패한 경우
export function pendingThreads(state) {
  return threadsOf(state).filter((t) => {
    const sig = sigOf(t);
    if (!sig) return false;
    const last = state.reads[t.key];
    return !last || last.sig !== sig || !!last.failed;
  });
}

// 사장이 손님의 지금 문자를 보면서 손으로 주문을 넣어 둔 손님들 (뺀 줄은 치지 않는다).
// 이런 손님의 문자는 사장이 '다 넣었어요'를 누르기 전에는 한꺼번에 읽을 때 건너뛴다. AI가 다시 읽으면 같은 주문이 두 번 생긴다.
export function enteredKeys(state) {
  const sigs = new Map(threadsOf(state).map((t) => [t.key, sigOf(t)]));
  return new Set(state.rows
    .filter((r) => r.source === 'manual' && !r.exported && r.status !== 'drop' && r.seenSig && r.seenSig === sigs.get(r.threadKey))
    .map((r) => r.threadKey));
}

// 읽어야 할 손님을 둘로 가른다: 읽다가 실패한 손님(failed)과 아직 안 읽은 손님(unread)
export function pendingSplit(state) {
  const failed = [], unread = [];
  for (const t of pendingThreads(state)) {
    const last = state.reads[t.key];
    (last && last.failed && last.sig === sigOf(t) ? failed : unread).push(t);
  }
  return { failed, unread };
}

/* ---------- AI로 읽기 ---------- */

// 읽기는 두 걸음이다. 먼저 묻고(askAll), 그다음 답을 가게 자료에 반영한다(applyAnswers).
// 나눈 까닭: AI의 답은 몇 초씩 걸린다. 서버에서는 그 사이에 사장이 줄을 고치거나 새 문자가 올 수 있다.
// 그래서 묻는 동안에는 가게 자료를 건드리지 않고, 답이 온 뒤에 그때의 자료에 반영한다.

// 읽어야 할 손님들의 문자를 AI에게 읽힌다. 가게 자료는 건드리지 않는다.
//   now   지금 시각(밀리초)
//   ai    AI를 부르는 함수: (요청 내용, 손님 묶음) → AI의 답. 시험에서는 가짜 답을 돌려주는 함수를 넣는다.
//   opts  limit(한 번에 읽을 손님 수), parallel(동시에 몇 명씩 물을지), images(손님 묶음 → 같이 보여 줄 사진들),
//         only((손님 묶음, 지난 읽기 기록) → 이번에 읽을지). 예약 실행이 계속 실패하는 손님을 끝없이 다시 묻지 않게 하는 데 쓴다.
// 돌려주는 값: 손님마다 { key, sig, answer } 또는 { key, sig, error, code(실패한 까닭의 종류) }
// 한 손님의 읽기가 실패해도 나머지는 계속 읽는다.
export async function askAll(state, now, ai, opts = {}) {
  // 지난번에 읽다 실패한 손님은 뒤로 돌린다. 계속 실패하는 손님이 앞자리를 차지해서 새 문자가 한도 밖으로 밀리지 않게.
  const failedNow = (t) => { const last = state.reads[t.key]; return last && last.failed && last.sig === sigOf(t) ? 1 : 0; };
  const threads = pendingThreads(state).filter((t) => !opts.only || opts.only(t, state.reads[t.key]))
    .sort((a, b) => failedNow(a) - failedNow(b)).slice(0, opts.limit || Infinity);
  const out = new Array(threads.length);
  let next = 0;
  const worker = async () => {
    while (next < threads.length) {
      const i = next++;
      const thread = threads[i];
      const sig = sigOf(thread);
      try {
        const images = opts.images ? await opts.images(thread) : [];
        const payload = buildPayload(thread, { now, products: state.cfg.products, images });
        out[i] = { key: thread.key, sig, answer: extractResult(await ai(payload, thread)) };
      } catch (e) {
        out[i] = { key: thread.key, sig, error: (e && e.message) || '알 수 없는 오류', code: (e && e.code) || '' };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.parallel || 1, threads.length)) }, worker));
  return out;
}

// 읽은 답을 가게 자료에 반영해 주문 줄을 만든다.
// 묻는 사이에 그 손님의 새 문자가 더 왔거나 마감이 됐으면(이름표가 달라졌으면) 그 답은 버린다. 다음에 다시 읽는다.
// 실패한 손님은 기록해 두고, 다 읽히기 전에는 마감을 막는다. 실패하면 그 손님의 예전 줄은 그대로 둔다.
export function applyAnswers(state, results, now) {
  raiseDue(state, now);
  const out = { read: 0, failed: 0, stale: 0, added: [] };
  const threads = new Map(threadsOf(state).map((t) => [t.key, t]));
  for (const res of results) {
    const thread = threads.get(res.key);
    if (!thread || sigOf(thread) !== res.sig) { out.stale += 1; continue; }
    // 같은 문자를 다른 곳에서 이미 읽어 반영했으면 이 답은 버린다 (서버에서 예약 실행과 화면이 동시에 읽은 경우)
    const last = state.reads[res.key];
    if (last && last.sig === res.sig && !last.failed) { out.stale += 1; continue; }
    if (res.answer) {
      out.added.push(...applyRead(state, thread, res.answer, now, res.sig));
      state.reads[res.key] = withCarry({ sig: res.sig, failed: '', summary: res.answer.summary, attention: res.answer.attention, at: now }, last);
      out.read += 1;
    } else {
      // 같은 문자를 읽다 실패한 횟수를 센다 (예약 실행은 몇 번 실패하면 그만 묻고 사람에게 맡긴다).
      // 문자의 잘못이 아닌 실패(연결이 끊김, 요청이 밀림, AI 쪽 고장)는 세지 않는다. AI가 돌아오면 예약 실행이 알아서 다시 읽게.
      const transient = res.code === 'network' || res.code === 'retry';
      const tries = (last && last.sig === res.sig ? last.tries || 0 : 0) + (transient ? 0 : 1);
      state.reads[res.key] = withCarry({ sig: res.sig, failed: res.error || '알 수 없는 오류', summary: '', attention: heldOf(last, res.sig), at: now, ...(tries ? { tries } : {}) }, last);
      out.failed += 1;
    }
  }
  crossMarks(state);
  return out;
}

// 묻고 바로 반영한다 (시험과 채점에서 쓴다. 서버는 두 걸음을 따로 부른다)
export async function readAll(state, now, ai) {
  return applyAnswers(state, await askAll(state, now, ai), now);
}

// 손님 한 명의 읽기 결과를 주문 줄에 반영한다. 새로 들어간 줄들을 돌려준다.
export function applyRead(state, thread, answer, now, sig) {
  const today = dayOf(now);
  const readNo = ++state.readNo;
  const fresh = answer.orders.map((o) => rowFromAI(thread, o, today));

  // 1. 이 손님의 마감 전 문자에서 지난번에 읽어 둔 줄들.
  //    사람이 손대지 않은 줄은 버리고 새로 읽은 것으로 바꾼다 (같은 문자를 다시 읽은 것이므로 두 벌이 되면 안 된다).
  //    사람이 손댄 줄(고침, 보류, 뺌, 표시 지움)은 그대로 둔다.
  const old = state.rows.filter((r) => r.source === 'ai' && r.threadKey === thread.key && r.open && !r.exported);
  const keepers = old.filter((r) => r.touched);
  state.rows = state.rows.filter((r) => !old.includes(r) || r.touched);

  // 2. 새로 읽은 줄 가운데, 사람이 손댄 줄과 '처음 읽힌 값'이 같은 것은 같은 주문을 다시 읽은 것이라 넣지 않는다.
  //    손댄 줄 하나는 새 줄 하나만 가져간다. 손님이 똑같은 주문을 하나 더 넣은 경우까지 지우지 않으려는 것이다.
  //    뺀 줄은 그 줄을 뺄 때 본 문자 그대로를 다시 읽었을 때만 같은 주문으로 친다. 뺀 뒤에 손님의 새 문자가 왔으면
  //    ("그냥 보내주세요"일 수 있다) 새 줄을 넣는다. 그 줄에는 아래 3번이 '뺀 주문과 비슷함'을 붙여 사람이 고르게 한다.
  //    (넣지 않으면 새 줄도 표시도 없이 새 문자가 정리 끝이 되어 주문이 빠진다. 12-14 검증에서 찾음)
  //    새 줄이 어느 옛 줄의 자리인지는 이 차례로 정한다 (12-14 다섯 번째 검증에서 찾음):
  //      1. 처음 값이 같은 살아 있는 손댄 줄(고침, 보류, 표시 지움)이 있으면 그 줄이다. 넣지 않는다.
  //      2. 처음 값이 같은 손대지 않은 줄이 이번에 버려지면 그 줄의 자리다. 새 줄로 넣는다.
  //      3. 처음 값이 같은 뺀 줄이 있으면(뺄 때 본 문자 그대로를 다시 읽었을 때만) 그 줄이다. 넣지 않는다.
  //    전에는 3이 2보다 먼저라서, 같은 주문이 두 줄로 읽혀 하나를 뺀 뒤 같은 문자를 다시 읽으면 뺀 줄이 새 줄을 가져가고
  //    남겨 둔 줄은 버려져 주문이 하나도 남지 않았다. 같은 처음 값의 두 줄 가운데 하나를 빼고 하나를 남겼으면 사람이 바란 것은 하나다.
  const slots = new Map(); // 처음 값 → 이번에 버려지는 손대지 않은 줄들
  for (const r of old) if (!r.touched) slots.set(r.orig, [...(slots.get(r.orig) || []), r]);
  const used = new Set();
  const added = [];
  const take = (r, ok) => { const k = keepers.find((x) => !used.has(x) && x.orig === r.orig && ok(x)); if (k) used.add(k); return k || null; };
  // 새 줄이 어느 버려지는 줄의 자리를 이었는지 (자리를 이은 새 줄 → 버려지는 줄). 아래에서 그 줄의 짝을 이어받는 데 쓴다.
  //   same  처음 값이 같아서 이은 자리인지 (비슷해서 이은 자리는 사람이 '다른 주문이에요'로 확인한 것까지 이어받지 않는다)
  const slotOf = new Map();
  const sit = (r, d, same) => slotOf.set(r, { d, same });
  const byId = new Map(state.rows.map((x) => [x.id, x]));
  // 버려지는 줄의 자리를 이어받는 새 줄은, 그 줄과 같은 주문일 수 있다던 뺀 줄을 '뺀 주문과 비슷함'의 상대로 보지 않는다.
  // 같은 주문 두 줄 가운데 하나를 빼고 하나를 남긴 뒤 손님의 새 문자로 다시 읽히면, 남은 주문에 그 표시가 붙어
  // 안내대로 빼면 주문이 빠졌다. 그 뺀 줄은 남겨 둔 줄과 겹쳐서 뺀 것이다 (12-14 다섯 번째 검증에서 찾음).
  const sPaired = (a, b) => pairsOf(a).some((p) => p[0] === b.id && p[1] === 's') || pairsOf(b).some((p) => p[0] === a.id && p[1] === 's');
  const quietOf = (slot, extra = []) => {
    const quiet = new Set(pairsOf(slot).filter((p) => p[1] === 's').map((p) => p[0]));
    for (const x of state.rows) if ((x.pairs || []).some((p) => p[0] === slot.id && p[1] === 's')) quiet.add(x.id);
    for (const x of extra) quiet.add(x.id);
    return [...quiet].filter((id) => byId.has(id) && byId.get(id).status === 'drop');
  };
  // 뺀 줄에서 '같은 주문일 수 있음' 짝을 따라가(이 손님의 AI 줄 가운데 뺀 줄만 거쳐서) 이번에 버려지는 손대지 않은 줄에 닿으면,
  // 그 뺀 줄은 남겨 둔 그 줄과 겹쳐서 뺀 것이다. 닿은 줄과 거쳐 온 뺀 줄들을 돌려준다.
  // 짝 하나하나가 품목과 받는 곳까지 비슷할 때만 따라간다. '같은 주문일 수 있음'은 받는 곳을 보지 않고도 붙어서,
  // 서울로 가는 주문과 짝이던 부산 주문을 전화로 취소해 뺐는데 그 짝을 따라가면, 다시 읽힌 취소 주문이 서울 주문의 자리로
  // 표시 없이 들어갔다 (12-14 다섯 번째 검증 뒤의 무작위 누르기에서 찾음).
  // 빈 주소와 주소록이 채운 주소를 다리 삼아 다른 곳으로 가는 주문의 자리로 건너가지 않게, 받는 곳을 엄하게 견준다 (12-14 일곱 번째 검증)
  const alike = (a, b) => maybeDroppedStrict(a, b, true) || maybeDroppedStrict(b, a, true);
  // 짝 따라가기는 표시 없이 자리를 잇게 하므로 받는 곳을 가장 엄하게 본다(firmSpot: 앞이나 뒤가 잘린 주소도 같은 곳으로 치지 않는다).
  // 호수 없이 잘려 읽힌 301호 주문과 '같은 주문일 수 있음'으로 짝이던 303호 주문을 취소로 뺐는데, 잘린 주소를 같은 곳으로 봐서
  // 다시 읽힌 303호 주문이 301호 주문의 자리를 표시 없이 이었다 (12-14 아홉 번째 검증에서 찾음).
  // 짝을 따라가지 못하면 아래 둘째 차례가 새 줄을 넣고 뺀 줄과 '뺀 주문과 비슷함'으로 막는다 (주문은 빠지지 않는다).
  const chainLike = (a, b) => (sameCustomer(a, b) || sameCustomer(b, a)) && likeItems(a.items, b.items) && firmSpot(a, b, true);
  const dupChain = (k) => {
    const seen = new Set([k]); const queue = [k];
    while (queue.length) {
      const a = queue.shift();
      for (const list of slots.values()) { const d = list.find((d) => sPaired(a, d) && chainLike(a, d)); if (d) return { d, chain: [...seen] }; }
      for (const b of keepers) if (!seen.has(b) && b.status === 'drop' && sPaired(a, b) && chainLike(a, b)) { seen.add(b); queue.push(b); }
    }
    return null;
  };
  // 첫째 차례: 살아 있는 손댄 줄(1)과 버려지는 줄의 자리(2)를 먼저 정한다. 뺀 줄과 처음 값이 같은 새 줄(3)은 둘째 차례로 미룬다.
  // 뺀 줄 쪽을 나중에 보는 것은, 버려지는 줄 가운데 이번에 자리를 이을 새 줄이 없는 줄이 남는지를 알고 나서 정하려는 것이다.
  const placed = new Set();
  const later = [];
  const loose = []; // 처음 값이 같은 옛 줄이 없는 새 줄
  const absorbed = new Map(); // 살아 있는 손댄 줄이 가져가서 넣지 않는 새 줄 → 가져간 손댄 줄
  for (const r of fresh) {
    const keep = take(r, (k) => k.status !== 'drop');
    if (keep) { absorbed.set(r, keep); continue; }
    const slot = (slots.get(r.orig) || []).shift();
    if (slot) { r.quiet = quietOf(slot); sit(r, slot, true); placed.add(r); continue; }
    const k = keepers.find((x) => !used.has(x) && x.orig === r.orig && x.status === 'drop' && x.seenSig === sig);
    if (k) { used.add(k); later.push([r, k]); continue; }
    loose.push(r);
  }
  //   처음 값이 같은 옛 줄이 없는 새 줄은, 이번에 버려지는 손대지 않은 줄 가운데 품목과 받는 곳이 비슷한 줄의 자리를 잇는다.
  //   AI가 같은 주문을 이번에는 다른 글자로 읽은 것이다('갈치 2'를 '갈치 2마리'로, '서울시'를 '서울특별시'로).
  //   전에는 처음 값이 똑같을 때만 자리를 이어서, 같은 주문 두 줄 가운데 하나를 빼고 남긴 주문이 다른 글자로 다시 읽히면
  //   겹쳐서 뺀 줄과 견줘져 '뺀 주문과 비슷함'이 붙었다. 안내대로 빼면 주문이 없어졌다 (12-14 여섯 번째 검증에서 찾음).
  //   처음 값이 같은 새 줄이 먼저 자리를 고르고(위), 남은 자리만 여기서 고른다.
  //   주소는 둘 다 있거나 둘 다 없을 때만 견준다. 빈 주소는 무엇과도 비슷하다고 봐서, 주소 없이 읽혔던 줄의 자리를 다른 주소로 다시 읽힌
  //   취소 주문이 이어받으면 그 자리와 겹쳐서 뺀 줄(취소한 주문의 줄)과 견주지 않고 나갔다 (이 고침을 무작위 누르기로 돌려 보다 찾음).
  //   이번 읽기의 다른 새 줄도 그 자리와 비슷하면 어느 새 줄이 그 주문인지 모른다. 자리를 잇지 않고 새 줄로 넣어 견주기에 맡긴다.
  //   같은 손님이 같은 품목을 같은 곳으로 두 번 주문하고 하나를 취소했을 때, 취소된 주문의 새 줄이 남은 주문의 자리를 가져가
  //   취소한 줄과의 견주기를 건너뛰었다 (같은 무작위 누르기에서 찾음).
  //   주소록이 채운 주소는 '주소 있음'으로 치지 않는다 (손님이 이번에 적은 곳이 아니다. alike가 받는 곳을 그렇게 본다. 12-14 일곱 번째 검증)
  //   이렇게 비슷해서 자리를 이은 새 줄은 그 자리의 '같은 주문일 수 있음' 짝(뺀 줄)을 이어받지 않는다(quiet 없음). 아래 3번에서 뺀 줄과 견줘
  //   비슷하면 '뺀 주문과 비슷함'으로 막는다. 비슷하다는 것만으로는 그 자리의 주문인지, 그 자리와 짝이던 다른 주문(취소해서 뺀 것)을
  //   다르게 읽은 것인지 모른다. 이어받으면 취소한 주문이 남은 주문의 자리를 차지하고 표시 없이 나갔다 (12-14 여덟 번째 검증에서 찾음).
  //   막아도 주문이 빠지지 않는다. 카드가 "같은 주문이 두 줄로 읽혀서 하나를 뺀 것이면 '새 주문이에요'"로 이끈다.
  //   자리는 그래도 잇는다(그 자리를 이을 새 줄이 있다는 것을 아래 둘째 차례가 알아야 한다).
  const slotLike = (r, d) => alike(r, d);
  for (const r of loose) {
    for (const list of slots.values()) {
      const i = list.findIndex((d) => slotLike(r, d) && !fresh.some((f) => f !== r && !absorbed.has(f) && slotLike(f, d)));
      if (i >= 0) { sit(r, list.splice(i, 1)[0], false); break; }
    }
    placed.add(r);
  }
  //   살아 있는 손댄 줄이 가져간 새 줄과 처음 값이 같은 손대지 않은 줄이, 위를 다 거친 뒤에도 자리를 이을 새 줄 없이 버려지면
  //   가져가지 않는다. 그 새 줄은 버려지는 줄의 자리를 잇고, 아래 3번에서 그 손댄 줄과 '같은 주문일 수 있음'으로 막혀 사장이 고른다.
  //   같은 품목을 두 곳으로 주문했는데 둘 다 주소 없이 읽혀 사장이 한 줄에만 주소를 채운 뒤 다시 읽히면, 주소를 채운 줄이 다른 주문의 새 줄을
  //   가져가고 다른 주문의 줄은 버려져 그 주문이 말없이 사라졌다 (12-14 여덟 번째 검증에서 찾음). 두 줄이던 것이 한 줄로 줄 때
  //   어느 쪽이 없어진 것인지 프로그램은 모른다. 둘 다 남기고 막는다.
  //   막는 짝은 아래에서 손댄 줄과 직접 적는다. 전에는 견주기(markOverlaps)에 맡겨서, 사장이 손댄 줄의 품목이나 주소를 손님 문자대로
  //   고쳐 두었으면 AI가 적은 새 줄과 비슷하지 않아 둘 다 표시 없이 나갔다 (12-14 아홉 번째 검증에서 찾음).
  //   여기서는 처음 값이 같은 자리만 잇는다. 비슷해서 잇는 자리는 아래 둘째 차례 뒤에 고른다.
  const freed = new Map(); // 흡수를 풀어 넣는 새 줄 → 그 새 줄을 가져갔던 손댄 줄
  const free = (r, d, same) => {
    freed.set(r, absorbed.get(r));
    absorbed.delete(r);
    r.quiet = same ? quietOf(d) : [];
    sit(r, d, same);
    placed.add(r);
  };
  for (const r of [...absorbed.keys()]) {
    const list = slots.get(r.orig);
    if (list && list.length) free(r, list.shift(), true);
  }
  // 둘째 차례: 뺀 줄을 그대로 다시 읽은 새 줄.
  //   그 뺀 줄이 남겨 둔 줄과 겹쳐서 뺀 것이고 남겨 둔 줄이 이번에 버려지면, 새 줄은 남겨 둔 줄의 자리를 이어받는다.
  //   AI가 이번에는 남겨 둔 줄이 아니라 뺀 줄과 같은 글자로 읽었을 뿐이다. 같은 주문이 세 줄로 읽혀 둘을 빼고 하나를 남긴 뒤
  //   다시 읽혔을 때, 전에는 새 줄을 넣지 않고 남겨 둔 줄은 버려서 주문이 빠졌다 (12-14 다섯 번째 검증 뒤의 무작위 누르기에서 찾음).
  //   짝으로 이어지지 않았는데 이번에 버려지는 줄 가운데 자리를 이을 새 줄이 없는 줄이 남았으면, 새 줄을 넣지 않고 넘기지 않는다.
  //   같은 주문이 품목 글자만 달리(칼치 2, 갈치 2) 짝 없이 두 줄로 읽혀 사장이 하나를 뺐는데, 다시 읽기에서 AI가 뺀 줄의 글자로만
  //   읽으면 뺀 줄이 새 줄을 가져가고 남겨 둔 줄은 버려져 주문이 말없이 사라졌다 (같은 무작위 누르기의 씨앗 384).
  //   뺀 줄이 겹쳐서 뺀 것인지 취소인지는 모르니, 새 줄을 넣고 그 뺀 줄과 '뺀 주문과 비슷함'으로 막아 사장이 고르게 한다.
  //   남은 줄이 없으면(남겨 둔 줄들이 모두 새 줄로 이어졌으면) 예전처럼 넣지 않는다.
  //   이 차례는 흡수를 풀 때 비슷한 자리를 고르기 전에 본다. 전에는 흡수를 푼 새 줄이 빈 주소를 다리 삼아(느슨한 견주기) 남겨 둔 줄의 자리를
  //   먼저 가져가서, 남은 자리가 없다고 보고 뺀 줄을 다시 읽은 새 줄을 넣지 않아 그 주문이 사라졌다 (12-14 아홉 번째 검증에서 찾음).
  const goneLike = new Map(); // 새 줄 → 막는 데 쓸 뺀 줄
  for (const [r, k] of later) {
    const hit = dupChain(k);
    if (hit) {
      const list = slots.get(hit.d.orig);
      list.splice(list.indexOf(hit.d), 1);
      r.quiet = quietOf(hit.d, hit.chain);
      sit(r, hit.d, false);
      placed.add(r);
    } else if ([...slots.values()].some((list) => list.length)) {
      goneLike.set(r, k);
      placed.add(r);
    }
  }
  //   처음 값이 같은 줄이 없어도, 자리를 이을 새 줄 없이 버려지는 줄 가운데 품목과 받는 곳이 비슷한 줄이 있으면 흡수를 푼다
  //   (그 줄을 AI가 이번에는 손댄 줄과 같은 글자로 읽은 것일 수 있다. '병어 2'로 읽혔던 다른 주문이 '병어 2마리'로 다시 읽혀
  //   같은 글자의 손댄 줄이 가져가면 그 주문이 사라졌다. 12-14 여덟 번째 검증의 무작위 누르기 씨앗 650).
  //   비슷해서 잇는 자리는 위처럼 짝(quiet)을 이어받지 않는다.
  //   여기서는 받는 곳을 느슨하게도 본다(한쪽 주소가 비어도 비슷하다). 엄하게 비슷한 줄을 먼저 찾고, 없으면 느슨하게 비슷한 줄을 찾는다.
  //   AI가 그 주문의 주소를 이번에는 놓쳐 손댄 줄과 같은 글자(주소 없음)가 되면, 엄하게만 봐서는 그 주문이 사라졌다 (같은 무작위 누르기의 씨앗 645).
  //   자리를 이을 새 줄이 없이 버려지는 줄이 있을 때만이라서, 잘못 보아도 줄이 하나 더 남아 막힐 뿐 빠지지는 않는다.
  const looseLike = (a, b) => maybeDropped(a, b) || maybeDropped(b, a);
  for (const r of [...absorbed.keys()]) {
    for (const like of [slotLike, looseLike]) {
      let d = null;
      for (const l of slots.values()) {
        const i = l.findIndex((x) => like(r, x));
        if (i >= 0) { d = l.splice(i, 1)[0]; break; }
      }
      if (d) { free(r, d, false); break; }
    }
  }
  // 버려지는 줄의 자리를 이은 새 줄은, 그 줄에 적혀 있던 짝도 이어받는다 (12-14 아홉 번째 검증에서 찾음).
  //   살아 있는 줄과의 짝   '이미 받아 둔 주문일 수 있음'으로 막는다. 같은 주문이 두 줄로 읽혀 막혀 있던 사이에 사장이 한 줄의 품목이나
  //                        주소를 손님 문자대로 고쳐 두면, 다시 읽힌 새 줄은 고친 줄과 글자가 달라 견주기(markOverlaps)에 걸리지 않았다.
  //                        두 줄이 표시 없이 둘 다 나갔다.
  //   뺀 줄과의 'd' 짝      '뺀 주문과 비슷함'으로 막는다 (그 줄이 취소한 주문을 다시 읽은 것일 수 있다던 짝이다. 다른 글자로 다시 읽혀도 잊지 않게).
  //   뺀 줄과의 's' 짝      위의 quiet가 맡는다 (처음 값이 같은 자리일 때만 이어받는다).
  // 처음 값이 같은 자리를 이었으면, 사람이 '다른 주문이에요'로 확인한 줄도 이어받는다 (같은 주문을 같게 다시 읽은 것이라 다시 묻지 않는다).
  // 비슷해서 이은 자리는 다른 주문일 수도 있어서 확인한 것은 이어받지 않는다(다시 견줘서 비슷하면 다시 묻는다).
  const dropped0 = new Set(old.filter((x) => !x.touched).map((x) => x.id)); // 이번에 버려지는 줄들
  const inherit = (r, { d, same }) => {
    if (same) {
      const no = new Set(d.rejected || []);
      for (const x of state.rows) if ((x.rejected || []).includes(d.id)) no.add(x.id);
      if (no.size) r.rejected = [...new Set([...(r.rejected || []), ...no])];
    }
    const partners = new Map();
    for (const p of pairsOf(d)) partners.set(p[0], p[1]);
    for (const x of state.rows) for (const p of x.pairs || []) if (p[0] === d.id && !partners.has(x.id)) partners.set(x.id, p[1]);
    for (const [id, kind] of partners) {
      if (dropped0.has(id) || (r.quiet || []).includes(id)) continue;
      const t = byId.get(id);
      if (!t) { if (kind === 'd' && !pairsOf(r).some((p) => p[0] === id)) r.pairs.push([id, 'd']); continue; } // 보관 기간이 지나 지워진 뺀 줄
      if (t.exported || (t.status === 'drop' && kind !== 'd')) continue;
      linkPair(r, t, kind);
    }
  };
  for (const r of fresh) {
    if (!placed.has(r)) continue; // 새 줄의 차례(번호)는 AI가 읽은 차례 그대로 둔다
    r.id = state.nextRowId++;
    r.readNo = readNo;
    r.open = true;
    r.seenSig = sig; // 이 줄이 어느 문자까지 보고 읽힌 것인지. 사람이 손댄 뒤에 새 문자가 오면 아래 4번에서 알린다.
    // 버려지는 줄의 자리를 이어받았으면 그 줄의 '같은 주문일 수 있음' 짝(뺀 줄)도 이어받는다. 버려지는 줄과 함께 짝이 사라지면,
    // 다음에 또 다시 읽힐 때 AI가 뺀 줄과 같은 글자로 읽은 새 줄이 남겨 둔 주문인지 알 수 없어 넣지 않게 되고 주문이 빠진다.
    // 뺀 줄과의 이 짝은 표시를 만들지 않는다. 그 뺀 줄을 되살리면 '이미 받아 둔 주문일 수 있음'이 돌아온다.
    for (const id of r.quiet || []) if (!pairsOf(r).some((p) => p[0] === id)) (r.pairs ||= []).push([id, 's']);
    if (slotOf.has(r)) inherit(r, slotOf.get(r));
    applyMemory(state, r);
    // 사람에게 처음 보인 값을 적어 둔다. 내보낼 때 견줘서 '사람이 고친 칸'을 센다.
    r.first = { items: r.items, name: r.name, phone: r.phone, address: r.address, shipDate: r.shipDate };
    added.push(r);
  }

  // 3. 새 줄이 이미 있는 다른 줄과 같은 주문일 수 있으면 빨간 표시를 붙인다. 말없이 지우지 않는다.
  //    붙여 넣은 글과 캡처에는 며칠 전에 이미 보낸 주문이 같이 들어 있기 쉬워서, 내보낸 줄을 넓게 견준다.
  markOverlaps(state, added, today, [], { wide: thread.pasted });
  //    둘째 차례에서 넣은 줄(뺀 줄을 그대로 다시 읽었는데 자리를 이을 줄이 남아 넣은 것)은 그 뺀 줄과 '뺀 주문과 비슷함'으로 막는다.
  //    위의 견주기도 대개 같은 짝을 적지만, 어떤 까닭으로 못 견줘도 이 줄이 표시 없이 나가지 않게 직접 적는다.
  for (const [r, k] of goneLike) linkPair(r, k, 'd');
  //    흡수를 풀어 넣은 새 줄은 그 새 줄을 가져갔던 손댄 줄과 '같은 주문일 수 있음'으로 막는다 (위의 '흡수를 푼다'. 12-14 아홉 번째 검증에서 찾음)
  for (const [r, k] of freed) linkPair(r, k, k.reborn ? 'd' : 's');

  //    사장이 이 손님의 지금 문자를 보면서 손으로 넣어 둔 줄이 있으면, 새로 읽힌 줄은 그 줄과 같은 주문일 수 있다.
  //    AI는 그 문자를 통째로 다시 읽기 때문이다. 품목을 다르게 적었으면(대하와 새우) 위의 견주기로는 걸리지 않아서,
  //    글자가 달라도 짝으로 적어 사람이 고르게 한다 (12-14 검증에서 찾음).
  //    손으로 넣었다가 이번 마감 안에 뺀 줄도 같이 본다. 사장이 뺀 주문(전화로 취소한 주문 같은 것)을 AI가 그 문자에서 다시 읽어 낸 것일 수 있다.
  //    그런 짝은 '뺀 주문과 비슷함'이 된다 (안 붙이면 뺀 주문이 표시 없이 나간다. 12-14 세 번째 검증에서 찾음).
  //    손으로 넣은 줄이 여럿이면 주소가 비슷한 줄과 짝짓는다. 두 곳으로 넣었다가 한 곳(부산)을 뺐을 때,
  //    다시 읽힌 부산 줄이 남은 서울 줄을 가리키면 '다른 주문이에요'를 눌러 취소된 주문이 나간다 (12-14 네 번째 검증에서 찾음).
  //    주소로 가리지 못하면(주소가 없거나 어느 것과도 비슷하지 않으면) 모두와 짝짓는다.
  //    버려지는 줄의 자리를 이어받은 새 줄은, 그 줄과 같은 주문일 수 있다던 뺀 손 줄과는 견주지 않는다 (위의 quiet).
  const hand = state.rows.filter((x) => x.source === 'manual' && !x.exported && x.threadKey === thread.key
    && sharesMsg(x.seenSig, sig) && (x.status !== 'drop' || !x.closedOn));
  for (const r of added) {
    const mine = hand.filter((x) => !(r.quiet || []).includes(x.id));
    const near = mine.filter((x) => likeAddr(x.address, r.address));
    for (const x of (near.length ? near : mine)) linkPair(r, x, x.status === 'drop' || x.reborn ? 'd' : 's');
  }

  //    같은 읽기에서 나온 줄끼리도 받는 곳까지 같으면 같은 주문을 두 번 읽은 것일 수 있다 (겹치게 나눠 올린 긴 캡처, 두 번 보낸 문자).
  markTwice(added, today);
  for (const r of added) delete r.quiet;

  // 4. 이 손님의 줄 가운데 이번 읽기에서 새로 나온 것이 아닌 줄에는, 그 줄이 본 문자보다 새 문자가 왔으면 '새 문자 있음'을 붙인다.
  //    예전 마감에서 넘어온 줄(맡아 둔 주문), 사람이 손대서 그대로 둔 줄, 문자를 보고 손으로 넣은 줄이 여기에 든다.
  //    새 문자가 취소나 변경일 수 있어서다. AI가 어떻게 읽었든 상관없이 붙인다.
  for (const x of state.rows) {
    if (x.exported || x.status === 'drop' || x.threadKey !== thread.key || x.seenSig === sig) continue;
    x.seenSig = sig;
    if (!x.marks.includes('new_msg')) x.marks.push('new_msg');
  }

  state.rows.push(...added);
  return added;
}

// 새 줄이 이미 있는 다른 줄과 같은 주문일 수 있으면 빨간 표시를 붙인다.
// 같은 읽기에서 함께 나온 줄끼리는 여기서 견주지 않는다 (한 손님이 주소 두 곳으로 같은 물건을 보내는 것은 흔하다).
// 그런 줄끼리는 받는 곳까지 같을 때만 아래의 markTwice가 따로 본다.
//   skip     견주지 않을 줄들 (이번 읽기로 바뀌어 없어질 줄)
//   wide     내보낸 줄을 어제와 오늘 것만이 아니라 보관 중인 것 전부와 견줄지 (붙여 넣은 글과 캡처에서 나온 줄)
//   dropped  이번 마감에서 사장이 뺀 줄과도 견줄지 (다시 읽어서 나온 줄일 때)
function markOverlaps(state, added, today, skip, { wide = false, dropped = true } = {}) {
  const others = state.rows.filter((x) => !x.exported && x.status !== 'drop' && !skip.includes(x));
  const sent = state.rows.filter((x) => x.exported && (wide || x.exportedOn >= addDays(today, -1)));
  if (wide) sent.push(...(state.sentOld || []));
  const gone = dropped ? state.rows.filter((x) => !x.exported && x.status === 'drop' && !x.closedOn && !skip.includes(x)) : [];
  for (const r of added) {
    // 받아 둔 줄과 같은 주문일 수 있다. 비슷한 줄을 하나만이 아니라 모두 짝으로 적는다 (하나를 빼도 나머지와의 겹침을 잊지 않게).
    // 뺐다가 되살린 줄과의 짝은 종류 'd'로 적는다. 그 줄을 다시 빼면 이 줄은 '뺀 주문과 비슷함'이 된다.
    for (const x of others) if (maybeSame(x, r, today)) linkPair(r, x, x.reborn ? 'd' : 's');
    // 이미 내보낸 주문과 번호나 주소가 같고 품목이 비슷하다 (문자는 어제와 오늘 내보낸 것과 견준다)
    if (!r.marks.includes('maybe_sent') && sent.some((x) => maybeSent(x, r))) r.marks.push('maybe_sent');
    // 사장이 뺀 주문과 비슷하다. 뺀 주문이 글자만 조금 달리 읽혀 표시 없이 되살아나지 않게 한다.
    // 버려지는 줄의 자리를 이어받은 새 줄은 그 줄과 겹쳐서 뺀 줄을 견주지 않는다 (applyRead의 quiet)
    // AI가 주소를 비워 읽어 주소록이 채운 줄은, 채우기 전의 주소(처음 읽힌 값)로도 견준다. 취소로 뺀 주문이 주소 없이 다시 읽혔는데
    // 주소록이 다른 주소(지난번 주소)를 먼저 채워서 견주기를 피해 가, 취소된 주문이 지난번 주소로 나갈 뻔했다 (12-14 여섯 번째 검증에서 찾음).
    const asRead = { ...r, address: String(r.orig || '').split('|')[1] || '' };
    for (const x of gone) if (!(r.quiet || []).includes(x.id) && (maybeDropped(x, r, today) || maybeDropped(x, asRead, today))) linkPair(r, x, 'd');
  }
}

// 같은 읽기에서 함께 나온 줄끼리: 받는 곳이 같고 품목이 비슷하면 같은 주문을 두 번 읽은 것일 수 있다.
// 뒤에 나온 줄에 앞 줄들을 짝으로 적는다 ('이미 받아 둔 주문일 수 있음'으로 마감을 막는다).
// 다른 겹침 표시가 이미 붙은 줄도 짝을 적는다. 다른 표시(이미 내보낸 주문, 뺀 주문과 비슷함)는 그 표시대로 사람이 지우고,
// 두 줄이 서로 같은 주문일 수 있다는 것은 따로 남아야 같은 주문이 두 번 나가지 않는다 (12-14 네 번째 검증에서 찾음).
function markTwice(added, today) {
  added.forEach((r, j) => {
    for (const x of added.slice(0, j)) if (maybeTwice(x, r, today)) linkPair(r, x, 's');
  });
}

// 줄 r이 줄 x와 같은 주문일 수 있다고 짝으로 적고 표시를 붙인다.
//   kind  's' 같은 주문을 두 번 읽었거나 넣었을 수 있음 / 'd' 사장이 뺀 주문을 다시 읽은 것일 수 있음
// 사람이 이미 다른 주문이라고 확인한 짝이거나, 어느 쪽으로든 이미 적힌 짝이면 다시 적지 않는다 (같은 짝을 두 번 묻지 않게).
// 상대가 이미 내보낸 줄이면 짝으로 적지 않고 '이미 내보낸 주문일 수 있음'만 붙인다 (내보낸 줄은 더 바뀌지 않는다).
// 표시는 여기서 바로 붙인다(번호가 없는 채점용 줄에서도 보이게). 가게 자료의 줄은 crossMarks가 짝을 보고 다시 맞춘다.
function linkPair(r, x, kind) {
  if (!x || x === r || (x.id && x.id === r.id)) return;
  if (x.exported) { if (!r.marks.includes('maybe_sent')) r.marks.push('maybe_sent'); return; }
  if (x.id) {
    if ((r.rejected || []).includes(x.id) || (x.rejected || []).includes(r.id)) return;
    if ((x.pairs || []).some((p) => p[0] === r.id)) return; // 상대 쪽에 이미 적혀 있다
    r.pairs = r.pairs || [];
    const had = r.pairs.find((p) => p[0] === x.id);
    if (had) { if (kind === 'd') had[1] = 'd'; } else r.pairs.push([x.id, kind]);
  }
  const mark = x.status !== 'drop' ? 'maybe_same' : (kind === 'd' ? 'maybe_dropped' : '');
  if (!mark) return;
  if (!r.marks.includes(mark)) r.marks.push(mark);
  if (mark === 'maybe_same' && !r.maybeOf) r.maybeOf = x.id || 0;
  if (mark === 'maybe_dropped' && !r.droppedOf) r.droppedOf = x.id || 0;
}

// 줄에 적힌 짝들 (짝 목록이 없는 줄은 빈 목록으로 시작한다)
function pairsOf(r) {
  if (!Array.isArray(r.pairs)) r.pairs = [];
  return r.pairs;
}

// 뺀 줄 x가 겹쳐서 뺀 줄인지: '같은 주문일 수 있음' 짝을 따라가(뺀 줄만 거쳐서) 같은 손님의 살아 있는 줄에 닿으면 그 줄을 돌려준다.
// 품목과 받는 곳까지 비슷한 짝만 따라간다 ('같은 주문일 수 있음'은 받는 곳을 보지 않고도 붙는다. 서울 주문과 짝이던 부산 주문을
// 취소로 뺐으면 겹쳐서 뺀 것이 아니다). 닿지 않으면 null. 취소로 뺀 것인지는 여기서도 넘겨짚지 않는다.
function overlapOfLive(state, x) {
  const byId = new Map(state.rows.map((y) => [y.id, y]));
  const seen = new Set([x.id]);
  const queue = [x];
  while (queue.length) {
    const a = queue.shift();
    const ids = [...pairsOf(a).filter((p) => p[1] === 's').map((p) => p[0]),
      ...state.rows.filter((y) => (y.pairs || []).some((p) => p[0] === a.id && p[1] === 's')).map((y) => y.id)];
    for (const id of ids) {
      const b = byId.get(id);
      if (!b || seen.has(id) || b.exported || b.threadKey !== x.threadKey) continue;
      // 받는 곳은 엄하게 견준다. 빈 주소를 다리 삼아 다른 곳으로 가는 살아 있는 줄에 닿으면, 넣는 줄이 그 줄과 '같은 주문일 수 있음'만 달고
      // '다른 주문이에요' 한 번에 취소한 주문과 함께 나갔다 (12-14 일곱 번째 검증에서 찾음)
      if (!maybeDroppedStrict(a, b, true) && !maybeDroppedStrict(b, a, true)) continue;
      if (b.status !== 'drop') return b;
      seen.add(id);
      queue.push(b);
    }
  }
  return null;
}

// 줄 r과 같은 주문일 수 있는, 지금 살아 있는 줄들 (화면의 '비슷한 주문 보기'와 '다른 주문이에요' 단추가 쓴다)
//   rowById  줄 번호 → 줄
export const twinsOf = (rowById, r) => (r.pairs || []).map((p) => rowById.get(p[0]))
  .filter((t) => t && t.status !== 'drop' && !t.exported);
// 줄 r이 다시 읽은 것일 수 있는 뺀 주문들의 번호 (빠져 있거나 보관 기간이 지나 지워진, 종류 'd'의 짝).
// 화면의 '뺀 주문 보기'와 '새 주문이에요' 단추가 쓴다. '새 주문이에요'는 화면이 보여 준 것들과의 짝만 바꾼다.
export const goneOf = (rowById, r) => (r.pairs || [])
  .filter((p) => p[1] === 'd' && (!rowById.get(p[0]) || rowById.get(p[0]).status === 'drop')).map((p) => p[0]);

// 읽기 결과가 어떤 줄이 되는지만 본다. 가게 자료는 건드리지 않는다.
// 진짜 AI의 답을 채점할 때 쓴다. 보낸 번호 채우기, 주소록 채우기, 겹친 주문 표시까지 끝난 줄을 정답과 견준다.
// (겹친 주문 표시까지 붙여야 '다시 보낸 문자가 주문으로 읽혔을 때 마감이 막히는지'를 진짜 AI의 답으로도 잴 수 있다)
export function rowsOfAnswer(state, thread, answer, now) {
  const today = dayOf(now);
  const rows = answer.orders.map((o) => {
    const r = rowFromAI(thread, o, today);
    applyMemory(state, r);
    return r;
  });
  // 이 손님의 마감 전 문자에서 지난번에 읽어 둔, 사람이 손대지 않은 줄은 이번 읽기로 바뀔 줄이라 견주지 않는다
  const replaced = state.rows.filter((r) => r.source === 'ai' && r.threadKey === thread.key && r.open && !r.exported && !r.touched);
  markOverlaps(state, rows, today, replaced, { wide: thread.pasted });
  markTwice(rows, today);
  return rows;
}

/* ---------- 단골 주소록 ---------- */

// 주소가 빈 줄: 이 손님에게 기억한 주소가 딱 하나면 채운다. 여러 개면 사람이 고르게 둔다.
function applyMemory(state, row) {
  if (clean(row.address) || !row.custKey) return;
  const list = state.book[row.custKey] || [];
  if (list.length === 1) { fillMemory(row, list[0]); return; }
  // 주소가 여럿이라 고르게 둘 때도, 기억한 이름이 모두 같으면 이름은 채워 둔다
  if (list.length > 1 && !clean(row.name)) {
    const names = [...new Set(list.map((e) => clean(e.name)).filter(Boolean))];
    if (names.length === 1) row.name = names[0];
  }
}

// 기억한 주소 하나를 줄에 채우고 '지난번 주소' 표시를 붙인다. 이름이 비어 있으면 그때의 이름도 채운다.
function fillMemory(row, e) {
  row.address = e.address;
  if (!clean(row.name)) row.name = e.name;
  // 전화번호가 없어서 보낸 번호로 채워 둔 줄이면, 그 주소로 지난번에 같이 나간 번호를 쓴다 (주소와 번호가 한 짝이다)
  if (isValidPhone(e.phone) && (!isValidPhone(row.phone) || row.marks.includes('phone_from_sender'))) {
    row.phone = e.phone;
    row.marks = row.marks.filter((m) => m !== 'phone_from_sender');
  }
  row.marks = row.marks.filter((m) => m !== 'addr_unclear');
  if (!row.marks.includes('addr_from_memory')) row.marks.push('addr_from_memory');
}

// 주소가 빈 줄에 보여 줄, 이 손님에게 기억한 주소들 (최근 것부터).
// 주소가 여럿이라 프로그램이 고르지 않은 줄, 줄을 읽은 뒤에 주소록이 채워진 줄에서 사람이 눌러 고른다.
// 주소가 있는 줄, 내보냈거나 뺀 줄에는 보여 주지 않는다.
export function memoryOf(state, row) {
  if (!row || row.exported || row.status === 'drop' || !row.custKey || clean(row.address)) return [];
  return state.book[row.custKey] || [];
}

// 기억한 주소 가운데 사람이 고른 것을 줄에 채운다. 주소록에 그 주소가 없거나 줄에 이미 주소가 있으면 아무것도 하지 않는다.
export function fillFromBook(state, id, address, now = Date.now()) {
  const squash = (a) => clean(a).replace(/\s/g, '');
  const want = squash(address);
  const row = rowById(state, id);
  const e = want && memoryOf(state, row).find((x) => squash(x.address) === want);
  if (!e) return false;
  fillMemory(row, e);
  row.touched = true; // 사람이 고른 줄이다. 다시 읽어도 바꾸지 않는다.
  recheckTwice(state, row, dayOf(now)); // 빈 주소를 채웠으니 같은 읽기의 줄과 다시 견준다
  crossMarks(state);
  return true;
}

// 내보낸 줄의 주소를 손님별로 기억한다 (최근 것부터, 많아야 3개)
function rememberAddresses(state, rows, today) {
  const squash = (a) => clean(a).replace(/\s/g, '');
  for (const r of rows) {
    if (!r.custKey || !clean(r.address)) continue;
    const entry = { name: clean(r.name), phone: formatPhone(r.phone), address: clean(r.address).replace(/\s+/g, ' '), date: today };
    const list = (state.book[r.custKey] || []).filter((e) => squash(e.address) !== squash(entry.address));
    list.unshift(entry);
    state.book[r.custKey] = list.slice(0, 3);
  }
}

/* ---------- 줄끼리 견줘야 아는 표시 ---------- */

// 줄마다 적힌 짝(pairs)을 보고 겹침 표시를 다시 맞춘다. 줄을 빼거나 되살리거나 내보낼 때마다 부른다.
//   짝이 살아 있다(오늘 보낼 줄, 맡아 둔 줄)              '이미 받아 둔 주문일 수 있음'
//   짝이 빠져 있고 종류가 'd'(뺀 주문을 다시 읽은 것일 수 있음)  '뺀 주문과 비슷함'
//   짝이 빠져 있고 종류가 's'                              표시 없음. 겹친 둘 가운데 하나를 뺀 것이라 남은 줄은 나간다.
//                                                          짝은 지우지 않는다. 뺀 줄을 되살리면 표시가 돌아온다 (12-14 세 번째 검증).
//   짝이 내보내졌다                                        '이미 내보낸 주문일 수 있음'으로 바꾸고 짝은 지운다
//   짝이 지워졌다(다시 읽혀 바뀜, 보관 기간 지남)           's'는 잊는다. 'd'는 '뺀 주문과 비슷함'을 남긴다.
//                                                          사람이 확인한 적이 없는 줄이다 (맡아 둔 주문이면 출고일에 표시 없이 나간다. 12-14 검증).
// 짝을 여럿 적어 두므로, 세 줄이 같은 주문일 때 한 줄을 빼도 남은 두 줄은 서로 짝으로 남는다 (12-14 네 번째 검증에서 찾음).
// 사람이 표시를 눌러 확인한 짝은 지워져 있어서(dismissMark) 표시가 돌아오지 않는다.
export function crossMarks(state) {
  const byId = new Map(state.rows.map((x) => [x.id, x]));
  for (const r of state.rows) {
    if (r.exported) continue;
    const same = [], gone = [], keep = [];
    let sent = false;
    for (const p of pairsOf(r)) {
      const t = byId.get(p[0]);
      if (t && t.exported) { sent = true; continue; }
      if (!t) { if (p[1] === 'd') { keep.push(p); gone.push(p[0]); } continue; }
      keep.push(p);
      if (t.status !== 'drop') same.push(t.id);
      else if (p[1] === 'd') gone.push(t.id);
    }
    r.pairs = keep;
    // 표시가 이미 있으면 그 자리를 지킨다 (표시의 순서가 바뀌지 않게). 새로 생긴 것만 뒤에 붙인다.
    const want = { maybe_same: same.length > 0, maybe_dropped: gone.length > 0, maybe_sent: sent || r.marks.includes('maybe_sent') };
    r.marks = r.marks.filter((m) => !(m in want) || want[m]);
    for (const m of Object.keys(want)) if (want[m] && !r.marks.includes(m)) r.marks.push(m);
    r.maybeOf = same[0] || 0;
    r.droppedOf = gone[0] || 0;
  }
  // 오늘 보낼 줄 가운데 전화번호와 주소가 똑같은 줄이 둘이면 둘 다 '중복 가능'
  const seen = new Map();
  for (const r of state.rows) {
    r.dup = false;
    if (r.status !== 'today' || r.exported) continue;
    const k = `${digitsOf(r.phone)}|${clean(r.address).replace(/\s/g, '')}`;
    if (k.length < 12) continue;
    if (seen.has(k)) { r.dup = true; seen.get(k).dup = true; } else seen.set(k, r);
  }
}

/* ---------- 사람이 하는 일 ---------- */

const rowById = (state, id) => state.rows.find((r) => r.id === id && !r.exported);

// 칸을 고친다. 고친 칸에 붙어 있던 '확인 필요' 표시는 거둔다 (사람이 보고 고쳤으므로).
const FIELD_MARKS = {
  address: ['addr_unclear', 'addr_from_old', 'addr_from_memory'],
  items: ['check_items'], name: ['check_name'], phone: ['check_phone', 'phone_from_sender'], shipDate: ['check_date'],
};
const FIELD_OKS = { address: ['addr_short'], phone: ['phone_invalid'] };
export function editRow(state, id, patch, now) {
  const r = rowById(state, id);
  if (!r) return false;
  for (const k of ['items', 'name', 'phone', 'address', 'shipDate']) {
    if (!(k in patch)) continue;
    r[k] = clean(patch[k]);
    r.marks = r.marks.filter((m) => !(FIELD_MARKS[k] || []).includes(m));
    // 칸의 모양이 이상해도 맞다고 확인해 둔 것은, 칸을 다시 고치면 처음부터 다시 본다
    r.ok = (r.ok || []).filter((m) => !(FIELD_OKS[k] || []).includes(m));
  }
  if ('boxes' in patch) r.boxes = Math.min(99, Math.max(1, parseInt(patch.boxes, 10) || 1));
  // 출고일을 지웠으면 '출고일 지정' 표시도 거둔다 (날짜가 없는데 표시만 남으면 헷갈린다)
  if ('shipDate' in patch && !r.shipDate) r.marks = r.marks.filter((m) => m !== 'ship_date');
  // 출고일을 바꾸면 그날까지 맡아 두거나, 오늘 것으로 되돌린다
  if ('shipDate' in patch && r.status !== 'drop') r.status = r.shipDate && r.shipDate > dayOf(now) ? 'hold' : 'today';
  r.touched = true;
  // 받는 곳이나 품목을 고쳤으면 같은 읽기의 줄과 다시 견준다 (빈 주소를 채우면 같은 주문 두 줄이 드러난다)
  // 뺀 줄과는 받는 곳, 품목, 번호를 고쳤을 때만 다시 견준다 (이름만 고쳤는데 다른 주문인 뺀 줄과 짝지어져 마감이 막혔다. 12-14 일곱 번째 검증)
  // 다른 읽기의 살아 있는 줄과는 품목, 번호, 주소, 출고일을 고쳤을 때 다시 견준다 (그 넷이 '같은 주문일 수 있음'을 가른다. recheckLive)
  if (['items', 'name', 'phone', 'address', 'shipDate'].some((k) => k in patch)) {
    recheckTwice(state, r, dayOf(now), ['items', 'phone', 'address'].some((k) => k in patch), ['items', 'phone', 'address', 'shipDate'].some((k) => k in patch));
  }
  crossMarks(state);
  return true;
}

// 같은 읽기에서 함께 나온 줄끼리는 받는 곳까지 같을 때만 같은 주문일 수 있다고 본다(markTwice). 한쪽 주소가 비어 있으면 견주지 않는다.
// 그래서 사람이 빈 주소를 채우거나 칸을 고친 뒤에 다시 견준다. 겹치게 나눠 올린 긴 캡처의 겹친 자리에서 한쪽만 주소가 잘려 읽히면,
// 빈칸을 채운 순간 같은 주문 두 줄이 표시 없이 나갈 수 있었다 (12-14 다섯 번째 검증에서 찾음).
// 이미 짝인 줄과 사람이 '다른 주문이에요'로 확인한 줄은 다시 적지 않는다 (linkPair).
function recheckTwice(state, r, today, dropToo = true, liveToo = dropToo) {
  if (dropToo) { recheckDropped(state, r); recheckSent(state, r, today); }
  if (liveToo) recheckLive(state, r, today);
  if (r.source !== 'ai' || !r.readNo || r.status === 'drop') return;
  for (const x of state.rows) {
    if (x === r || x.source !== 'ai' || x.readNo !== r.readNo || x.threadKey !== r.threadKey || x.exported || x.status === 'drop') continue;
    if ((r.pairs || []).some((p) => p[0] === x.id) || (x.pairs || []).some((p) => p[0] === r.id)) continue;
    if (maybeTwice(x, r, today)) linkPair(r, x, x.reborn ? 'd' : 's');
  }
}

// 사람이 품목, 번호, 주소를 고친 뒤에는 다른 읽기의 살아 있는 줄과도 다시 견준다 ('이미 받아 둔 주문일 수 있음').
// 새 줄을 넣을 때와 같은 규칙(maybeSame: 손님, 출고일, 품목)이다. 같은 읽기의 줄은 위의 받는 곳까지 보는 규칙으로 따로 견준다.
// 한 주문이 '생선 3'으로 읽혀 사장이 '고등어 3'으로 고쳐 두었는데, 새 문자로 다시 읽혀 나온 '생선 3' 새 줄을 사장이 또 '고등어 3'으로 고치면
// 두 줄이 같아졌는데도 표시 없이 둘 다 나갔다 (12-14 아홉 번째 검증에서 찾음).
// 이미 짝인 줄과 사람이 '다른 주문이에요'로 확인한 줄은 다시 적지 않는다 (linkPair).
function recheckLive(state, r, today) {
  if (r.status === 'drop' || r.exported) return;
  for (const x of state.rows) {
    if (x === r || x.exported || x.status === 'drop') continue;
    if (x.source === 'ai' && r.source === 'ai' && x.readNo && x.readNo === r.readNo && x.threadKey === r.threadKey) continue;
    if ((r.pairs || []).some((p) => p[0] === x.id) || (x.pairs || []).some((p) => p[0] === r.id)) continue;
    if (maybeSame(x, r, today)) linkPair(r, x, x.reborn ? 'd' : 's');
  }
}

// 사람이 줄을 고치거나 지난번 주소를 채운 뒤에는 이번 마감에서 뺀 줄과도 다시 견준다 ('뺀 주문과 비슷함').
// 취소로 뺀 주문이 다시 읽힌 줄을 손님 문자대로 고쳤더니 뺀 주문과 같아졌는데 표시가 없어 그대로 나갈 뻔했다 (12-14 여섯 번째 검증에서 찾음).
// 이미 짝인 줄(겹쳐서 뺀 줄과의 짝도 여기에 든다)과 사람이 '다른 주문이에요'로 확인한 줄은 다시 적지 않는다.
// 받는 곳은 새로 읽힌 줄을 견줄 때처럼 막는 쪽으로 견준다(maybeDropped. 빈 주소는 어느 주소와도 비슷하다). 이 줄의 주소가 주소록에서
// 채운 것이면 채우기 전의 주소(처음 읽힌 값)로도 견준다. 일곱 번째 검증 뒤에는 엄하게 견줬는데, 같은 주문이 주소 없는 줄과 주소 있는 줄로
// 읽혀 주소 없는 줄을 취소로 뺀 뒤 남은 줄의 품목을 문자대로 고치면 막지 않아 취소한 주문이 나갔다 (12-14 여덟 번째 검증에서 찾음).
// 일곱 번째 검증이 문제 삼은 것(이름만 고쳐도 다른 곳으로 가는 뺀 주문과 짝지어져 '빼 주세요'가 나옴)은 이제 품목, 번호, 주소를 고쳤을 때만
// 다시 견주고(editRow), 카드가 받는 곳이 같은지 모른다고 적고 같은 주문인지 먼저 보라고 해서 막아도 주문이 빠지지 않는다.
function recheckDropped(state, r) {
  if (r.status === 'drop' || r.exported) return;
  const asRead = { ...r, address: String(r.orig || '').split('|')[1] || '' };
  for (const x of state.rows) {
    if (x === r || x.status !== 'drop' || x.exported || x.closedOn) continue;
    if ((r.pairs || []).some((p) => p[0] === x.id) || (x.pairs || []).some((p) => p[0] === r.id)) continue;
    if (maybeDropped(x, r) || (r.marks.includes('addr_from_memory') && maybeDropped(x, asRead))) linkPair(r, x, 'd');
  }
}

// 사람이 줄을 고치거나 빈칸을 채운 뒤에는 이미 내보낸 줄과도 다시 견준다 ('이미 내보낸 주문일 수 있음').
// 같은 주문이 주소 있는 줄과 빈 줄로 읽혀(한쪽만 주소가 있어 같은 읽기의 두 줄로 견주지 않는다) 빈 줄을 보류하고 마감한 뒤,
// 빈 줄을 같은 주소로 채우면 같은 주문이 표시 없이 한 번 더 나갔다 (12-14 여덟 번째 검증에서 찾음).
// 견주는 범위는 읽을 때와 같다: 문자는 어제와 오늘 내보낸 줄, 붙여 넣은 글과 캡처는 보관 중인 내보낸 줄 전부.
// 사람이 '새 주문이에요'로 확인한 내보낸 줄과는 다시 견주지 않는다 (sentOk).
function recheckSent(state, r, today) {
  if (r.status === 'drop' || r.exported || r.marks.includes('maybe_sent')) return;
  const wide = /^[ps]/.test(String(r.threadKey || ''));
  const sent = state.rows.filter((x) => x.exported && (wide || x.exportedOn >= addDays(today, -1)));
  if (wide) sent.push(...(state.sentOld || []));
  if (sent.some((x) => !(r.sentOk || []).includes(x.id) && maybeSent(x, r))) r.marks.push('maybe_sent');
}

// 보류: 이번 마감에서 빼고 맡아 둔다. 날짜를 주면 그날, 안 주면 다음 마감에 다시 나온다.
// 뺀 줄은 보류하지 않는다. 되살리기만 뺀 줄을 되살린다 (다른 기기에서 뺀 줄에 옛 화면의 '보류'를 누르면,
// 뺀 주문이 되살리기의 견주기 없이 맡아 둔 주문이 되어 다음 마감에 나갔다. 12-14 다섯 번째 검증에서 찾음).
export function holdRow(state, id, date) {
  const r = rowById(state, id);
  if (!r || r.status === 'drop') return false;
  r.status = 'hold';
  r.shipDate = clean(date);
  r.touched = true;
  crossMarks(state);
  return true;
}

// 빼기: 주문이 아니거나 취소된 줄. 지우지 않고 뺀 상태로 둔다 (같은 문자를 다시 읽어도 되살아나지 않게).
export function dropRow(state, id) {
  const r = rowById(state, id);
  if (!r) return false;
  r.status = 'drop';
  r.touched = true;
  crossMarks(state);
  return true;
}

// 줄 하나를 빼면 그 줄과 '같은 주문일 수 있음'으로 막혀 있던 살아 있는 줄의 표시가 풀린다 (남은 줄은 겹쳐서 뺀 뒤 남긴 줄일 수 있어서다).
// 그런데 취소라서 뺀 것이면, 같은 주문의 남은 줄이 표시 없이 나간다. 프로그램은 뺀 까닭을 넘겨짚지 않으므로(겹쳐서 뺀 것이면 남긴 줄이 맞다)
// 빼기를 누른 바로 뒤에 화면이 그 줄로 데려가 알린다. 여기서는 빼기 전에 막혀 있던 짝을 고르고, 빼고 나서 표시가 풀린 줄만 돌려준다.
// (한 주문이 세 줄로 읽혀 취소로 두 줄을 빼면, 셋째 줄이 표시 없이 나가는 것을 무작위 누르기에서 봤다. 12-14 아홉 번째 검증을 반영하며 찾음)
//   before  빼기 전에 twinsHeldBy로 고른 줄들
export function twinsHeldBy(state, id) {
  return state.rows.filter((x) => x.id !== id && !x.exported && x.status !== 'drop' && x.marks.includes('maybe_same')
    && (x.pairs || []).some((p) => p[0] === id && p[1] === 's'));
}
export const twinsFreed = (before) => before.filter((x) => x.status !== 'drop' && !x.marks.includes('maybe_same'));

// 표시를 눌러 지운다 (확인했다는 뜻)
// 칸의 모양을 보고 프로그램이 붙이는 표시(주소가 짧다, 전화번호 모양이 다르다)는 줄에 적힌 표시가 아니라서,
// '이대로 맞다'고 확인한 것을 줄에 적어 둔다. 빈칸은 확인으로 넘어갈 수 없다.
//   shown  '다른 주문이에요'에서 화면이 보여 준 비슷한 줄들의 번호, '새 주문이에요'에서 화면이 보여 준 뺀 주문들의 번호
//          (없으면 지금 그 표시를 만드는 짝 모두)
export function dismissMark(state, id, mark, shown) {
  const r = rowById(state, id);
  if (r && CONFIRMABLE.includes(mark) && flagsOf(r).includes(mark)) {
    const was = r.ok || [];
    r.ok = [...was, mark];
    // 확인해도 표시가 남는 경우(전화번호가 아예 비었다)는 확인으로 치지 않는다
    if (flagsOf(r).includes(mark)) { r.ok = was; return false; }
    r.touched = true;
    return true;
  }
  if (!r || !r.marks.includes(mark)) return false;
  if (mark === 'maybe_same' || mark === 'maybe_dropped') {
    // 사람이 확인한 짝을 지운다. 상대 줄을 뺐다 되살리거나 이 줄을 다시 견줘도 그 짝으로는 표시가 돌아오지 않는다.
    //   '다른 주문이에요'(maybe_same)  지금 살아 있는 짝들. 화면이 보여 준 짝(shown)이 실려 오면 그 짝만 지운다
    //                                  (화면을 연 뒤에 다른 짝이 되살아났으면 그 짝은 사람이 본 적이 없다).
    //   '새 주문이에요'(maybe_dropped)  빠져 있거나 지워진, 종류 'd'의 짝들
    // 다른 종류의 짝은 남긴다. 전에는 한 표시를 지우면 짝을 모두 잊어서, 남은 겹침이 표시 없이 나갔다 (12-14 네 번째 검증에서 찾음).
    const byId = new Map(state.rows.map((x) => [x.id, x]));
    const hit = (p) => {
      const t = byId.get(p[0]);
      if (mark === 'maybe_same') return !!t && t.status !== 'drop' && !t.exported && (!shown || shown.includes(t.id));
      // '새 주문이에요'도 화면이 보여 준 뺀 주문(shown)이 실려 오면 그것들과의 짝만 바꾼다 (12-14 다섯 번째 검증에서 찾음)
      return p[1] === 'd' && (!t || t.status === 'drop') && (!shown || shown.includes(p[0]));
    };
    const done = pairsOf(r).filter(hit).map((p) => p[0]);
    if (!done.length) return false;
    if (mark === 'maybe_same') {
      r.pairs = r.pairs.filter((p) => !hit(p));
      r.rejected = [...new Set([...(r.rejected || []), ...done])];
      // 상대 쪽에 적힌 같은 짝도 지운다 (둘이 다른 주문이라는 확인은 양쪽에 같다)
      for (const id of done) { const t = byId.get(id); if (t && t.pairs) t.pairs = t.pairs.filter((p) => p[0] !== r.id); }
    } else {
      // '새 주문이에요'는 "뺀 주문이 되살아난 것이 아니다"라는 확인이다. 두 줄이 다른 주문이라는 확인은 아니다.
      // 그래서 짝을 지우지 않고 종류만 's'로 바꾼다. 뺀 줄이 빠져 있는 동안은 표시가 없고, 뺀 줄을 되살리면
      // 두 줄이 같은 주문일 수 있다고 다시 막는다 (전에는 짝을 지워서, 처음 줄을 되살리면 같은 주문이 표시 없이 두 번 나갔다.
      // 12-14 다섯 번째 검증에서 찾음). 지워진 줄과의 짝은 's'가 되면서 잊힌다.
      for (const p of r.pairs) if (hit(p)) p[1] = 's';
    }
    r.touched = true;
    crossMarks(state);
    return true;
  }
  // '이미 내보낸 주문일 수 있음'을 확인했으면 그때 비슷했던 내보낸 줄을 적어 둔다. 줄을 고친 뒤 다시 견줄 때(recheckSent) 다시 묻지 않는다
  // 그제보다 앞서 내보낸 줄(sentOld, 붙여 넣은 글과 캡처의 줄만 견준다)도 적는다 (12-14 아홉 번째 검증에서 찾음)
  if (mark === 'maybe_sent') {
    const hit = [...state.rows.filter((x) => x.exported), ...(state.sentOld || [])].filter((x) => x.id && maybeSent(x, r)).map((x) => x.id);
    r.sentOk = [...new Set([...(r.sentOk || []), ...hit])];
  }
  r.marks = r.marks.filter((m) => m !== mark);
  r.touched = true;
  return true;
}

// 되살리기: 뺀 줄이나 보류한 줄을 다시 보낼 줄로 돌린다. 잘못 눌렀을 때 주문이 빠지지 않게 하는 길이다.
// 출고일이 뒤로 잡혀 있으면 그날까지 맡아 둔다.
export function restoreRow(state, id, now) {
  const r = rowById(state, id);
  if (!r || (r.status !== 'drop' && r.status !== 'hold')) return false;
  const wasDrop = r.status === 'drop';
  r.status = r.shipDate && r.shipDate > dayOf(now) ? 'hold' : 'today';
  r.closedOn = '';
  r.touched = true;
  // 뺐다가 되살린 줄은 취소했을 수 있는 주문이다. 앞으로 이 줄과 짝이 되는 줄은 종류 'd'로 적어서,
  // 이 줄을 다시 빼면 그 줄에 '뺀 주문과 비슷함'이 붙는다 (되살렸다 다시 빼는 사이에 다시 읽혀도. 12-14 네 번째 검증에서 찾음).
  if (wasDrop) r.reborn = true;
  crossMarks(state);
  // 겹친다던 줄을 빼면 상대 줄의 표시가 거둬진다. 그 줄을 되살리면 둘 다 표시 없이 남아 같은 주문이 두 번 나갈 수 있다.
  // 그래서 뺐던 줄을 되살릴 때는 살아 있는 줄과 다시 견줘서, 아직 어느 쪽에도 짝으로 적히지 않은 비슷한 줄을 짝으로 적는다.
  // 사람이 '다른 주문이에요'로 확인한 짝은 다시 적지 않는다 (linkPair).
  if (wasDrop) {
    const today = dayOf(now);
    const linked = (x) => (r.pairs || []).some((p) => p[0] === x.id) || (x.pairs || []).some((p) => p[0] === r.id);
    // 같은 읽기에서 함께 나온 줄과는 그 줄들을 만들 때와 같은 규칙(받는 곳까지 같은지)으로 견준다
    const like = (x) => (x.source === 'ai' && r.source === 'ai' && x.readNo && x.readNo === r.readNo && x.threadKey === r.threadKey
      ? maybeTwice(x, r, today) : maybeSame(x, r, today));
    for (const x of state.rows) {
      if (x !== r && !x.exported && x.status !== 'drop' && !linked(x) && like(x)) linkPair(r, x, x.reborn ? 'd' : 's');
    }
    // 비슷한 받아 둔 줄이 없으면 어제와 오늘 내보낸 줄과 견준다
    if (!r.marks.includes('maybe_same') && !r.marks.includes('maybe_sent')
      && state.rows.some((x) => x.exported && x.exportedOn >= addDays(today, -1) && maybeSent(x, r))) r.marks.push('maybe_sent');
    crossMarks(state);
  }
  return true;
}

// 넘기기: AI가 읽지 못했거나 아직 읽지 않은 손님의 문자를 사장이 직접 보고 넘긴다. 주문이 있으면 사장이 손으로 넣는다.
// 읽지 못한 문자가 남아 있으면 마감이 막히는데, AI가 계속 거절하는 문자 하나나 AI가 멈춘 날 때문에 영영 막히지 않게 하는 길이다.
// 지금 와 있는 문자까지만 넘긴다. 그 뒤에 새 문자가 오면 다시 읽는다. 이미 읽힌 손님은 넘길 것이 없다.
//   shown  화면이 보여 준 것의 이름표(shownTag). 주면, 누른 순간의 것과 다를 때 넘기지 않고 'changed'를 돌려준다.
//          (화면을 연 뒤에 온 문자는 사람이 보지 않은 문자다. 그것까지 넘기면 그 문자의 주문이 빠진다)
export function skipThread(state, key, now, shown) {
  const thread = threadsOf(state).find((t) => t.key === key);
  const sig = thread ? sigOf(thread) : '';
  const last = state.reads[key];
  if (!sig || (last && last.sig === sig && !last.failed)) return false;
  if (shown !== undefined && shown !== shownTag(state, thread)) return 'changed';
  state.reads[key] = withCarry({ sig, failed: '', summary: '사람이 직접 확인함', attention: '', at: now }, last, true);
  // 이 손님의 줄 가운데 지금 문자를 다 보지 않고 만들어진 줄에 표시를 붙인다 (12-14 검증에서 찾음).
  // AI가 읽었다면 그 줄은 새로 읽혀 바뀌거나 '새 문자 있음'이 붙었을 것이다. 넘기면 AI가 읽지 않으므로 여기서 붙인다.
  //   AI가 읽어 둔 채 사람이 손대지 않은 줄: 새 문자가 취소나 변경이면 틀린 줄이다. 빨간 '새 문자 확인 필요'로 마감을 막는다.
  //   사람이 손댄 줄, 맡아 둔 줄, 손으로 넣은 줄: AI가 읽었을 때와 똑같이 노란 '새 문자 있음'을 붙인다.
  for (const x of state.rows) {
    if (x.exported || x.status === 'drop' || x.threadKey !== key || x.seenSig === sig) continue;
    x.seenSig = sig;
    const mark = x.source === 'ai' && x.open && !x.touched ? 'new_unread' : 'new_msg';
    if (!x.marks.includes(mark)) x.marks.push(mark);
  }
  return true;
}

// 넘긴 뒤에 사람이 확인해야 하는 줄들: 그 손님의 줄 가운데 '새 문자 확인 필요'가 붙은 것
export const unreadRowsOf = (state, key) => state.rows.filter((r) => !r.exported && r.status !== 'drop' && r.threadKey === key && r.marks.includes('new_unread'));

// 봤어요: AI가 '사장이 꼭 봐야 한다'고 적어 둔 내용을 사람이 봤다고 누르면 그 알림만 거둔다.
// 읽은 기록은 그대로라 다시 읽을 손님이 되지 않는다. 그 손님의 새 문자가 오면 새로 읽으면서 알림도 새로 정해진다.
// 문자는 건드리지 않는다. 원문은 문자함에 그대로 남는다.
//   shown  화면이 보여 준 것의 이름표(shownTag). 주면, 누른 순간의 것과 다를 때(그사이 새 문자가 왔거나 알림이 바뀌었으면)
//          거두지 않고 'changed'를 돌려준다.
export function seenThread(state, key, shown) {
  const last = state.reads[key];
  // 거둘 알림: 읽은 결과에 적힌 것과, 지난 문자에서 이어 온 것(carry). 읽기가 실패 중이어도 이어 온 알림은 거둘 수 있다.
  if (!last || !((!last.failed && last.attention) || last.carry)) return false;
  if (shown !== undefined) {
    const thread = threadsOf(state).find((t) => t.key === key);
    if (!thread || shown !== shownTag(state, thread)) return 'changed';
  }
  if (!last.failed) last.attention = '';
  delete last.carry;
  return true;
}

// 다시 읽기: 이미 읽은 손님의 문자를 한 번 더 읽게 한다 (AI가 주문을 놓친 것 같을 때 사장이 누른다)
export function rereadThread(state, key, now) {
  const thread = threadsOf(state).find((t) => t.key === key);
  const sig = thread ? sigOf(thread) : '';
  if (!sig) return false;
  state.reads[key] = withCarry({ sig, failed: '다시 읽을 차례예요.', summary: '', attention: heldOf(state.reads[key], sig), at: now }, state.reads[key]);
  return true;
}

// 손으로 주문을 넣는다 (카카오톡 주문을 붙여 넣거나 직접 적는 경우. 캡처 읽기는 4단계에서 붙인다)
//   fields.threadKey  어느 손님의 문자를 보고 넣는 주문인지 (주면 그 손님의 문자와 이어 둔다)
//   fields.seen       넣는 화면이 보여 준 문자의 이름표(sigOf). 주면 그 문자까지만 보고 넣은 줄로 적는다.
//                     화면을 연 뒤에 온 문자는 사람이 보지 않은 문자다. 그것까지 본 것으로 적으면 그 손님을 AI에게 묻지 않고,
//                     줄에 '새 문자 있음'도 붙지 않는다 (12-14 검증에서 찾음). 안 주면 지금 와 있는 문자를 다 본 것으로 친다.
//   fields.wasOpen    넣는 화면이 그 문자를 '아직 읽지 않았거나 읽지 못한 문자'로 보여 줬는지
//   fields.readAt     넣는 화면을 열 때의 읽기 번호 (그 뒤에 AI가 읽어 만든 줄과 견주는 데 쓴다)
export function addRow(state, fields, now) {
  const today = dayOf(now);
  const r = newRow({ id: state.nextRowId++, source: 'manual', touched: true });
  const thread = fields.threadKey ? threadsOf(state).find((t) => t.key === fields.threadKey) : null;
  let late = false; // 넣는 화면에 없던 새 문자가 그사이 와서 이미 읽혔는지
  if (thread) {
    r.threadKey = thread.key;
    r.custKey = isValidPhone(thread.phone) ? digitsOf(thread.phone) : '';
    // 지금 와 있는 문자까지는 사람이 보고 넣은 것이다. 그 뒤에 새 문자가 오면 '이 손님의 새 문자 있음'이 붙는다.
    const sigNow = sigOf(thread);
    r.seenSig = sigNow;
    if (fields.seen !== undefined && fields.seen !== r.seenSig) {
      // 화면이 보여 준 문자 가운데 아직 마감 전인 것만 남긴다 (지금 문자의 순서대로)
      const shown = new Set(String(fields.seen).split(','));
      r.seenSig = r.seenSig.split(',').filter((id) => id && shown.has(id)).join(',');
    }
    // 화면에 없던 새 문자가 이미 읽혔거나 넘겨졌으면(다시 읽을 손님이 아니면) 이 줄에 '새 문자 있음'을 붙여 줄 다음 읽기가 없다.
    // 그 문자가 취소나 변경일 수 있으므로 아래에서 지금 붙인다 (12-14 세 번째 검증에서 찾음).
    late = r.seenSig !== sigNow && !pendingThreads(state).some((t) => t.key === thread.key);
    if (late) r.seenSig = sigNow;
  }
  for (const k of ['items', 'name', 'address', 'shipDate']) r[k] = clean(fields[k]);
  r.phone = formatPhone(fields.phone);
  r.boxes = Math.min(99, Math.max(1, parseInt(fields.boxes, 10) || 1));
  if (r.shipDate && r.shipDate > today) r.status = 'hold';
  // 손으로 넣은 줄도 받아 둔 주문이나 내보낸 주문과 겹치는지 본다
  // 붙여 넣은 글이나 캡처를 보면서 넣은 줄은, AI가 읽은 줄과 똑같이 보관 중인 내보낸 줄 전부와 견준다
  // (그런 글에는 며칠 전에 이미 보낸 주문이 같이 들어 있기 쉽다. 12-14 검증에서 찾음). 그 밖에는 어제와 오늘 내보낸 것만 본다.
  const wide = !!(thread && thread.pasted);
  const sent = state.rows.filter((x) => x.exported && (wide || x.exportedOn >= addDays(today, -1)));
  if (wide) sent.push(...(state.sentOld || []));
  for (const x of state.rows) if (!x.exported && x.status !== 'drop' && maybeSame(x, r, today)) linkPair(r, x, x.reborn ? 'd' : 's');
  if (!r.marks.includes('maybe_sent') && sent.some((x) => maybeSent(x, r))) r.marks.push('maybe_sent');
  // 넣는 화면을 연 뒤에 AI가 이 손님의 문자를 읽어 줄을 만든 경우 (예약 실행이 먼저 읽었거나, 다른 기기에서 '다시 읽기'를 눌렀다).
  // 사장은 그 줄을 보지 못하고 적었으니 같은 주문일 수 있다. 품목을 다르게 적어(새우와 대하) 위에서 걸리지 않았어도 짝으로 적는다.
  // 그 줄이 이미 내보내졌으면 '이미 내보낸 주문일 수 있음'을 붙인다 (다른 기기가 그사이 파일까지 만든 경우. 12-14 네 번째 검증에서 찾음).
  //   fields.readAt  넣는 화면을 열 때의 읽기 번호(state.readNo). 이보다 뒤의 읽기에서 나온 줄이 화면을 연 뒤에 생긴 줄이다.
  //   readAt이 없으면(화면이 싣지 않은 요청), 화면이 이 문자를 '읽지 않은 문자'로 보여 줬거나(wasOpen) 그사이 새 문자가 와서 읽힌 경우(late)에
  //   화면이 보여 준 문자에서 읽힌 줄과 견준다.
  if (thread) {
    const readAt = fields.readAt === undefined || fields.readAt === '' ? NaN : Number(fields.readAt);
    const shownSig = fields.seen !== undefined ? String(fields.seen) : r.seenSig;
    const pending = pendingThreads(state).some((t) => t.key === thread.key);
    const after = Number.isFinite(readAt) ? (x) => x.readNo > readAt
      : ((fields.wasOpen || late) && !pending ? (x) => (x.open || x.exported) && sharesMsg(x.seenSig, shownSig) : null);
    if (after) {
      // 그사이 빠진 줄과도 짝을 적는다. 사장은 그 줄을 보지 못하고 적었으니, 그 줄이 나중에 되살아나면 같은 주문일 수 있다
      // (전에는 살아 있는 줄과만 적어서, 겹친 줄 하나를 뺀 채 저장한 뒤 그 줄을 되살리면 두 번 나갔다. 12-14 다섯 번째 검증에서 찾음).
      // 빠진 줄과는 'd'로 적는다. 그 줄이 취소된 주문이면 손으로 넣은 줄이 그 주문을 다시 넣은 것일 수 있다 ('뺀 주문과 비슷함').
      // 겹친 줄이라서 뺀 것인지 취소라서 뺀 것인지는 프로그램이 알 수 없어서 막는 쪽으로 적는다.
      // 다만 살아 있는 같은 주문과 '같은 주문일 수 있음' 짝으로 이어진 뺀 줄은 겹쳐서 뺀 것이다. 그 줄과는 's'로 적는다.
      // 'd'로 적으면, 사장이 안내대로 손 줄과 겹친 살아 있는 AI 줄을 뺀 뒤 손 줄에 '뺀 주문과 비슷함'만 남아
      // 그 안내대로 빼면 주문이 없어졌다 (12-14 여섯 번째 검증에서 찾음). 's'로 적어 두면 그 줄을 되살릴 때 다시 막힌다.
      for (const x of state.rows) {
        if (x.source !== 'ai' || x.threadKey !== thread.key || !after(x)) continue;
        if (x.status === 'drop' && x.closedOn) continue; // 지난 마감 전에 뺀 줄은 그때 정리된 것이다
        linkPair(r, x, x.status === 'drop' ? (overlapOfLive(state, x) ? 's' : 'd') : x.reborn ? 'd' : 's');
      }
    }
  }
  if (late) r.marks.push('new_msg');
  state.rows.push(r);
  crossMarks(state);
  return r;
}

/* ---------- 출고일이 된 주문 올리기 ---------- */

// 맡아 둔 주문 가운데 출고일이 된 것을 오늘 보낼 주문으로 올린다. 올린 줄들을 돌려준다.
export function raiseDue(state, now) {
  const today = dayOf(now);
  const due = state.rows.filter((r) => r.status === 'hold' && !r.exported && r.shipDate && r.shipDate <= today);
  for (const r of due) { r.status = 'today'; if (!r.marks.includes('held_due')) r.marks.push('held_due'); }
  if (due.length) crossMarks(state);
  return due;
}

/* ---------- 마감: 내보내기 ---------- */

// 오늘 보낼 줄을 대한통운 접수 표로 내보내고 마감한다.
// 사람이 '변환'을 눌렀을 때만 부른다. 사람이 보고 누르기 전에는 파일이 나가지 않는다.
//
// 내보내지 않는 경우 (ok: false, reason에 이유)
//   raised  출고일이 된 주문이 방금 올라왔다. 사람이 아직 못 본 줄이니 확인한 뒤 다시 누르게 한다.
//   failed  읽지 못한 대화가 남아 있다.
//   unread  아직 안 읽은 새 문자가 있다. 그대로 마감하면 그 문자의 주문이 빠진다.
//   blank   빈칸이 있는 줄이 있다.
//   maybe   같은 주문일 수 있다는 표시나 조각 순서 확인 표시가 남아 있다.
//   red     그 밖의 빨간 확인 표시가 남아 있다 (가게 설정 strictMarks가 켜져 있을 때만 막는다).
export function closeOut(state, now) {
  const today = dayOf(now);
  const raised = raiseDue(state, now);
  if (raised.length) return { ok: false, reason: 'raised', rows: raised };
  const { failed, unread } = pendingSplit(state);
  if (failed.length) return { ok: false, reason: 'failed', threads: failed.map((t) => t.key) };
  if (unread.length) return { ok: false, reason: 'unread', threads: unread.map((t) => t.key) };
  crossMarks(state);
  const rows = state.rows.filter((r) => r.status === 'today' && !r.exported); // 이미 내보낸 줄은 다시 넣지 않는다
  const blank = rows.filter(hasBlank);
  if (blank.length) return { ok: false, reason: 'blank', rows: blank };
  const unsure = rows.filter((r) => r.marks.some((m) => BLOCKING.includes(m)));
  if (unsure.length) return { ok: false, reason: 'maybe', rows: unsure };
  // 틀릴 수 있다고 표시된 칸은 사람이 고치거나 눌러서 확인한 뒤에 나간다
  const red = state.cfg.strictMarks ? rows.filter(hasRed) : [];
  if (red.length) return { ok: false, reason: 'red', rows: red };

  // 여기부터 되돌릴 수 없는 일이다. 서버에서는 아래를 한 묶음(트랜잭션)으로 처리한다.
  const closeNo = ++state.closeNo;
  const lines = rows.map(exportLine);
  // 내보내는 줄에 적힌 짝을 상대 줄에도 적어 둔다. 짝은 한쪽 줄에만 적혀 있어서, 상대가 빠져 있던 줄(손으로 넣은 '새우 1'과
  // AI가 읽은 '대하 1kg' 가운데 뺀 쪽)을 나중에 되살리면 이미 나간 주문과 견줄 길이 없었다. 품목 글자가 달라서 다시 견줘도 안 걸린다.
  // 상대 줄에 적힌 짝은 아래 crossMarks가 '이미 내보낸 주문일 수 있음'으로 바꾼다 (12-14 다섯 번째 검증에서 찾음).
  const byId = new Map(state.rows.map((x) => [x.id, x]));
  for (const e of rows) {
    for (const p of e.pairs || []) {
      const t = byId.get(p[0]);
      if (t && !t.exported && !rows.includes(t) && !pairsOf(t).some((q) => q[0] === e.id)) t.pairs.push([e.id, p[1]]);
    }
  }
  for (const r of rows) { r.exported = true; r.exportedOn = today; r.exportNo = closeNo; }
  rememberAddresses(state, rows, today);
  // 이번에 읽은 문자를 '끝난 문자'로 넘긴다. 다음부터는 [이전]으로만 보인다.
  for (const m of state.messages) if (!m.settled) { m.settled = closeNo; m.settledOn = today; }
  for (const r of state.rows) {
    r.open = false;
    if (r.status === 'drop' && !r.closedOn) r.closedOn = today;
    // 날짜 없이 보류한 줄은 다음 마감에 다시 나온다
    if (r.status === 'hold' && !r.exported && !r.shipDate) {
      r.status = 'today';
      if (!r.marks.includes('held_due')) r.marks.push('held_due');
    }
  }
  crossMarks(state);
  return { ok: true, closeNo, day: today, headers: EXPORT_HEADERS, lines, rows, stats: statsOf(rows) };
}

// 되돌린 비율을 세는 값: AI가 채운 칸 가운데 사람이 고친 칸이 몇인지.
// 관리자가 가게별로 본다. 오르면 기능을 늘리지 말고 읽기부터 고친다.
//   aiRows   AI가 읽어 만든 줄 수     manualRows  사람이 손으로 넣은 줄 수
//   fields   AI가 채워 보여 준 칸 수   changed     그 가운데 사람이 고친 칸 수
//   filled   AI가 비워 둔 칸을 사람이 채운 수
export function statsOf(rows) {
  const out = { aiRows: 0, manualRows: 0, fields: 0, changed: 0, filled: 0 };
  // 견줄 때 빈칸 차이는 보지 않는다. 전화번호는 숫자만 견준다(사람이 줄표 없이 적어도 고친 것이 아니다).
  const norm = (k, v) => (k === 'phone' ? digitsOf(v) : clean(v).replace(/\s+/g, ' '));
  for (const r of rows) {
    if (r.source !== 'ai' || !r.first) { out.manualRows += 1; continue; }
    out.aiRows += 1;
    for (const k of ['items', 'name', 'phone', 'address', 'shipDate']) {
      const was = norm(k, r.first[k]), is = norm(k, r[k]);
      if (was) { out.fields += 1; if (was !== is) out.changed += 1; } else if (is) out.filled += 1;
    }
  }
  return out;
}

/* ---------- 기한 지난 자료 지우기 ---------- */

// 문자와 주문은 마감(내보내기) 뒤 며칠이 지나면 지운다. 단골 주소록은 마지막 주문 뒤 1년이 지나면 지운다.
// 아직 내보내지 않은 줄(맡아 둔 주문)과 마감 전 문자는 지우지 않는다.
export function purge(state, now) {
  const today = dayOf(now);
  const limit = addDays(today, -state.cfg.keepDays);
  const before = { messages: state.messages.length, rows: state.rows.length };
  state.messages = state.messages.filter((m) => !(m.settled && m.settledOn && m.settledOn < limit));
  state.rows = state.rows.filter((r) => !((r.exported && r.exportedOn < limit) || (r.status === 'drop' && r.closedOn && r.closedOn < limit)));
  const bookLimit = addDays(today, -state.cfg.bookDays);
  let gone = 0;
  for (const key of Object.keys(state.book)) {
    const list = state.book[key].filter((e) => e.date >= bookLimit);
    gone += state.book[key].length - list.length;
    if (list.length) state.book[key] = list; else delete state.book[key];
  }
  // 남은 문자가 없는 손님의 읽기 기록도 지운다
  const alive = new Set(state.messages.map((m) => m.from));
  for (const key of Object.keys(state.reads)) if (!alive.has(key)) delete state.reads[key];
  return { messages: before.messages - state.messages.length, rows: before.rows - state.rows.length, book: gone };
}
