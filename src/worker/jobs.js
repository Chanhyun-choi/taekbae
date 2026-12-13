// 예약 실행이 하는 일: 빠진 문자 채우기, 못 받은 사진 다시 받기, 기한 지난 자료 지우기.

import { ensureSchema, mediaKey } from './db.js';
import { fetchMedia, reconcile } from './provider.js';
import { dayOf } from '../core/util.js';

const UNSETTLED_MAX_DAYS = 30; // 마감하지 않은 채 이만큼 지난 문자는 지운다 (가게가 쓰기를 멈춘 경우의 상한)

/* ---------- 기한 지난 자료 지우기 ---------- */

// 문자와 사진: 마감(내보내기) 뒤 keep_days가 지났거나, 마감하지 않은 채 30일이 지난 것을 지운다.
// 로그인: 기한이 지난 것을 지운다.
// 가게가 몇이든 DB 질의 수가 늘지 않게 한 번에 45건씩 묶어 지운다 (질의 하나에 넣을 수 있는 값이 100개까지다).
export async function purge(env, now, rounds = 3) {
  const today = dayOf(now);
  let gone = 0;
  for (let round = 0; round < rounds; round++) {
    const old = (await env.DB.prepare(
      `SELECT m.shop_id, m.id FROM messages m JOIN shops s ON s.id = m.shop_id
       WHERE (m.settled > 0 AND m.settled_on < date(?, '-' || s.keep_days || ' days')) OR (m.settled = 0 AND m.received_at < ?)
       LIMIT 45`,
    ).bind(today, now - UNSETTLED_MAX_DAYS * 24 * 3600 * 1000).all()).results;
    if (!old.length) break;
    const pairs = old.map(() => '(?, ?)').join(', ');
    const vals = old.flatMap((m) => [m.shop_id, m.id]);
    // 사진 파일부터 지우고, 그다음 DB의 줄을 지운다 (거꾸로 하면 파일만 남을 수 있다)
    const pics = (await env.DB.prepare(`SELECT shop_id, message_id, idx FROM media WHERE (shop_id, message_id) IN (VALUES ${pairs})`).bind(...vals).all()).results;
    if (pics.length) await env.MEDIA.delete(pics.map((p) => mediaKey(p.shop_id, p.message_id, p.idx)));
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM media WHERE (shop_id, message_id) IN (VALUES ${pairs})`).bind(...vals),
      env.DB.prepare(`DELETE FROM messages WHERE (shop_id, id) IN (VALUES ${pairs})`).bind(...vals),
    ]);
    gone += old.length;
    if (old.length < 45) break;
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM login_codes WHERE expires_at <= ?').bind(now - 24 * 3600 * 1000),
  ]);
  return gone;
}

// 예약 실행 한 번(10분마다): 가게마다 빠진 문자를 채우고 못 받은 사진을 다시 받는다. 한 시간에 한 번은 기한 지난 자료를 지운다.
// 맞춰 본 지 가장 오래된 가게부터 돈다. 가게가 늘어 한 번에 다 못 돌아도(무료 한도) 다음 차례에 이어서 돈다.
export async function tick(env, now) {
  await ensureSchema(env);
  if (new Date(now).getUTCMinutes() < 10) {
    try { await purge(env, now); } catch (e) { console.log(`예약 실행: 지우기 오류 (${String((e && e.message) || e).slice(0, 80)})`); }
  }
  const shops = (await env.DB.prepare("SELECT * FROM shops WHERE api_key_enc <> '' ORDER BY COALESCE(last_sync_at, 0)").all()).results;
  for (const shop of shops) {
    try {
      await reconcile(env, shop, now);
      await fetchMedia(env, shop, now, { limit: 8 });
    } catch (e) {
      console.log(`예약 실행: 가게 ${shop.id.slice(0, 6)}에서 오류 (${String((e && e.message) || e).slice(0, 80)})`);
    }
  }
}
