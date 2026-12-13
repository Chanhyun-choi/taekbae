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
  for (const r of rows) {
    try {
      const u = new URL(r.url);
      if (u.protocol !== 'https:' || !KEY_HOSTS.includes(u.hostname)) throw new Error('모르는 주소');
      const auth = { Authorization: `Bearer ${key}` };
      let res = await out(env)(r.url, { headers: auth, redirect: 'manual' });
      // 업체가 다른 주소(보관소)로 넘겨주면 한 번만 따라간다. 허용한 주소가 아니면 키를 떼고 간다 (키가 모르는 곳으로 새지 않게).
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('Location') : '';
      if (next) {
        const n = new URL(next, r.url);
        if (n.protocol !== 'https:') throw new Error('모르는 주소');
        res = await out(env)(n.toString(), { headers: KEY_HOSTS.includes(n.hostname) ? auth : {}, redirect: 'manual' });
      }
      if (!res.ok) throw new Error(`응답 ${res.status}`);
      const type = (res.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > MAX_MEDIA_BYTES) throw new Error('너무 큼');
      await env.MEDIA.put(mediaKey(shop.id, r.message_id, r.idx), bytes, { httpMetadata: { contentType: type } });
      updates.push(env.DB.prepare("UPDATE media SET status = 'stored', content_type = ?, size = ?, tries = tries + 1, last_error = '' WHERE shop_id = ? AND message_id = ? AND idx = ?")
        .bind(type, bytes.byteLength, shop.id, r.message_id, r.idx));
      stored += 1;
    } catch (e) {
      // 다음에 다시 받는다. 간격을 점점 늘리고, 여러 번 실패하면 그만둔다 (화면에는 '사진을 받지 못했어요'로 보인다)
      const tries = r.tries + 1;
      updates.push(env.DB.prepare('UPDATE media SET status = ?, tries = ?, next_try_at = ?, last_error = ? WHERE shop_id = ? AND message_id = ? AND idx = ?')
        .bind(tries >= MAX_TRIES ? 'failed' : 'pending', tries, now + tries * 10 * 60 * 1000, String((e && e.message) || e).slice(0, 80), shop.id, r.message_id, r.idx));
      failed += 1;
    }
  }
  await env.DB.batch(updates);
  return { stored, failed };
}

/* ---------- 업체의 받은 문자 목록과 맞춰 보기 ---------- */

// 웹훅이 빠뜨린 문자가 없는지 업체의 목록과 견줘, 빠진 것을 채운다.
// 끝 기준 "서버가 받은 문자 수와 업체 목록의 문자 수가 같다"를 지키는 장치다.
export async function reconcile(env, shop, now) {
  if (!shop.api_key_enc || !shop.account_id) return null;
  const key = await keyOf(env, shop);
  const since = now - SYNC_DAYS * 24 * 3600 * 1000;
  let seen = 0, added = 0, note = '';
  try {
    // 1. 업체의 목록에서 볼 기간의 받은 문자를 모은다
    const listed = [];
    for (let page = 0; page < 5; page++) {
      const url = `${API_BASE}/v1/accounts/${encodeURIComponent(shop.account_id)}/messages?status=received&pageSize=100&page=${page}`;
      const res = await out(env)(url, { headers: { Authorization: `Bearer ${key}` } });
      if (!res.ok) throw new Error(`응답 ${res.status}`);
      const data = (await res.json()).data || [];
      let fresh = 0;
      for (const m of data) {
        const at = Date.parse(m.dateCreated || '');
        if (m.direction !== 'inbound' || !m.messageId || !Number.isFinite(at) || at < since) continue;
        fresh += 1;
        listed.push({
          id: String(m.messageId), from: m.from, to: m.to, type: m.type, subject: m.subject || '', body: m.body || '',
          media: Array.isArray(m.mediaUrl) ? m.mediaUrl.slice(0, 20) : [], at, source: 'sync',
        });
      }
      // 한 쪽이 다 차지 않았거나, 이 쪽에 볼 기간의 문자가 하나도 없으면 끝
      if (data.length < 100 || !fresh) break;
    }
    seen = listed.length;
    // 2. 우리가 이미 가진 문자를 한 번에 읽어, 없는 것만 한 묶음으로 쌓는다
    const have = new Set((await env.DB.prepare('SELECT id FROM messages WHERE shop_id = ? AND at >= ?')
      .bind(shop.id, since - 24 * 3600 * 1000).all()).results.map((r) => r.id));
    const missing = listed.filter((m) => !have.has(m.id));
    if (missing.length) added = (await storeMessages(env, shop.id, missing, now)).length;
    note = added ? `빠진 문자 ${added}건을 채움` : `빠진 문자 없음 (최근 ${SYNC_DAYS}일 ${seen}건 확인)`;
  } catch (e) {
    note = `맞춰 보지 못함: ${String((e && e.message) || e).slice(0, 60)}`;
  }
  await env.DB.prepare('UPDATE shops SET last_sync_at = ?, last_sync_note = ? WHERE id = ?').bind(now, note, shop.id).run();
  return { seen, added, note };
}

/* ---------- 문자 받을 주소 등록 ---------- */

// 가게 계정에 우리 서버의 주소를 '문자 받을 주소(웹훅)'로 등록한다. 이미 등록돼 있으면 그대로 둔다.
// 돌려주는 값: { ok, note }
export async function registerHook(env, shop, hookUrl) {
  if (!shop.api_key_enc || !shop.account_id) return { ok: false, note: '계정 ID와 API 키를 먼저 넣어 주세요.' };
  const key = await keyOf(env, shop);
  const base = `${API_BASE}/v1/accounts/${encodeURIComponent(shop.account_id)}/webhooks`;
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  try {
    const list = await out(env)(base, { headers });
    if (list.ok) {
      const body = await list.json();
      const hooks = Array.isArray(body) ? body : (body.data || body.webhooks || []);
      if (hooks.some((h) => h && h.url === hookUrl && (h.events || []).includes('message.received'))) return { ok: true, note: '이미 등록돼 있어요.' };
    }
    const res = await out(env)(base, { method: 'POST', headers, body: JSON.stringify({ url: hookUrl, events: ['message.received'] }) });
    if (res.ok) return { ok: true, note: '등록했어요.' };
    if (res.status === 401 || res.status === 403) return { ok: false, note: 'API 키가 맞지 않거나 주소를 등록할 권한이 없어요.' };
    return { ok: false, note: `등록하지 못했어요 (응답 ${res.status}).` };
  } catch (e) {
    return { ok: false, note: '통신 업체에 연결하지 못했어요.' };
  }
}
