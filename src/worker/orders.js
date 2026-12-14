// 주문 화면의 길: 미리보기, 고치기, 보류, 빼기, 표시 확인, 읽기, 마감(대한통운 파일).
//
// 규칙은 src/core/shop.js에 있다. 여기서는 요청을 받아 "가게 자료를 꺼낸다 → 규칙을 돌린다 → 싣는다"를 하고 화면을 내보낸다.
// 모든 길은 로그인한 가게의 자료만 다룬다. 줄 번호는 가게 안에서만 뜻이 있어서, 다른 가게의 줄을 가리킬 수 없다.
//
// 길
//   GET  /orders                주문 정리 화면
//   POST /orders/read           아직 안 읽은 문자를 지금 읽는다
//   POST /orders/close          마감: 오늘 보낼 줄을 내보내고 대한통운 파일을 만든다. 사람이 눌렀을 때만.
//   GET  /orders/done/번호       마감 결과 화면       GET /orders/file/번호   대한통운 파일(.xlsx)
//   GET·POST /orders/new        주문 직접 넣기       POST /orders/paste   카카오톡 같은 곳의 주문 글을 붙여 넣어 읽히기
//   POST /orders/shots          대화 화면을 캡처한 사진을 올려 읽히기
//   GET·POST /orders/번호/edit   줄 고치기
//   POST /orders/번호/hold·drop·restore·today·ok      보류, 빼기, 되살리기, 오늘 보내기, 표시 확인
//   POST /orders/thread/skip·reread·seen               손님 문자를 읽히지 않고 넘기기, 다시 읽기, 꼭 봐야 할 문자를 봤다고 적기

import { html, redirect, notFound, formOf } from './http.js';
import { mutate, loadShop } from './store.js';
import { readPending, hasAI } from './reader.js';
import { ordersPage, orderFormPage, donePage, PASTE_MAX, rowPrint } from './orderpages.js';
import { storeMessages } from './db.js';
import { shotsOf, shotIdOf, putShots, restoreShots, failedShotOf } from './shots.js';
import { messagePage } from './pages.js';
import { raiseDue, closeOut, editRow, holdRow, dropRow, twinsHeldBy, twinsFreed, restoreRow, dismissMark, addRow, skipThread, rereadThread, seenThread, threadsOf, pendingThreads, pendingSplit, sigOf, shownTag, readTag, pasteIdOf, memoryOf, fillFromBook, noticeOf, unreadRowsOf } from '../core/shop.js';
import { hasRed, hasBlank, BLOCKING, EXPORT_HEADERS, DISMISSABLE, CONFIRMABLE, exportLine } from '../core/rows.js';
import { exportXlsx, exportFileName, XLSX_TYPE } from '../core/xlsx.js';
import { clean, dayOf, digitsOf, tagOf, isRealDay } from '../core/util.js';

// 한 번에 읽을 손님 수. 화면에서 누른 읽기는 사람이 기다리므로 적게 잡고, 남으면 한 번 더 누르게 한다.
const READ_NOW = { limit: 12, parallel: 5 };
// 칸에 넣을 수 있는 글자 수의 끝
const LIMITS = { items: 300, name: 60, phone: 30, address: 300 };
// 방금 한 마감으로 보는 시간. 이 안에 같은 화면에서 마감을 또 누르면 단추를 두 번 누른 것으로 본다.
const JUST_CLOSED_MS = 10 * 60 * 1000;

// 폼에 실려 온 손님 묶음의 이름표: 손님 번호(숫자)이거나, 붙여 넣은 글(p로 시작)이나 올린 캡처(s로 시작)의 이름표
const keyOf = (v) => (/^[ps][a-z0-9]{6,40}$/.test(clean(v)) ? clean(v) : digitsOf(v));

/* ---------- 화면에 보일 모습 만들기 ---------- */

// 오늘 보낼 줄들 (아직 내보내지 않은 것)
const todayRowsOf = (state) => state.rows.filter((r) => r.status === 'today' && !r.exported);

// 사장이 화면에서 본 것을 가리키는 짧은 이름표. 마감 단추에 실어 보냈다가, 누른 순간의 것과 다르면 파일을 만들지 않는다.
// 세 가지를 담는다.
//   1. 오늘 보낼 줄 (보지 않은 줄이 파일로 나가지 않게)
//   2. 마감 전 문자 (화면을 연 뒤에 온 문자가, 사람이 보지도 않았는데 '정리 끝'으로 넘어가지 않게.
//      그 문자가 주문이 아니라고 읽혔어도 같다. 취소 문자일 수 있다)
//   3. 꼭 봐야 할 내용 (다른 기기나 예약 실행이 다시 읽어서 알림이 바뀐 경우)
export function seenOf(state) {
  const rows = todayRowsOf(state);
  const open = state.messages.filter((m) => !m.settled).map((m) => m.id).sort();
  const notes = Object.entries(state.reads).filter(([, v]) => (!v.failed && v.attention) || v.carry)
    .map(([k, v]) => [k, v.failed ? '' : v.attention, v.carry || '']).sort();
  return `${rows.length}.${tagOf(JSON.stringify(rows.map((r) => [r.id, ...exportLine(r)])))}.${tagOf(JSON.stringify([open, notes]))}`;
}

// 지금 마감을 누르면 막히는 까닭들을 센다 (closeOut이 보는 것과 같은 것을 센다)
export function blockersOf(state) {
  const { failed, unread } = pendingSplit(state);
  const todayRows = todayRowsOf(state);
  return {
    failed: failed.length, unread: unread.length,
    blank: todayRows.filter(hasBlank).length,
    // 막는 표시가 남은 줄. 새 문자를 확인해야 해서만 막힌 줄은 따로 센다 (화면이 까닭을 맞게 적도록)
    maybe: todayRows.filter((r) => !hasBlank(r) && r.marks.some((m) => m !== 'new_unread' && BLOCKING.includes(m))).length,
    newmsg: todayRows.filter((r) => !hasBlank(r) && r.marks.includes('new_unread') && !r.marks.some((m) => m !== 'new_unread' && BLOCKING.includes(m))).length,
    red: state.cfg.strictMarks ? todayRows.filter((r) => !hasBlank(r) && !r.marks.some((m) => BLOCKING.includes(m)) && hasRed(r)).length : 0,
  };
}
const isBlocked = (state) => Object.values(blockersOf(state)).some(Boolean);
// 방금 한 일로 막던 것이 모두 풀렸는지: 하기 전에는 막혀 있었고, 지금은 막는 것이 없고, 보낼 주문이 있다.
// 그때는 "이제 파일을 만들 수 있어요"라고 알려 준다 (마지막 표시를 지운 뒤에 무엇을 하면 되는지 몰라 화면을 헤매지 않게).
const justCleared = (wasBlocked, state) => wasBlocked && !isBlocked(state) && todayRowsOf(state).length > 0;

// 가게 자료에서 주문 화면에 보일 것들을 고른다. 자료는 건드리지 않는다.
export function viewOf(state, now) {
  const today = dayOf(now);
  const threads = threadsOf(state);
  // 읽다가 실패한 손님과, 아직 안 읽은 손님
  const { failed, unread } = pendingSplit(state);
  const live = state.rows.filter((r) => !r.exported);
  const todayRows = todayRowsOf(state);
  // 빨간 표시가 있는 줄을 먼저 보여 준다 (빈칸, 같은 주문일 수 있음, 확인 필요)
  const fix = todayRows.filter(hasRed);
  const ready = todayRows.filter((r) => !hasRed(r));
  const held = live.filter((r) => r.status === 'hold').sort((a, b) => (a.shipDate || '9').localeCompare(b.shipDate || '9') || a.id - b.id);
  const dropped = live.filter((r) => r.status === 'drop' && !r.closedOn);
  const sentToday = state.rows.filter((r) => r.exported && r.exportedOn === today);
  // 새 문자가 있는 손님 가운데, 읽은 결과가 지금 문자와 맞는 손님
  const freshRead = (t) => { const rd = state.reads[t.key]; return rd && !rd.failed && rd.sig === sigOf(t) ? rd : null; };
  const withNew = threads.filter((t) => sigOf(t));
  // 꼭 봐야 할 문자: 읽은 결과에 사장이 봐야 할 내용이 적힌 손님. 사람이 '봤어요'를 누를 때까지 남긴다.
  // 파일을 만들어 문자가 끝난 문자로 넘어간 뒤에도 남는다 (답이 필요한 문자가 마감과 함께 사라지지 않게). old는 그런 지난 문자다.
  // 그 손님의 새 문자가 와도 남는다. 지난 문자에 대한 알림(past)은 새 문자의 알림(text)과 따로 보여 준다.
  // 아직 읽지 않았거나 읽지 못한 손님은 그 카드가 이미 '먼저 볼 것'에 있으므로, 지난 알림을 그 카드에 같이 보여 준다(pastOf).
  const pendingKeys = new Set([...failed, ...unread].map((t) => t.key));
  const notices = new Map(threads.map((t) => [t.key, noticeOf(state, t)]));
  const attention = threads.filter((t) => !pendingKeys.has(t.key) && (notices.get(t.key).now || notices.get(t.key).past)).map((t) => {
    const n = notices.get(t.key);
    const old = !sigOf(t); // 마감 전 문자가 없는 손님: 알림은 모두 지난 문자의 것이다
    return { thread: t, text: old ? n.past : n.now, past: old ? '' : n.past, old };
  });
  // 주문이 없다고 읽은 손님: 새 문자가 있고 읽기도 끝났는데 그 문자에서 나온 줄이 없다. 원문을 그대로 보여 줘서 놓친 주문이 없는지 보게 한다.
  // (사장이 그 문자를 보고 손으로 넣은 줄이 있으면 주문이 있는 것으로 친다)
  const sigByKey = new Map(withNew.map((t) => [t.key, sigOf(t)]));
  const hasRow = new Set(live.filter((r) => r.open || (r.source === 'manual' && r.seenSig && r.seenSig === sigByKey.get(r.threadKey))).map((r) => r.threadKey));
  const noOrder = withNew.filter((t) => freshRead(t) && !notices.get(t.key).now && !notices.get(t.key).past && !hasRow.has(t.key))
    .map((t) => ({ thread: t, summary: freshRead(t).summary }));
  // 손님 문자를 보면서 사장이 손으로 넣은 주문 수 (지금 와 있는 문자를 보고 넣은 것만. 뺀 줄은 세지 않는다)
  const manualBy = new Map();
  for (const r of live) {
    if (r.source === 'manual' && r.status !== 'drop' && r.seenSig && r.seenSig === sigByKey.get(r.threadKey)) manualBy.set(r.threadKey, (manualBy.get(r.threadKey) || 0) + 1);
  }
  // 지금 마감을 누르면 막히는 까닭들
  const blockers = blockersOf(state);
  return {
    today, threads: new Map(threads.map((t) => [t.key, t])), rowById: new Map(state.rows.map((r) => [r.id, r])),
    memory: (row) => memoryOf(state, row), // 주소가 빈 줄에 보여 줄 지난번 주소들
    failed: failed.map((t) => ({ thread: t, why: state.reads[t.key].failed, manual: manualBy.get(t.key) || 0 })), unread, attention, noOrder,
    manualOf: (key) => manualBy.get(key) || 0, // 그 손님의 문자를 보고 손으로 넣은 주문 수
    pastOf: (key) => (pendingKeys.has(key) ? notices.get(key).past : ''), // 아직 안 읽은 손님의, 지난 문자에서 이어 온 알림
    tagOf: (thread) => shownTag(state, thread), // 화면이 그 손님에 대해 보여 준 것의 이름표 (넘기기와 봤어요 단추에 싣는다)
    readTagOf: (thread) => readTag(state, thread), // '다시 읽기' 단추에 싣는 이름표 (읽은 기록의 상태까지 담는다)
    readNo: state.readNo, // 이 화면을 만들 때의 읽기 번호 (주문 직접 넣기 링크에 싣는다)
    fix, ready, held, dropped, sentToday, blockers,
    unsettled: state.messages.filter((m) => !m.settled).length,
    canClose: !Object.values(blockers).some(Boolean),
    closeNo: state.closeNo, seen: seenOf(state),
  };
}

/* ---------- 폼 값 다듬기 ---------- */

// 줄을 고치는 폼에서 온 값 가운데 실제로 바뀐 칸만 고른다.
// (바뀌지 않은 칸까지 '고쳤다'고 넘기면, 그 칸에 붙어 있던 확인 표시가 사람이 보지도 않았는데 사라진다)
//   blankOnly  카드 안의 '빈칸 저장'에서 온 폼. 줄에서 비어 있는 칸에 적은 것만 받는다.
//              (옛 화면에서 누르면, 그사이 다른 기기에서 채운 칸을 빈 값으로 덮어쓸 수 있다. 12-14 검증에서 찾음)
function patchOf(form, row, blankOnly = false) {
  const patch = {};
  // 폼의 값과 줄의 값을 같은 방식으로 다듬어서 견준다 (겹친 빈칸과 줄바꿈은 한 칸으로).
  // 한쪽만 다듬으면, 줄에 빈칸이 둘 들어 있거나 글이 길 때 사람이 건드리지 않은 칸까지 바뀐 것으로 보인다.
  const norm = (v) => clean(v).replace(/\s+/g, ' ');
  for (const k of ['items', 'name', 'phone', 'address']) {
    if (!(k in form)) continue;
    const v = norm(form[k]);
    if (blankOnly && (!v || norm(row[k]))) continue;
    if (v !== norm(row[k])) patch[k] = v.slice(0, LIMITS[k]);
  }
  if (blankOnly) return patch;
  if ('shipDate' in form) {
    const v = clean(form.shipDate);
    // 날짜는 비우거나 달력에 있는 날일 때만 받는다
    if ((v === '' || isRealDay(v)) && v !== clean(row.shipDate)) patch.shipDate = v;
  }
  if ('boxes' in form) {
    const n = Math.min(99, Math.max(1, parseInt(form.boxes, 10) || 1));
    if (n !== (Number(row.boxes) || 1)) patch.boxes = n;
  }
  return patch;
}

/* ---------- 마감 ---------- */

// 마감한다. 내보낸 줄은 같은 묶음으로 DB에 적어 둔다. 파일은 그 기록으로 만들기 때문에 내려받기가 끊겨도 다시 받을 수 있다.
//   form.at    화면을 열었을 때의 마감 번호     form.seen  화면에 보였던 '오늘 보낼 줄'의 이름표
//   form.empty 보낼 주문이 없어도 오늘 문자를 정리할지 (사장이 "문자만 정리하기"를 눌렀을 때)
async function closeShop(env, shopId, now, form) {
  const done = await mutate(env, shopId, now, (state, tx) => {
    // 화면을 연 뒤에 이미 마감이 있었다 (단추를 두 번 눌렀거나, 다른 기기에서 먼저 마감했다)
    if (String(state.closeNo) !== clean(form.at)) return { ok: false, reason: 'stale', closeNo: state.closeNo };
    // 아직 안 읽은 새 문자가 있으면 그렇다고 알린다 ("바뀌었어요"보다 무엇을 하면 되는지가 분명하다)
    if (pendingSplit(state).unread.length) return { ok: false, reason: 'unread' };
    // 화면에 보였던 것과 지금이 다르다 (줄이 바뀌었거나, 새 문자가 와서 읽혔거나, 꼭 봐야 할 내용이 바뀌었다).
    // 사람이 보지 않은 줄이 파일로 나가거나, 보지 않은 문자가 정리 끝으로 넘어가면 안 된다.
    const rows = todayRowsOf(state);
    if (seenOf(state) !== clean(form.seen)) return { ok: false, reason: 'changed' };
    const unsettled = state.messages.filter((m) => !m.settled).length;
    const due = state.rows.some((r) => r.status === 'hold' && !r.exported && r.shipDate && r.shipDate <= dayOf(now));
    // 내보낼 것도 정리할 문자도 없으면 마감을 만들지 않는다
    if (!rows.length && !(form.empty === '1' && unsettled) && !due) return { ok: false, reason: 'nothing' };
    const res = closeOut(state, now);
    if (res.ok) {
      tx.also(env.DB.prepare('INSERT INTO exports (shop_id, close_no, day, created_at, count, lines, stats) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(shopId, res.closeNo, res.day, now, res.lines.length, JSON.stringify(res.lines), JSON.stringify(res.stats)));
    }
    return { ok: res.ok, reason: res.reason || '', closeNo: res.closeNo || 0 };
  });
  return done && done.out;
}

const exportOf = (env, shopId, closeNo) => env.DB.prepare('SELECT * FROM exports WHERE shop_id = ? AND close_no = ?').bind(shopId, closeNo).first();
// 그날 몇 번째로 만든 파일인지 (같은 날 두 번 마감하면 파일 이름이 겹치지 않게)
async function nthOfDay(env, shopId, exp) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM exports WHERE shop_id = ? AND day = ? AND close_no <= ? AND count > 0').bind(shopId, exp.day, exp.close_no).first();
  return Math.max(1, row.n);
}

/* ---------- 요청 나누기 ---------- */

// 주문 쪽 요청 하나를 처리한다. session은 로그인한 가게다 (index.js가 확인하고 넘긴다. POST는 우리 화면에서 온 것만 온다).
export async function handleOrders(request, env, url, session, now) {
  const shopId = session.shop_id;
  const path = url.pathname;
  const post = request.method === 'POST';
  const back = (query = '', hash = '') => redirect(`/orders${query}${hash}`);
  const readNote = (res) => (res.nokey ? '?n=nokey' : (res.badkey && !res.read ? '?n=badkey' : `?n=read&r=${res.read}&f=${res.failed}&l=${res.left}`));

  // 주문 정리 화면. 열 때 출고일이 된 주문을 오늘 목록으로 올린다(올라온 줄은 화면에 '미리 받아 둔 주문'으로 보인다).
  if (path === '/orders' && !post) {
    const done = await mutate(env, shopId, now, (state) => { raiseDue(state, now); });
    if (!done) return notFound();
    // 다시 받을 수 있는 파일: 오늘 만든 것과, 지난 것 가운데 아직 내용이 남아 있는 것 (자정을 넘겨도 어제 파일을 다시 받을 수 있게)
    const last = await env.DB.prepare(`SELECT close_no, day, count, created_at FROM exports
      WHERE shop_id = ? AND (day = ? OR (count > 0 AND lines <> '')) ORDER BY close_no DESC LIMIT 8`).bind(shopId, dayOf(now)).all();
    return html(ordersPage({ shop: done.shop, view: viewOf(done.state, now), query: url.searchParams, exports: last.results, hasKey: hasAI(env) }));
  }

  // 아직 안 읽은 문자를 지금 읽는다
  if (path === '/orders/read' && post) {
    // 사장이 문자를 보면서 이미 주문을 넣어 둔 손님은 건너뛴다 (다시 읽히면 같은 주문이 두 번 생긴다)
    const res = await readPending(env, shopId, now, { ...READ_NOW, skipEntered: true });
    return res ? back(readNote(res), '#first') : notFound();
  }

  // 마감. 사람이 단추를 눌렀을 때만 여기로 온다.
  if (path === '/orders/close' && post) {
    const form = await formOf(request);
    const res = await closeShop(env, shopId, now, form);
    if (!res) return notFound();
    if (res.ok) return redirect(`/orders/done/${res.closeNo}?new=1`);
    if (res.reason === 'stale') {
      // 이 화면에서 방금 마감한 것이면 단추를 두 번 누른 것이다. 그 결과 화면으로 보낸다.
      const last = await exportOf(env, shopId, res.closeNo);
      if (last && clean(form.at) === String(res.closeNo - 1) && now - last.created_at < JUST_CLOSED_MS) return redirect(`/orders/done/${res.closeNo}`);
      return back('?b=changed');
    }
    return back(`?b=${res.reason}`, res.reason === 'changed' || res.reason === 'raised' ? '' : '#close');
  }

  // 마감 결과 화면과 파일
  const made = path.match(/^\/orders\/(done|file)\/(\d{1,9})$/);
  if (made && !post) {
    const exp = await exportOf(env, shopId, Number(made[2]));
    if (!exp) return notFound();
    const lines = exp.lines ? JSON.parse(exp.lines) : null; // 기한이 지나면 줄은 지워지고 건수만 남는다
    const name = exportFileName(exp.day, await nthOfDay(env, shopId, exp));
    if (made[1] === 'done') return html(donePage({ exp, lines, name, headers: EXPORT_HEADERS, fresh: url.searchParams.get('new') === '1' }));
    if (!lines || !lines.length) return html(messagePage('받을 수 있는 파일이 없어요', lines ? '이 마감에는 보낼 주문이 없었어요.' : '보관 기간이 지나 지워졌어요.'), 410);
    return new Response(exportXlsx(EXPORT_HEADERS, lines, exp.created_at), { headers: {
      'Content-Type': XLSX_TYPE,
      // 파일 이름에 한글이 있어서 두 가지로 적는다 (옛 브라우저용 영문 이름과, 요즘 브라우저용 한글 이름)
      'Content-Disposition': `attachment; filename="cj_${exp.day.replace(/-/g, '')}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    } });
  }

  // 주문 직접 넣기 (전화로 받은 주문, 카카오톡 주문을 사장이 손으로 넣을 때. from을 주면 그 손님의 문자를 보면서 넣는다)
  if (path === '/orders/new') {
    if (!post) {
      const loaded = await loadShop(env, shopId, now);
      if (!loaded) return notFound();
      const key = keyOf(url.searchParams.get('from') || '');
      const state = loaded.state;
      const thread = key ? threadsOf(state).find((t) => t.key === key) || null : null;
      // 아직 읽지 못했거나 안 읽은 문자를 보면서 넣는 것이면, 넣으면서 그 문자를 끝낼 수 있게 한다.
      // 단추에는 이 화면이 보여 준 문자의 이름표를 싣는다 (화면에 없던 새 문자까지 끝내지 않게).
      const open = thread && pendingThreads(state).some((t) => t.key === key);
      const finish = open ? {
        tag: shownTag(state, thread),
        entered: state.rows.filter((r) => r.threadKey === key && r.source === 'manual' && !r.exported && r.status !== 'drop' && r.seenSig && r.seenSig === sigOf(thread)),
      } : null;
      // 화면이 보여 준 문자의 이름표를 같이 싣는다. 넣은 줄에 '어느 문자까지 보고 넣었는지'를 적는 데 쓴다.
      // 읽기 번호도 싣는다. 적는 사이에 AI가 이 손님의 문자를 읽어 만든 줄과 견주는 데 쓴다.
      // 링크에 실려 온 읽기 번호(at)가 있으면 그것을 쓴다. 링크가 있던 화면을 만든 뒤, 이 화면을 열기 전에 AI가 읽은 줄도
      // 사장이 보지 못한 줄이다 (12-14 다섯 번째 검증에서 찾음). 그런 줄은 이 화면에 같이 알린다.
      const atParam = url.searchParams.get('at') || '';
      const at = /^\d{1,9}$/.test(atParam) ? Math.min(Number(atParam), state.readNo) : state.readNo;
      const later = thread ? state.rows.filter((r) => r.source === 'ai' && r.threadKey === key && !r.exported && r.status !== 'drop' && r.readNo > at) : [];
      return html(orderFormPage({ row: null, thread, today: dayOf(now), finish, sig: thread ? sigOf(thread) : '', readAt: String(at), later }));
    }
    const form = await formOf(request);
    const fields = patchOf(form, { boxes: 0 });
    if (!clean(fields.items) && !clean(fields.name) && !clean(fields.address)) return back('?n=empty');
    const key = keyOf(form.key || '');
    const finish = clean(form.finish); // 'done' 저장하고 그 문자 끝내기, 'more' 저장하고 하나 더 넣기, 없으면 저장만
    let open = false;   // 보고 넣은 문자가 아직 읽지 못했거나 안 읽은 문자인지
    let closed = false; // 넣으면서 그 문자를 끝냈는지
    let stale = false;  // 넣는 화면을 연 뒤에 그 손님의 새 문자가 왔는지
    let late = false;   // 그 새 문자가 이미 읽혔거나 넘겨져서, 넣은 줄에 '새 문자 있음'이 바로 붙었는지
    let twin = false;   // 넣은 줄이 받아 두었거나 내보낸 주문과 같은 주문일 수 있어 표시가 붙었는지
    const done = await mutate(env, shopId, now, (state) => {
      open = false; closed = false; stale = false; late = false; twin = false; // 다시 해 보는 경우를 위해 처음 값으로
      // 화면이 보여 준 문자까지만 보고 넣은 줄로 적는다 (seen). 화면이 그 문자를 '아직 읽지 않은 문자'로 보여 줬는지도 같이 넘긴다 (wasOpen).
      const row = addRow(state, { ...fields, threadKey: key, ...('sig' in form ? { seen: clean(form.sig) } : {}), wasOpen: 'tag' in form,
        ...(/^\d{1,9}$/.test(clean(form.readat)) ? { readAt: Number(clean(form.readat)) } : {}) }, now);
      const thread = key ? threadsOf(state).find((t) => t.key === key) : null;
      open = !!thread && pendingThreads(state).some((t) => t.key === key);
      stale = !!thread && row.seenSig !== sigOf(thread);
      late = row.marks.includes('new_msg');
      twin = row.marks.includes('maybe_same') || row.marks.includes('maybe_sent');
      // 저장하고 끝내기: 화면에 보였던 문자 그대로일 때만 끝낸다. 그사이 새 문자가 왔으면 주문만 넣고 문자는 남긴다.
      if (open && !stale && finish === 'done') closed = skipThread(state, key, now, clean(form.tag)) === true;
      return row.id;
    });
    if (!done) return notFound();
    if (closed) {
      // 이 손님에게서 AI가 먼저 읽어 둔 주문이 있으면 그 줄을 보게 한다 (새 문자를 AI가 읽지 않았으므로 사람이 확인한다)
      const check = unreadRowsOf(done.state, key);
      return check.length ? back('?n=addeddonerow', `#r${check[0].id}`) : back('?n=addeddone', `#r${done.out}`);
    }
    // 그사이 새 문자가 왔으면 어느 단추를 눌렀든 그 문자를 보게 한다
    if (open && (stale || finish === 'done')) return back('?n=addednew', `#t${key}`);
    // 하나 더 넣기: 같은 문자를 보면서 바로 다음 주문을 적게 폼으로 돌아간다
    // 읽기 번호도 이어 준다 (앞의 화면을 연 뒤에 AI가 읽은 줄을 다음 화면도 알아보게)
    if (open && finish === 'more') return redirect(`/orders/new?from=${encodeURIComponent(key)}${/^\d{1,9}$/.test(clean(form.readat)) ? `&at=${clean(form.readat)}` : ''}`);
    // 읽지 못한 문자를 보고 넣었으면 그 문자 카드로 돌아간다. 카드가 넣은 주문 수와 남은 일('다 넣었어요')을 알려 준다.
    // (줄로 보내면 맨 위의 카드에는 "읽지 못했어요"만 남아 있어, 안 들어간 줄 알고 또 넣게 된다)
    if (open) return back('?n=addedopen', `#t${key}`);
    // 넣는 화면에 없던 새 문자가 그사이 와서 이미 읽혔으면, 넣은 줄에 붙은 '새 문자 있음'을 보게 알린다.
    // 같은 주문일 수 있는 줄이 있어 표시가 붙었으면 그것도 알린다 (적는 사이에 AI가 같은 문자를 읽어 둔 경우가 많다)
    return back(`?n=added${late ? 'late' : ''}${twin ? 'twin' : ''}`, `#r${done.out}`);
  }

  // 카카오톡 같은 곳에서 받은 주문 글을 붙여 넣는다. 글은 문자처럼 쌓아 두고(원문이 남는다) 바로 읽힌다.
  // 읽지 못해도 글은 '먼저 볼 것'에 남아서, 다시 읽히거나 글을 보면서 손으로 넣을 수 있다.
  if (path === '/orders/paste' && post) {
    const text = String((await formOf(request, 60000)).text || '').replace(/\r\n?/g, '\n').trim();
    if (!text) return back('?n=pasteempty');
    // 너무 긴 글은 잘라서 받지 않는다. 자르면 뒤쪽의 주문이 말없이 빠진다. 아무것도 넣지 않고 나눠서 넣으라고 알린다.
    if (text.length > PASTE_MAX) return back('?n=pastelong');
    const { id, key } = pasteIdOf(text, now);
    // 같은 날 같은 글은 한 번만 들어간다 (단추를 두 번 눌렀거나 같은 글을 또 붙여 넣은 경우)
    const stored = await storeMessages(env, shopId, [{ id, from: key, to: '', type: 'paste', body: text, media: [], at: now, source: 'paste' }], now);
    if (!stored.length) return back('?n=pastedup');
    const res = await readPending(env, shopId, now, { limit: 1, only: (t) => t.key === key });
    if (!res) return notFound();
    if (res.nokey || res.badkey) return back(readNote(res), '#first');
    if (!res.read) return back('?n=pastefail', '#first');
    // 읽었는데 주문이 하나도 안 나왔으면 그렇게 알리고 그 글로 보낸다 ("읽었어요"라고만 하면 주문이 들어간 줄 안다)
    return res.rows ? back('?n=pasted') : back('?n=pastenone', `#t${key}`);
  }

  // 카카오톡 같은 대화 화면을 캡처한 사진을 올린다. 사진은 R2에 두고, 붙여 넣은 글처럼 문자로 쌓아 바로 읽힌다.
  // 읽지 못해도 캡처는 '먼저 볼 것'에 남아서, 다시 읽히거나 사진을 보면서 손으로 넣을 수 있다.
  if (path === '/orders/shots' && post) {
    const got = await shotsOf(request);
    if (got.error) return back(`?n=${got.error}`);
    let { id, key } = await shotIdOf(got.files, now);
    // 다른 날 올린 같은 캡처가 읽지 못하고 남아 있으면 새 캡처로 넣지 않고 그 캡처로 본다 (아래에서 사진이 없으면 되살린다. 12-14 다섯 번째 검증)
    const twin = await failedShotOf(env, shopId, got.files);
    if (twin) ({ id, key } = twin);
    // 같은 날 같은 사진 묶음은 한 번만 들어간다.
    // 문자와 사진 줄을 먼저 쌓고, 들어간 쪽만 사진을 보관소에 둔다. 단추를 두 번 누르거나 두 기기에서 같이 올려도 한 쪽만 들어간다.
    // (전에는 사진을 먼저 뒀다. 그러면 같은 사진을 순서만 바꿔 같이 올린 두 요청이 같은 자리에 서로 다른 사진을 덮어써서
    //  한 장이 빠질 수 있었고, 문자를 쌓다 실패하면 지워지지 않는 주인 없는 사진이 남았다. 12-14 검증에서 찾음)
    const stored = twin ? [] : await storeMessages(env, shopId, [{
      id, from: key, to: '', type: 'shot', body: '', media: [], at: now, source: 'shot',
      files: got.files.map((f) => ({ type: f.type, size: f.bytes.byteLength, hash: f.hash })),
    }], now);
    if (!stored.length) {
      // 이미 올라와 있는 캡처다. 다만 사진이 없어서 읽지 못하고 있는 캡처면("캡처를 다시 올려 주세요"라고 안내한 것)
      // 다시 올린 사진으로 되살리고 바로 다시 읽힌다. 주문은 새로 생기지 않는다. 같은 캡처다.
      // 읽지 못하고 있을 때만 하는 것은, 먼저 올린 쪽이 아직 사진을 두는 중일 때 끼어들지 않으려는 것이다. 정리가 끝난 캡처도 건드리지 않는다.
      const had = await env.DB.prepare(`SELECT m.settled, r.failed FROM messages m LEFT JOIN reads r ON r.shop_id = m.shop_id AND r.thread_key = m.from_no
        WHERE m.shop_id = ? AND m.id = ?`).bind(shopId, id).first();
      // 보관소가 실패하면 오류 화면 대신 알린다. 둔 사진은 남고, 같은 캡처를 다시 올리면 빈자리만 채워진다 (12-14 네 번째 검증)
      if (!had || had.settled || !had.failed) return back('?n=shotdup');
      let restored = null;
      try { restored = await restoreShots(env, shopId, id, got.files); } catch (e) { return back('?n=shotstore', '#first'); }
      // 사진이 다 있는데 읽지 못하고 있는 캡처(AI가 멈췄던 것)도 다시 올리면 다시 읽는다. 사진은 보관소에서 처음 올린 순서로 꺼낸다.
      // (전에는 "같은 캡처가 오늘 이미 올라와 있어요"라고만 알려서, 다음 날 다시 올린 사장은 무엇을 해야 할지 몰랐다. 12-14 여섯 번째 검증)
      got.files = restored; // 되살렸으면 처음 올린 순서로 읽힌다
      const again = await mutate(env, shopId, now, (state) => rereadThread(state, key, now));
      if (!again) return notFound();
      if (!again.out) return back('?n=shotdup');
    } else {
      // 사진을 두지 못했으면 가지고 있는 사진으로 읽히지 않는다. 보관소에서 꺼내 읽게 해서 "사진을 찾지 못했어요. 다시 올려 주세요"로 남긴다.
      // (사진 없이 주문 줄만 생기면 사장이 원문을 볼 수 없다. 다시 올리면 위의 길로 되살아난다)
      try { await putShots(env, shopId, id, got.files); } catch (e) { got.files = null; }
    }
    const res = await readPending(env, shopId, now, { limit: 1, only: (t) => t.key === key, have: got.files ? new Map([[id, got.files]]) : new Map() });
    if (!res) return notFound();
    if (res.nokey || res.badkey) return back(readNote(res), '#first');
    if (!res.read) {
      // 두 기기에서 같은 캡처를 같이 올렸으면 먼저 온 쪽이 이미 읽었다. 읽지 못했다고 알리지 않는다 (12-14 네 번째 검증).
      // 먼저 온 쪽이 주문을 하나도 찾지 못했으면 이쪽도 "주문을 찾지 못했어요"로 알린다 ("읽었어요"라고만 하면 주문이 들어간 줄 안다. 12-14 다섯 번째 검증)
      const last = await env.DB.prepare(`SELECT r.failed, (SELECT COUNT(*) FROM orders o WHERE o.shop_id = r.shop_id AND o.status != 'drop'
        AND json_extract(o.data, '$.threadKey') = r.thread_key) AS n FROM reads r WHERE r.shop_id = ? AND r.thread_key = ?`).bind(shopId, key).first();
      if (!last || last.failed) return back('?n=shotfail', '#first');
      return last.n ? back('?n=shots') : back('?n=shotnone', `#t${key}`);
    }
    return res.rows ? back('?n=shots') : back('?n=shotnone', `#t${key}`);
  }

  // 손님 문자를 읽히지 않고 넘기기, 다시 읽기, 꼭 봐야 할 문자를 봤다고 적기
  const th = path.match(/^\/orders\/thread\/(skip|reread|seen)$/);
  if (th && post) {
    const form = await formOf(request);
    const key = keyOf(form.key || '');
    // 단추에 실려 온, 화면이 보여 준 것의 이름표. 넘기기와 봤어요는 화면에 보인 문자에만 한다.
    const tag = clean(form.tag);
    let wasBlocked = false; // 누르기 전에 파일 만들기가 막혀 있었는지
    const done = await mutate(env, shopId, now, (state) => {
      wasBlocked = isBlocked(state);
      if (th[1] === 'skip') return skipThread(state, key, now, tag);
      if (th[1] === 'seen') return seenThread(state, key, tag);
      // 다시 읽기도 화면에 보인 그대로일 때만 한다. 그사이 그 손님이 읽혔고 사장이 그 줄에 손을 댔으면(겹친 줄 하나를 뺐으면)
      // 옛 화면의 다시 읽기가 그 결과를 뒤집는다 (12-14 다섯 번째 검증에서 찾음). 이름표가 없는 요청은 전처럼 받는다.
      if ('tag' in form) {
        const thread = threadsOf(state).find((t) => t.key === key);
        if (thread && tag !== readTag(state, thread)) return 'reread';
      }
      return rereadThread(state, key, now);
    });
    if (!done) return notFound();
    if (!done.out) return back('?n=gone');
    // 화면을 연 뒤에 그 손님의 새 문자가 왔거나 다시 읽혔다. 사람이 보지 않은 문자는 넘기지 않고, 다시 보게 한다.
    if (done.out === 'changed') return back('?n=newmsg', `#t${key}`);
    if (done.out === 'reread') return back('?n=readagain', `#t${key}`);
    // 이 문자를 넘겨서 막던 것이 모두 풀렸으면 맨 위 알림에 "이제 파일을 만들 수 있어요"를 같이 보여 준다
    // (c=t. 줄에 한 일은 c=줄 번호라서, 줄 번호와 겹치지 않는 글자를 쓴다)
    const c = justCleared(wasBlocked, done.state) ? '&c=t' : '';
    if (th[1] === 'skip') {
      // 이 손님에게서 AI가 먼저 읽어 둔 주문이 있으면 그 줄을 보게 한다. 새 문자를 AI가 읽지 않았으므로, 취소나 변경이 아닌지 사람이 확인한다.
      const check = unreadRowsOf(done.state, key);
      if (check.length) return back('?n=skippedrow', `#r${check[0].id}`);
      // 넘긴 문자가 어디에 남는지는 손님에게 주문 줄이 있는지에 따라 다르다
      const listed = viewOf(done.state, now).noOrder.some((x) => x.thread.key === key);
      return back(`?n=${listed ? 'skipped' : 'skippedhas'}${c}`);
    }
    if (th[1] === 'seen') return back(`?n=seen${c}`);
    // 다시 읽기는 그 손님만 바로 읽는다
    const res = await readPending(env, shopId, now, { limit: 1, only: (t) => t.key === key });
    return res ? back(readNote(res)) : notFound();
  }

  // 줄 하나에 하는 일
  const m = path.match(/^\/orders\/(\d{1,9})\/(edit|hold|drop|restore|today|ok|fill)$/);
  if (!m) return notFound();
  const id = Number(m[1]);
  const act = m[2];

  if (act === 'edit' && !post) {
    const loaded = await loadShop(env, shopId, now);
    const row = loaded && loaded.state.rows.find((r) => r.id === id && !r.exported);
    if (!row) return back('?n=gone');
    return html(orderFormPage({ row, thread: threadsOf(loaded.state).find((t) => t.key === row.threadKey) || null, today: dayOf(now) }));
  }
  if (!post) return notFound();

  const form = await formOf(request);
  let wasRed = false; // 누르기 전에 '확인할 주문'에 있던 줄인지
  let wasBlocked = false; // 누르기 전에 파일 만들기가 막혀 있었는지
  let freed = []; // 빼기로 '같은 주문일 수 있음' 표시가 풀린 줄들
  const done = await mutate(env, shopId, now, (state) => {
    const row = state.rows.find((r) => r.id === id && !r.exported);
    if (!row) return false;
    wasRed = row.status === 'today' && hasRed(row);
    wasBlocked = isBlocked(state);
    // 단추에 실려 온, 화면이 보여 준 줄의 상태가 지금과 다르면 하지 않는다 (다른 기기에서 빼거나 되살린 뒤의 옛 화면)
    if ('st' in form && clean(form.st) !== row.status) return 'moved';
    // 고치기 화면에는 그 화면이 보여 준 칸들의 이름표가 실려 온다. 그사이 다른 기기에서 칸을 고쳤으면 옛 값으로 덮어쓰지 않는다 (12-14 일곱 번째 검증)
    if (act === 'edit' && 'fp' in form && clean(form.fp) !== rowPrint(row)) return 'moved';
    if (act === 'edit') {
      const blankOnly = clean(form.only) === 'blank';
      const patch = patchOf(form, row, blankOnly);
      if (!Object.keys(patch).length) return blankOnly ? 'nofill' : true;
      return editRow(state, id, patch, now);
    }
    // 지난번 주소 고르기: 주소록에 있는 주소만 채워진다
    if (act === 'fill') return fillFromBook(state, id, form.address, now);
    if (act === 'hold') return holdRow(state, id, '');
    if (act === 'drop') {
      // 이 줄을 빼서 '같은 주문일 수 있음' 표시가 풀리는 줄이 있으면, 뺀 뒤에 그 줄로 데려가 알린다 (twinsHeldBy 위의 설명)
      const held = twinsHeldBy(state, id);
      const ok = dropRow(state, id);
      freed = twinsFreed(held).map((x) => x.id);
      return ok;
    }
    if (act === 'restore') return restoreRow(state, id, now);
    // 오늘 보내기: 출고일이 뒤로 잡힌 줄은 출고일을 지우고, 날짜 없이 보류한 줄은 그대로 되살린다
    // 뺀 줄은 되살리기로만 되살린다 (되살리기는 살아 있는 줄과 다시 견준다)
    if (act === 'today') return row.status === 'drop' ? false : row.shipDate ? editRow(state, id, { shipDate: '' }, now) : restoreRow(state, id, now);
    // 표시 확인: 사람이 눌러 지울 수 있는 표시만 받는다
    const mark = clean(form.mark);
    // '새 문자' 표시는 화면이 보여 준 문자까지만 본 것으로 친다. 화면을 연 뒤에 그 손님의 새 문자가 더 왔으면 지우지 않고 다시 보게 한다.
    // 이름표가 실리지 않은 요청도 받지 않는다 (넘기기와 같다. 화면이 만든 단추에는 늘 실려 있다).
    if ((mark === 'new_msg' || mark === 'new_unread') && clean(form.sig) !== tagOf(row.seenSig || '')) return 'changed';
    // '다른 주문이에요'에는 화면이 보여 준 비슷한 줄들이 실려 온다. 그 줄들과의 짝만 지운다.
    // 그사이 보여 준 줄이 빠지고 다른 줄이 비슷한 줄로 나왔으면 아무것도 지우지 않고 다시 보게 한다.
    // '새 주문이에요'에는 화면이 보여 준 뺀 주문들이 실려 온다. 그것들과의 짝만 바꾼다 (12-14 다섯 번째 검증).
    const list = mark === 'maybe_same' ? form.twins : mark === 'maybe_dropped' ? form.gone : undefined;
    if (list !== undefined) {
      const shown = clean(list).split(',').filter((v) => /^\d{1,9}$/.test(v)).map(Number);
      // 보여 준 줄과의 짝을 바꾼 뒤에도 표시가 남으면(화면에 없던 짝이 있다) 그렇다고 알린다. 말없이 돌아가면 단추가 안 듣는 것처럼 보인다.
      const ok = dismissMark(state, id, mark, shown);
      return row.marks.includes(mark) ? 'twinchanged' : ok;
    }
    return (DISMISSABLE.includes(mark) || CONFIRMABLE.includes(mark)) && dismissMark(state, id, mark);
  });
  if (!done) return notFound();
  if (done.out === 'changed') return back('?n=newmsg', `#r${id}`);
  if (done.out === 'moved') return back('?n=moved', `#r${id}`);
  if (done.out === 'twinchanged') return back('?n=twinchanged', `#r${id}`);
  if (done.out === 'nofill') return back('?n=nofill', `#r${id}`);
  // 줄이 없으면: 그사이 손님의 새 문자가 와서 다시 읽혔거나, 다른 기기에서 이미 내보냈다
  // 고치기와 지난번 주소는 고친 것이 저장되지 않았다고 따로 알린다 (전에는 '목록에 없어요'만 나와서 저장된 줄 알 수 있었다. 12-14 여덟 번째 검증)
  const row = done.state.rows.find((r) => r.id === id && !r.exported);
  if (!row) return back(act === 'edit' || act === 'fill' ? '?n=editgone' : '?n=gone');
  // 빼서 같은 주문일 수 있던 줄의 표시가 풀렸으면, 취소라서 뺀 것인지 사장이 보게 그 줄로 데려간다 (막힘이 풀린 알림보다 먼저)
  const left = freed.filter((x) => done.state.rows.some((r) => r.id === x && r.status !== 'drop' && !r.exported));
  if (act === 'drop' && left.length) return back(`?n=droptwin&k=${left.length}&t=${left[0]}`, `#r${left[0]}`);
  // 확인할 주문이던 줄이 끝났고 확인할 주문이 더 남아 있으면, 다음 줄을 바로 보게 확인할 주문으로 돌아간다.
  // (끝난 줄은 아래 칸으로 내려가서, 그 줄로 따라가면 다음에 볼 줄을 다시 올라가 찾아야 한다)
  const stillRed = row.status === 'today' && hasRed(row);
  const hash = wasRed && !stillRed && todayRowsOf(done.state).some(hasRed) ? '#fix' : `#r${id}`;
  // 이 줄을 끝으로 막던 것이 모두 풀렸으면 파일 만들기 칸으로 보낸다. 거기에 "확인할 것이 모두 끝났어요"와 방금 본 줄로 가는 링크가 나온다 (c=줄 번호).
  if (justCleared(wasBlocked, done.state)) return back(`?${act === 'edit' ? 'n=saved&' : ''}c=${id}`, '#close');
  return back(act === 'edit' ? '?n=saved' : '', hash);
}
