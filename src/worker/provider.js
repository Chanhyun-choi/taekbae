// 통신 업체(한국AI통신) API를 부르는 부분: 사진 받기, 받은 문자 목록과 맞춰 보기, 문자 받을 주소 등록.
// 가게의 API 키는 여기서만 열어서 쓰고, 화면으로 내려보내지 않는다.

import { unseal } from './crypto.js';
import { mediaKey, storeMessages } from './db.js';

export const API_BASE = 'https://api.koreaaitel.com';
// API 키를 붙여 보내도 되는 주소. 사진 주소가 다른 곳을 가리키면 키를 보내지 않는다.
// (api.claw-ops.com은 업체의 예전 이름이고, 문서의 사진 주소 예시에 아직 나온다)
const KEY_HOSTS = ['api.koreaaitel.com', 'api.claw-ops.com'];
const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 사진 한 장의 크기 한도
const MAX_TRIES = 6;                      // 같은 첨부는 1시간에 10번까지만 받을 수 있다. 그 안에서 다시 받는다.
const SYNC_DAYS = 3;                      // 맞춰 볼 때 며칠 전 문자까지 보는지
const SYNC_PAGES = 5;                     // 맞춰 볼 때 업체 목록을 몇 쪽까지 넘겨 보는지 (한 쪽 100건. 바깥 호출 한도 때문에 끝없이 넘기지 않는다)

// 밖으로 나가는 요청. 시험에서는 env.OUT_FETCH에 가짜를 넣는다.
const out = (env) => env.OUT_FETCH || fetch;
const keyOf = (env, shop) => unseal(env.SECRET_KEY, shop.api_key_enc);

/* ---------- 사진 받기 ---------- */

// 아직 못 받은 사진을 받아 R2에 둔다. only.messageId를 주면 그 문자의 사진만, only.limit으로 한 번에 받을 장수를 정한다.
// DB에는 처음에 한 번 읽고 끝에 한 묶음으로 적는다 (무료 요금제는 요청 하나에 DB 질의 50번, 바깥 호출 50번까지다).
export async function fetchMedia(env, shop, now, only = {}) {
  if (!shop.api_key_enc) return { stored: 0, failed: 0 };
  const rows = (await env.DB.prepare(
    `SELECT message_id, idx, url, tries FROM media
     WHERE shop_id = ? AND status = 'pending' AND next_try_at <= ? AND (? = '' OR message_id = ?) ORDER BY message_id, idx LIMIT ?`,
  ).bind(shop.id, now, only.messageId || '', only.messageId || '', Math.min(only.limit || 20, 20)).all()).results;
  if (!rows.length) return { stored: 0, failed: 0 };
  const key = await keyOf(env, shop);
  const updates = [];
  let stored = 0, failed = 0;
  // 기다려 두는 실패: 우리가 고치면 풀리는 까닭(아는 주소 목록에 없는 주소, 키가 틀리거나 권한이 없음)이다.
  // 이런 것은 다시 받은 횟수에 넣지 않는다. 횟수가 차서 '못 받음'으로 굳으면, 고친 뒤에도 사진이 돌아오지 않는다.
  const hold = (msg) => Object.assign(new Error(msg), { hold: true });
  for (const r of rows) {
    try {
      const u = new URL(r.url);
      if (u.protocol !== 'https:' || !KEY_HOSTS.includes(u.hostname)) throw hold('모르는 주소');
      const auth = { Authorization: `Bearer ${key}` };
      let res = await out(env)(r.url, { headers: auth, redirect: 'manual' });
      // 업체가 다른 주소(보관소)로 넘겨주면 한 번만 따라간다. 허용한 주소가 아니면 키를 떼고 간다 (키가 모르는 곳으로 새지 않게).
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('Location') : '';
      if (next) {
        const n = new URL(next, r.url);
        if (n.protocol !== 'https:') throw new Error('모르는 주소');
        res = await out(env)(n.toString(), { headers: KEY_HOSTS.includes(n.hostname) ? auth : {}, redirect: 'manual' });
      }
      if (res.status === 401 || res.status === 403) throw hold(`응답 ${res.status} (키나 권한 확인)`);
      if (!res.ok) throw new Error(`응답 ${res.status}`);
      const type = (res.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      // 크기를 미리 알려 주면 받기 전에 본다
      if (Number(res.headers.get('Content-Length')) > MAX_MEDIA_BYTES) throw new Error('너무 큼');
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > MAX_MEDIA_BYTES) throw new Error('너무 큼');
      await env.MEDIA.put(mediaKey(shop.id, r.message_id, r.idx), bytes, { httpMetadata: { contentType: type } });
      updates.push(env.DB.prepare("UPDATE media SET status = 'stored', content_type = ?, size = ?, tries = tries + 1, last_error = '' WHERE shop_id = ? AND message_id = ? AND idx = ?")
        .bind(type, bytes.byteLength, shop.id, r.message_id, r.idx));
      stored += 1;
    } catch (e) {
      // 다음에 다시 받는다. 간격을 점점 늘리고, 여러 번 실패하면 그만둔다 (화면에는 '사진을 받지 못했어요'로 보인다)
      // 기다려 두는 실패는 횟수를 올리지 않고 한 시간 뒤에 다시 본다.
      const tries = r.tries + (e && e.hold ? 0 : 1);
      const wait = e && e.hold ? 60 * 60 * 1000 : tries * 10 * 60 * 1000;
      updates.push(env.DB.prepare('UPDATE media SET status = ?, tries = ?, next_try_at = ?, last_error = ? WHERE shop_id = ? AND message_id = ? AND idx = ?')
        .bind(tries >= MAX_TRIES ? 'failed' : 'pending', tries, now + wait, String((e && e.message) || e).slice(0, 80), shop.id, r.message_id, r.idx));
      failed += 1;
    }
  }
  await env.DB.batch(updates);
  return { stored, failed };
}

/* ---------- 업체의 받은 문자 목록과 맞춰 보기 ---------- */

// 업체 목록의 시각을 밀리초로 바꾼다. 문서의 모양(ISO 8601 글자)이 기본이고, 숫자(밀리초나 초)로 와도 받는다 (12-14 다섯 번째 검증).
// 알아볼 수 없으면 NaN.
export function listTime(v) {
  if (typeof v === 'number' || (typeof v === 'string' && /^\s*\d{9,}\s*$/.test(v))) {
    const n = Number(v);
    // 10자리쯤이면 초, 13자리쯤이면 밀리초, 16자리쯤이면 마이크로초 (마이크로초를 밀리초로 읽으면 수만 년 뒤가 된다. 12-14 여섯 번째 검증)
    return n < 1e11 ? n * 1000 : n < 1e14 ? n : Math.floor(n / 1000);
  }
  return typeof v === 'string' ? Date.parse(v) : NaN;
}

// 업체 목록의 받은 쪽 칸(direction). 받은 문자로 보는 말과 보낸 문자로 보는 말을 나눈다.
// 받은 문자만 달라고 물었으니(status=received) 칸이 비어 있으면 받은 문자로 본다 (12-14 다섯 번째 검증).
// 문서는 inbound라고만 적었다. 다른 말로 오면(incoming, MO 같은 것) 전에는 말없이 건너뛰고 "빠진 문자 없음"이라고 적었다 (12-14 여섯 번째 검증).
// 어느 쪽인지 모르는 말은 보낸 문자일 수도 있어서 쌓지 않고 '알아보지 못한 문자'로 센다 (사장이 업체 사이트에서 보낸 문자가 주문으로 읽히지 않게).
// MT는 어느 쪽에서 보느냐에 따라 뜻이 갈리는 말이다(통신사 쪽에서 본 '단말로 가는 문자'라, 우리 번호가 받은 문자일 수도 있다).
// 그래서 MT는 상태 칸(status)을 같이 본다. 상태가 received면 받은 문자, 다른 상태면 보낸 문자, 상태가 없으면 알아보지 못한 문자다.
// 전에는 MT를 늘 보낸 문자로 보고 말없이 건너뛰어, 받은 문자가 빠졌는데도 "빠진 문자 없음"이라고 적었다 (12-14 일곱 번째 검증).
const DIR_IN = /^(inbound|incoming|in|mo|received?|receive|recv)([-_ ].*)?$/;
const DIR_OUT = /^(outbound|outgoing|out|sent|send)([-_ ].*)?$/;
const DIR_MT = /^mt([-_ ].*)?$/;
export function directionOf(v, status) {
  const d = v == null ? '' : String(v).trim().toLowerCase();
  if (!d || DIR_IN.test(d)) return 'in';
  if (DIR_OUT.test(d)) return 'out';
  if (DIR_MT.test(d)) {
    const st = status == null ? '' : String(status).trim().toLowerCase();
    return /^received?$/.test(st) ? 'in' : (st ? 'out' : '');
  }
  return '';
}

// 이보다 앞선 시각은 시각을 알아볼 수 없는 문자로 본다 (0이나 '0'으로 온 시각은 1970년이 되어, 전에는 볼 기간보다 오래된 문자로 말없이 건너뛰었다.
// 12-14 일곱 번째 검증)
const LIST_EPOCH = Date.UTC(2020, 0, 1);

// 목록이 최신 것부터 오는지 볼 때 봐주는 어긋남. 쪼개져 온 조각은 1초 차이로 순서가 바뀌어 적히기도 한다.
// 그런 작은 어긋남에 '최신 것부터 오지 않는 목록'으로 보면 끝까지 넘기느라 쪽 한도에 걸려, 문자가 많은 가게에 늘 '끝까지 보지 못함'이 떴다 (12-14 여섯 번째 검증).
const ORDER_SLACK = 10 * 60 * 1000;

// 웹훅이 빠뜨린 문자가 없는지 업체의 목록과 견줘, 빠진 것을 채운다.
// 끝 기준 "서버가 받은 문자 수와 업체 목록의 문자 수가 같다"를 지키는 장치다.
export async function reconcile(env, shop, now) {
  if (!shop.api_key_enc || !shop.account_id) return null;
  const key = await keyOf(env, shop);
  const since = now - SYNC_DAYS * 24 * 3600 * 1000;
  let seen = 0, added = 0, mine = 0, note = '', ok = false;
  let cut = false;   // 쪽 한도에 걸려 볼 기간의 끝까지 가지 못했는지
  let stuck = false; // 쪽을 넘겨도 앞에서 본 문자만 다시 나와서(업체가 쪽 번호를 다르게 셀 때) 끝까지 가지 못했는지
  let strange = 0;   // 목록에 있는데 알아보지 못한 문자 (시각이나 문자 id가 없거나 읽을 수 없는 모양)
  // 사진 주소는 글자로 오거나 { url } 묶음으로 올 수 있다고 보고 둘 다 받는다 (실제 모양은 아직 확인하지 못했다)
  const urlOf = (u) => (typeof u === 'string' ? u : (u && typeof u.url === 'string' ? u.url : ''));
  try {
    // 1. 업체의 목록에서 볼 기간의 받은 문자를 모은다. 문서로는 목록이 최신 것부터 온다.
    //    다만 그 순서를 믿고 일찍 끝내는 것은 지금까지 본 목록이 정말 최신 것부터 왔을 때만이다 (12-14 다섯 번째 검증.
    //    오래된 것부터 오거나 날짜가 섞여 오면 앞쪽에 오래된 문자가 보였다고 끝내서, 뒤쪽의 빠진 문자를 채우지 못했다).
    const listed = new Map(); // 문자 id → 문자. 같은 문자가 두 쪽에 걸쳐 나와도 한 번만 센다.
    let newestFirst = true; // 지금까지 본 목록의 시각이 줄곧 내려갔는지
    let lastAt = Infinity;
    let emptyFirst = false; // 첫 쪽이 비어서 다음 쪽을 한 번 더 봤는지
    const ids = new Set();  // 이번에 본 모든 문자 id (기간 밖의 것도). 쪽을 넘기는 사이에 새 문자가 와서 목록이 밀리면 앞 쪽의 문자가 다시 나온다.
    const outIds = new Set(); // 보낸 문자로 보고 건너뛴 문자 id (서버에 받은 문자로 있으면 그 문자는 업체 목록에서 받은 문자로 보지 못한 것이다)
    let repeated = false; // 1쪽이 0쪽과 같아서 한 쪽을 건너뛰어 봤는지 (업체가 쪽을 1부터 세면 0쪽과 1쪽이 같은 첫 쪽이다)
    let prevLen = 0, prevSize = 100; // 앞 쪽의 건수와 쪽 크기 (앞 쪽이 다 찼는데 다음 쪽이 없다고 하면 이상하다)
    let broke = -1; // 이 쪽을 받지 못해 거기서 멈췄다 (-1이면 그런 일 없음)
    for (let page = 0; page < SYNC_PAGES; page++) {
      const url = `${API_BASE}/v1/accounts/${encodeURIComponent(shop.account_id)}/messages?status=received&pageSize=100&page=${page}`;
      let body;
      try {
        // 다른 주소로 넘겨주면 따라가지 않는다 (키가 모르는 곳으로 실려 가지 않게)
        const res = await out(env)(url, { headers: { Authorization: `Bearer ${key}` }, redirect: 'manual' });
        if (!res.ok) {
          // 둘째 쪽부터 '없는 쪽'이라는 답(400, 404, 416, 422)은 목록의 끝일 수 있다. 앞 쪽이 다 차지 않았으면 끝까지 본 것이다.
          // (전에는 이 답에 맞춰 보기 전체가 실패해서, 문자가 마지막 쪽을 딱 채우지 않는 한 늘 '맞춰 보지 못함'이 됐다. 12-14 여덟 번째 검증)
          if (page > 0 && [400, 404, 416, 422].includes(res.status) && prevLen < prevSize) break;
          throw new Error(`응답 ${res.status}`);
        }
        body = await res.json();
      } catch (e) {
        // 첫 쪽을 못 받으면 맞춰 보지 못한 것이다. 둘째 쪽부터는 거기서 멈추고 본 데까지 채우되, 끝까지 보지 못했다고 적는다
        if (page === 0) throw e;
        broke = page;
        break;
      }
      // 목록은 문서대로 data 칸에 온다. 목록이 통째로 오거나 messages, items 칸에 와도 읽는다.
      // 어디에도 목록이 없으면 빈 목록으로 보지 않는다 (전에는 빈 목록으로 보고 "빠진 문자 없음"이라고 적었다. 12-14 여덟 번째 검증)
      const data = body && Array.isArray(body.data) ? body.data
        : Array.isArray(body) ? body
          : body && Array.isArray(body.messages) ? body.messages
            : body && Array.isArray(body.items) ? body.items : null;
      if (!data) {
        if (page === 0) throw new Error('업체 목록의 모양을 알아보지 못함');
        broke = page;
        break;
      }
      let older = 0;
      let prevAt = NaN; // 이 쪽에서 바로 앞에 본, 처음 보는 문자의 시각
      let rises = 0, falls = 0; // 이 쪽에서 시각이 늦어진 횟수와 이른 쪽으로 간 횟수
      let novel = 0; // 이 쪽에서 처음 보는 문자 수 (0이면 앞에서 본 문자만 다시 나온 쪽이다)
      for (const m of data) {
        if (!m || typeof m !== 'object') { strange += 1; continue; }
        // 문자 id로 처음 보는 문자인지 먼저 가린다. 시각을 알아보지 못한 문자도 id는 센다 (쪽을 넘겨도 같은 문자만 나오는지,
        // 업체가 알려 준 전체 건수만큼 봤는지를 따질 때 그런 문자를 빼고 세면, 다 보고도 다 보지 못했다고 적었다)
        const mid = m.messageId != null && String(m.messageId) !== '' ? String(m.messageId) : '';
        const again = !!mid && ids.has(mid);
        if (mid) ids.add(mid);
        if (mid && !again) novel += 1;
        // 알아보지 못한 문자는 한 번만 센다 (쪽을 넘겨 같은 문자가 다시 나와도 두 번 세지 않는다)
        const odd = () => { if (!again) strange += 1; };
        const at = listTime(m.dateCreated);
        if (!Number.isFinite(at) || at < LIST_EPOCH) { odd(); continue; }
        // 지금보다 한참 뒤의 시각은 읽을 수 없는 모양으로 본다 (웹훅도 5분 뒤까지만 받는다)
        if (at > now + 5 * 60 * 1000) { odd(); continue; }
        // 순서는 처음 보는 문자로만 따진다 (밀려서 다시 나온 문자는 순서가 어긋나 보여도 목록의 순서가 바뀐 것이 아니다)
        if (!again) {
          if (at > lastAt + ORDER_SLACK) newestFirst = false;
          lastAt = Math.min(lastAt, at);
          if (at > prevAt) rises += 1;
          else if (at < prevAt) falls += 1;
          prevAt = at;
        }
        // 볼 기간보다 오래된 문자 (목록이 최신 것부터 왔다면 목록의 끝, 곧 기간의 처음까지 온 것이다)
        if (at < since) { older += 1; continue; }
        // 받은 문자만 본다 (위의 directionOf)
        const dir = directionOf(m.direction, m.status);
        if (dir === 'out') { if (mid) outIds.add(mid); continue; }
        if (!dir) { odd(); continue; }
        if (!mid) { odd(); continue; }
        const id = mid;
        if (listed.has(id)) continue;
        listed.set(id, {
          id, from: m.from, to: m.to, type: m.type, subject: m.subject, body: m.body,
          media: (Array.isArray(m.mediaUrl) ? m.mediaUrl : []).map(urlOf).filter(Boolean).slice(0, 20), at, source: 'sync',
        });
      }
      // 한 쪽 안에서 뒤로 갈수록 시각이 늦어지면 최신 것부터 오는 목록이 아니다. 오래된 것부터 오는 목록에서 몇 분 안에 몰려 온 문자로
      // 한 쪽이 차면 쪽 사이의 어긋남(10분)으로는 알아채지 못해, 오래된 문자가 보였다고 끝내고 뒤쪽의 최근 문자를 보지 않았다 (12-14 일곱 번째 검증)
      // 쪽의 처음과 끝만 견주지 않고, 늦어진 횟수가 이른 쪽으로 간 횟수보다 많은지 본다 (처음과 끝만 보면 가운데가 거꾸로인 쪽을 놓쳤다. 12-14 여덟 번째 검증)
      if (rises > falls) newestFirst = false;
      const raw = body && body.meta ? body.meta.total : undefined;
      const total = typeof raw === 'number' || (typeof raw === 'string' && /^\s*\d+\s*$/.test(raw)) ? Number(raw) : NaN;
      const size = body && body.meta && Number(body.meta.pageSize) > 0 ? Number(body.meta.pageSize) : 100;
      // 끝까지 본 것으로 치고 끝내는 때: 빈 쪽, 그리고 목록이 최신 것부터 왔는데 볼 기간보다 오래된 문자가 나옴
      // (기간의 처음까지 왔다. 최근 3일의 문자가 401~499건일 때 다섯째 쪽이 그렇다. 12-14 네 번째 검증).
      // 업체가 알려 준 전체 건수(meta.total)로는 끝내지 않는다. 전체 건수가 그 쪽의 건수나 쪽 수로 오면 첫 쪽만 보고 끝내서,
      // 빠진 문자가 있는데도 "빠진 문자 없음"이라고 적었다 (12-14 여섯 번째와 일곱 번째 검증). 빈 쪽이 나올 때까지 넘긴다.
      // 첫 쪽이 비었으면 한 번은 다음 쪽도 본다 (업체가 쪽을 1부터 세면 0쪽이 빈 목록이다. 12-14 일곱 번째 검증)
      if (!data.length) { if (page === 0 && !emptyFirst) { emptyFirst = true; continue; } break; }
      if (newestFirst && older) break;
      // 앞에서 본 문자만 다시 나왔다: 업체가 쪽 번호를 우리와 다르게 세거나 무시한다.
      // 1쪽이 0쪽과 같으면 업체가 쪽을 1부터 세는 것일 수 있어 2쪽을 한 번 더 본다.
      // 그래도 같은 문자만 나오면 업체가 쪽 번호를 무시하는 것이다. 업체가 알려 준 전체 건수(한 쪽의 건수보다 많은 것)만큼 다 봤을 때만 끝까지 본 것으로 친다.
      // (일곱 번째 검증 뒤에는 쪽이 다 차지 않았으면 업체가 늘 전부를 주는 것으로 보고 끝까지 본 것으로 쳤다. 그랬더니 쪽 크기를 말없이 50으로 줄이는 업체에서
      //  50건만 보고 "빠진 문자 없음"이라고 적었다. 12-14 여덟 번째 검증. 대가로 늘 전부를 한 쪽에 주는 업체에서는 '끝까지 보지 못함'이 늘 뜬다)
      if (!novel) {
        if (page === 1 && !repeated) { repeated = true; continue; }
        if (!(total > data.length && ids.size >= total)) stuck = true;
        break;
      }
      prevLen = data.length;
      prevSize = size;
      // 마지막 쪽까지 볼 기간의 새 문자로 차 있었다. 그 뒤에 더 있을 수 있는데 보지 못했다.
      // 다만 업체가 알려 준 전체 건수만큼 이미 봤으면 끝까지 본 것이다 (그 건수가 한 쪽의 건수로 온 것이 아닐 때. 딱 500건인 가게).
      // 전체 건수는 이렇게 다 본 것을 확인하는 데만 쓴다. 일찍 끝내는 데는 쓰지 않는다 (위)
      if (page === SYNC_PAGES - 1 && !(total > 0 && total !== data.length && ids.size >= total)) cut = true;
    }
    seen = listed.size;
    // 2. 우리가 이미 가진 문자를 한 번에 읽어, 없는 것만 한 묶음으로 쌓는다
    const mineRows = (await env.DB.prepare('SELECT id, at, source FROM messages WHERE shop_id = ? AND at >= ?')
      .bind(shop.id, since - 24 * 3600 * 1000).all()).results;
    const have = new Set(mineRows.map((r) => r.id));
    // 오래된 것부터 쌓는다. 시각이 같은 문자는 쌓인 순서로 줄을 세우기 때문에,
    // 최신 것부터 쌓으면 쪼개져 온 문자의 조각이 거꾸로 이어진다.
    const missing = [...listed.values()].filter((m) => !have.has(m.id)).reverse().sort((a, b) => a.at - b.at);
    if (missing.length) added = (await storeMessages(env, shop.id, missing, now)).length;
    // 3. 같은 기간에 서버에 쌓인 문자 수도 같이 적는다 (끝 기준: 서버가 받은 문자 수와 업체 목록의 문자 수가 같다).
    //    붙여 넣은 글과 올린 캡처는 문자가 아니라 세지 않는다. 방금 채운 문자는 더한다.
    mine = mineRows.filter((r) => r.at >= since && r.source !== 'paste' && r.source !== 'shot').length + added;
    //    서버에는 있는데 업체 목록에서 보지 못한 최근 문자. 업체 목록을 끝까지 봤다고 여겼는데 이런 문자가 있으면, 목록이 문서와 달라
    //    다 보지 못한 것이다(쪽의 크기, 쪽 번호, 순서, 전체 건수의 모양이 다를 때). 그때는 "빠진 문자 없음"이라고 적지 않는다 (12-14 일곱 번째 검증).
    //    방금(5분 안에) 온 문자는 업체 목록에 아직 없을 수 있어 세지 않는다. 볼 기간의 처음 한 시간도 세지 않는다
    //    (웹훅의 시각과 업체 목록의 시각이 조금 다르면, 기간의 처음에 걸친 문자를 업체 목록에서는 기간 밖의 문자로 보고 넘겼을 수 있다).
    const unseen = mineRows.filter((r) => r.at >= since + 60 * 60 * 1000 && r.at <= now - 5 * 60 * 1000
      && r.source !== 'paste' && r.source !== 'shot' && (!ids.has(r.id) || outIds.has(r.id))).length;
    const counts = `최근 ${SYNC_DAYS}일: 업체 목록 ${seen}건, 서버 ${mine}건`;
    // 빠진 것이 없다고 할 수 없는 까닭들. 여럿이면 모두 적는다 (전에는 뒤의 까닭이 앞의 까닭을 덮어 맨 위 알림이 까닭을 틀리게 말했다. 12-14 여섯 번째 검증).
    //   알아보지 못한 문자: 업체가 목록의 모양을 바꿨을 수 있다 (12-14 다섯 번째 검증)
    //   끝까지 보지 못함: 본 데까지만 맞춰 봤다 (12-14 세 번째 검증)
    const why = [];
    if (strange) why.push(`업체 목록에서 알아보지 못한 문자 ${strange}건이 있음`);
    if (cut) why.push(`문자가 많아 최근 ${SYNC_DAYS}일을 끝까지 보지 못함`);
    if (stuck) why.push(`업체 목록의 쪽을 넘겨 보지 못해 최근 ${SYNC_DAYS}일을 끝까지 보지 못함`);
    if (broke >= 0) why.push(`업체 목록의 ${broke + 1}쪽을 받지 못해 최근 ${SYNC_DAYS}일을 끝까지 보지 못함`);
    if (unseen && !cut && !stuck && broke < 0) why.push(`서버에 있는 최근 문자 ${unseen}건이 업체 목록에 보이지 않음`);
    const filled = added ? `빠진 문자 ${added}건을 채움` : '';
    if (!why.length) note = added ? `${filled} (${counts})` : `빠진 문자 없음 (${counts})`;
    else if (cut || stuck || broke >= 0) note = `${filled ? `${filled}. ` : ''}${why.join('. ')} (업체 목록은 최신 ${seen}건까지 봄, 서버 ${mine}건)`;
    else note = `${filled ? `${filled}. ` : ''}${why.join('. ')} (${counts})`;
    if (added < missing.length) note += `, ${missing.length - added}건은 쌓지 못함`;
    ok = true;
  } catch (e) {
    note = `맞춰 보지 못함: ${String((e && e.message) || e).slice(0, 60)}`;
  }
  // 맞춰 본 때는 성공했을 때만 적는다. 실패한 가게가 '방금 맞춰 봄'으로 적히면 다음 차례에 뒤로 밀려 계속 못 돈다.
  if (ok) await env.DB.prepare('UPDATE shops SET last_sync_at = ?, last_sync_note = ? WHERE id = ?').bind(now, note, shop.id).run();
  else await env.DB.prepare('UPDATE shops SET last_sync_note = ? WHERE id = ?').bind(note, shop.id).run();
  return { seen, added, note, ok, mine };
}

/* ---------- 문자 받을 주소 등록 ---------- */

// 가게 계정에 우리 서버의 주소를 '문자 받을 주소(웹훅)'로 등록한다. 이미 등록돼 있으면 그대로 둔다.
// 돌려주는 값: { ok, note }
// 업체 콘솔에서 권한을 골라 발급한 키는 웹훅을 등록하지도, 목록을 보지도 못한다(발급 화면에 웹훅 '쓰기'가 없고, 문서(docs/api-keys)에
// 웹훅 관리를 권한을 지정한 키로 부르면 403이라고 적혀 있다. 12-14 19:08에 진짜로 403). 문자 웹훅은 업체 화면에서 등록하는 자리가
// 문서에 없고 API로만 등록한다(docs/webhooks/message). 그래서 사장이 전체 권한 키를 '주소 등록에만 쓸 키'(regKey)로 한 번 넣으면
// 그 키로만 등록하고 저장하지 않는다. 서버에 두는 키는 권한을 고른 키뿐이다 (12-14 관리자 결정).
// regKey가 없으면 가게에 넣어 둔 API 키로 부른다. 그 키로 목록이 읽히면 전체 권한 키로 보고 wide를 붙인다(저장하는 쪽이 알린다).
export async function registerHook(env, shop, hookUrl, regKey = '') {
  if (!shop.account_id || (!regKey && !shop.api_key_enc)) return { ok: false, note: '계정 ID와 API 키를 먼저 넣어 주세요.' };
  const key = regKey || await keyOf(env, shop);
  // 등록용 키로 부를 때와 넣어 둔 키로 부를 때 알리는 글이 다르다 (어느 칸의 키가 틀렸는지 알 수 있게)
  const N = regKey ? REG_NOTE : HOOK_NOTE;
  const base = `${API_BASE}/v1/accounts/${encodeURIComponent(shop.account_id)}/webhooks`;
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  try {
    // 1. 이미 등록된 웹훅 목록을 본다
    const list = await out(env)(base, { headers, redirect: 'manual' });
    if (list.status === 401) return { ok: false, note: N.key };
    if (list.status === 404) return { ok: false, note: N.account };
    // 권한을 골라 발급한 키. 목록을 볼 수 없으니 등록됐는지 알려 줄 수 없다 (전에는 직접 등록한 뒤 다시 저장하면 알려 주겠다고 해서,
    // 등록하고 다시 저장해도 같은 글만 되풀이됐다. 12-14 9차 검증).
    // 다만 웹훅으로 문자가 들어온 적이 있으면 주소는 등록된 것이다 (등록을 마친 가게가 저장할 때마다 등록하라는 글을 보지 않게)
    if (list.status === 403) {
      if (!regKey && shop.last_hook_at) return { ok: true, note: HOOK_NOTE.arrived };
      return { ok: false, note: N.noRead };
    }
    if (!list.ok) return { ok: false, note: `통신 업체가 웹훅 목록을 보여 주지 않았어요 (응답 ${list.status}). 잠시 뒤 다시 저장해 주세요.` };
    // 넣어 둔 키로 목록이 읽혔으면 전체 권한 키로 본다 (권한을 고른 키는 403이다)
    const wide = !regKey;
    let body = null;
    try { body = await list.json(); } catch (e) { body = null; }
    const hooks = hooksOf(body);
    // 목록의 모양을 알아보지 못하면 새로 등록하지 않는다 (이미 있는 주소를 한 번 더 등록하면 문자가 두 번 올 수 있다)
    if (!hooks) return { ok: false, note: HOOK_NOTE.shape };
    const mine = hooks.filter((h) => h && typeof h === 'object' && sameHookUrl(h.url ?? h.endpoint ?? h.targetUrl ?? h.target_url, hookUrl));
    const on = mine.filter((h) => !hookOff(h));
    if (on.some((h) => eventsOf(h).includes('message.received'))) return { ok: true, note: '이미 등록돼 있어요.', wide };
    // 등록은 돼 있는데 꺼져 있으면 문자가 오지 않는다 (전에는 켜졌는지 보지 않고 '이미 등록돼 있어요'라고 했다. 12-14 9차 검증)
    if (mine.length && !on.length) return { ok: false, note: '주소는 등록돼 있지만 꺼져 있어요. 통신 업체 화면의 개발자 메뉴, 웹훅에서 이 주소를 켜 주세요. 켠 뒤 다시 저장하면 알려 드려요.', wide };
    // 주소는 있는데 문자 수신이 빠졌으면 문자가 오지 않는다. 이벤트 이름이 다르게 적혀 올 수도 있어서(진짜 목록은 아직 못 봤다) 그렇다고만 알린다.
    if (mine.length) return { ok: false, note: '주소는 등록돼 있지만 문자 수신(message.received)이 켜져 있는지 알아보지 못했어요. 통신 업체 화면의 개발자 메뉴, 웹훅에서 문자 수신이 켜져 있는지 봐 주세요.', wide };
    // 2. 목록에 없으면 등록해 본다 (전체 권한 키만 된다)
    const res = await out(env)(base, { method: 'POST', headers, redirect: 'manual', body: JSON.stringify({ url: hookUrl, events: ['message.received'] }) });
    if (res.ok) return { ok: true, note: '등록했어요.', wide };
    if (res.status === 401) return { ok: false, note: N.key };
    if (res.status === 404) return { ok: false, note: N.account };
    if (res.status === 403) return { ok: false, note: N.noWrite };
    return { ok: false, note: `등록하지 못했어요 (응답 ${res.status}). 잠시 뒤 다시 저장해 주세요.` };
  } catch (e) {
    return { ok: false, note: '통신 업체에 연결하지 못했어요. 잠시 뒤 다시 저장해 주세요.' };
  }
}

// 주소 등록에서 알리는 글 (가게에 넣어 둔 API 키로 불렀을 때)
// 권한을 고른 키로는 등록도 확인도 안 되므로, 전체 권한 키를 '주소 등록에만 쓸 키' 칸에 넣으라고 이끈다 (업체 화면에 등록하는 자리가 문서에 없다)
const REG_HOW = "통신 업체 화면의 개발자 메뉴, API 키에서 권한을 '전체 권한'으로 고른 키를 하나 더 발급해, 아래 '주소 등록에만 쓸 키' 칸에 넣고 다시 저장해 주세요. 그 키는 저장하지 않아요.";
const HOOK_NOTE = {
  key: 'API 키가 맞지 않아요. 키를 끝까지 복사해 넣었는지, 계정 ID가 맞는지 봐 주세요.',
  // 계정 ID가 틀리면 업체가 404로 답한다(문서). 전에는 '등록하지 못했어요 (응답 404)'라고만 해서 무엇이 틀렸는지 몰랐다 (12-14 9차 검증)
  account: '통신 업체 계정 ID를 찾지 못했어요. 업체 화면의 개발자 메뉴, API 키에 적힌 계정 ID(Account ID)를 그대로 넣었는지 봐 주세요.',
  noRead: `권한을 골라 발급한 API 키로는 문자 받을 주소를 등록하거나 등록됐는지 볼 수 없어요. 아직 등록하지 않았으면 ${REG_HOW} 이미 등록했으면 가게 번호로 시험 문자를 보내 '마지막으로 문자가 들어온 때'에 시각이 찍히는지 봐 주세요.`,
  noWrite: `이 API 키로는 등록할 수 없어요(권한을 골라 발급한 키). ${REG_HOW}`,
  arrived: "넣어 둔 API 키로는 등록 목록을 볼 수 없지만, 웹훅으로 문자가 들어온 적이 있어서 주소는 등록돼 있어요. 그 뒤로도 들어오는지는 '마지막으로 문자가 들어온 때'로 봐 주세요.",
  shape: '통신 업체의 웹훅 목록을 알아보지 못했어요. 업체 화면의 개발자 메뉴, 웹훅에서 아래 문자 받을 주소가 문자 수신으로 켜져 있는지 직접 봐 주세요. 가게 번호로 시험 문자를 보내 \'마지막으로 문자가 들어온 때\'에 시각이 찍히는지로도 알 수 있어요.',
};

// 주소 등록에서 알리는 글 ('주소 등록에만 쓸 키' 칸의 키로 불렀을 때). 어느 칸의 키가 틀렸는지 알 수 있게 따로 적는다.
const REG_NOTE = {
  key: "'주소 등록에만 쓸 키'가 맞지 않아요. 키를 끝까지 복사해 넣었는지, 계정 ID가 맞는지 봐 주세요.",
  account: HOOK_NOTE.account,
  noRead: "'주소 등록에만 쓸 키'도 권한을 골라 발급한 키라서 등록할 수 없어요. 통신 업체 화면에서 권한을 '전체 권한'으로 고른 키를 발급해 넣어 주세요.",
  noWrite: "'주소 등록에만 쓸 키'도 권한을 골라 발급한 키라서 등록할 수 없어요. 통신 업체 화면에서 권한을 '전체 권한'으로 고른 키를 발급해 넣어 주세요.",
};

// 웹훅 목록의 모양이 문서(data 배열)와 조금 달라도 읽는다. 맞춰 보기가 읽는 칸과 맞췄다 (12-14 9차 검증).
// 목록을 찾지 못하면 null.
function hooksOf(body) {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return null;
  for (const k of ['data', 'webhooks', 'items', 'results']) {
    const v = body[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') for (const k2 of ['webhooks', 'items', 'data', 'results']) if (Array.isArray(v[k2])) return v[k2];
  }
  return null;
}

// 등록된 주소가 우리 주소와 같은지. 앞뒤 빈칸, 끝의 '/', 호스트의 대소문자는 가리지 않는다.
// 길(가게 id)은 대소문자를 가린다 (다른 가게의 주소와 섞이지 않게).
export function sameHookUrl(a, b) {
  const norm = (u) => {
    try {
      const x = new URL(String(u == null ? '' : u).trim());
      return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, '')}${x.search}`;
    } catch (e) { return null; }
  };
  const na = norm(a);
  return !!na && na === norm(b);
}

// 웹훅 하나의 이벤트 이름들. 글자 배열, {name|type|event} 배열, 쉼표로 이은 글자 모두 읽는다.
function eventsOf(h) {
  const raw = h.events ?? h.event_types ?? h.eventTypes ?? h.event ?? h.subscriptions ?? [];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  return list.map((e) => (typeof e === 'string' ? e : (e && (e.name || e.type || e.event || e.id)) || '')).map((e) => String(e).trim().toLowerCase());
}

// 꺼진 웹훅인지 (active나 enabled가 false, 상태 칸이 inactive 같은 말)
function hookOff(h) {
  if ([h.active, h.enabled].some((v) => v === false || v === 0 || v === 'false')) return true;
  return /^(inactive|disabled|paused|suspended|off|stopped)$/i.test(String(h.status ?? h.state ?? '').trim());
}
