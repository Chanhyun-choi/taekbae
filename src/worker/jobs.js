// 예약 실행이 하는 일: 빠진 문자 채우기, 못 받은 사진 다시 받기, 새 문자 미리 읽기, 기한 지난 자료 지우기.

import { ensureSchema, mediaKey } from './db.js';
import { fetchMedia, reconcile } from './provider.js';
import { readPending, autoRetry, shopsToRead, hasAI } from './reader.js';
import { dayOf } from '../core/util.js';

const UNSETTLED_MAX_DAYS = 30; // 마감하지 않은 채 이만큼 지난 문자는 지운다 (가게가 쓰기를 멈춘 경우의 상한)
// 마감한 문자를 두는 날수의 바닥. 맞춰 보기가 최근 3일의 문자를 업체 목록에서 다시 채우기 때문에,
// 그보다 빨리 지우면 지운 문자가 '마감 전 문자'로 되살아나 같은 주문이 두 번 나갈 수 있다.
export const KEEP_DAYS_MIN = 4;
// 예약 실행 한 번에 쓸 바깥 호출 수. 무료 요금제의 한도는 50번이라 조금 남긴다.
const OUT_BUDGET = 44;
const SHOP_COST = 21;  // 가게 하나가 맞춰 보기(목록 5쪽까지)와 사진 받기(8장, 넘겨주면 장마다 두 번)에 쓸 수 있는 가장 많은 수
const READ_COST = 2;   // 손님 한 명을 읽는 데 쓰는 호출 수 (한 번 다시 보내는 것까지)

/* ---------- 기한 지난 자료 지우기 ---------- */

// 문자와 사진: 마감(내보내기) 뒤 keep_days가 지났거나, 마감하지 않은 채 30일이 지난 것을 지운다.
// 주문 줄과 내보낸 파일: 내보낸 뒤 keep_days가 지난 것을 지운다. 뺀 줄도 같다. 아직 내보내지 않은 줄(맡아 둔 주문)은 지우지 않는다.
// 단골 주소록: 마지막 주문 뒤 book_days(기본 1년)가 지난 손님을 지운다.
// 로그인: 기한이 지난 것을 지운다.
// 가게가 몇이든 DB 질의 수가 늘지 않게 한 번에 45건씩 묶어 지운다 (질의 하나에 넣을 수 있는 값이 100개까지다).
export async function purge(env, now, rounds = 3) {
  const today = dayOf(now);
  const keep = `date(?, '-' || MAX(s.keep_days, ${KEEP_DAYS_MIN}) || ' days')`;
  let gone = 0;
  for (let round = 0; round < rounds; round++) {
    const old = (await env.DB.prepare(
      `SELECT m.shop_id, m.id FROM messages m JOIN shops s ON s.id = m.shop_id
       WHERE (m.settled > 0 AND m.settled_on < ${keep}) OR (m.settled = 0 AND m.received_at < ?)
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
  const inShop = (table) => `FROM shops s WHERE s.id = ${table}.shop_id`;
  await env.DB.batch([
    // 내보낸 줄과, 마감을 지난 뺀 줄
    env.DB.prepare(`DELETE FROM orders WHERE (exported = 1 AND exported_on < (SELECT ${keep} ${inShop('orders')}))
      OR (status = 'drop' AND closed_on <> '' AND closed_on < (SELECT ${keep} ${inShop('orders')}))`).bind(today, today),
    // 내보낸 파일의 줄은 지우고 숫자만 남긴다 (숫자에는 손님 자료가 없다)
    env.DB.prepare(`UPDATE exports SET lines = '' WHERE lines <> '' AND day < (SELECT ${keep} ${inShop('exports')})`).bind(today),
    env.DB.prepare(`DELETE FROM book WHERE last_date < (SELECT date(?, '-' || s.book_days || ' days') ${inShop('book')})`).bind(today),
    // 남은 문자가 없는 손님의 읽기 기록
    env.DB.prepare('DELETE FROM reads WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.shop_id = reads.shop_id AND m.from_no = reads.thread_key)'),
    // 없어진 가게의 자료가 남아 있으면 같이 지운다
    env.DB.prepare('DELETE FROM orders WHERE shop_id NOT IN (SELECT id FROM shops)'),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM login_codes WHERE expires_at <= ?').bind(now - 24 * 3600 * 1000),
  ]);
  return gone;
}

// 예약 실행 한 번(10분마다): 가게마다 빠진 문자를 채우고, 못 받은 사진을 다시 받고, 새 문자를 미리 읽는다.
// 한 시간에 한 번은 기한 지난 자료를 지운다.
// 맞춰 본 지 가장 오래된 가게부터 돈다. 가게가 늘어 한 번에 다 못 돌아도(무료 한도) 다음 차례에 이어서 돈다.
export async function tick(env, now) {
  await ensureSchema(env);
  if (new Date(now).getUTCMinutes() < 10) {
    try { await purge(env, now); } catch (e) { console.log(`예약 실행: 지우기 오류 (${String((e && e.message) || e).slice(0, 80)})`); }
  }
  // 바깥 호출을 세어, 한도를 넘기 전에 멈춘다. 못 돈 가게는 '맞춰 본 때'가 그대로라 다음 차례에 먼저 돈다.
  let used = 0;
  const base = env.OUT_FETCH || fetch;
  const counted = { ...env, OUT_FETCH: (...args) => { used += 1; return base(...args); } };
  const shops = (await env.DB.prepare("SELECT * FROM shops WHERE api_key_enc <> '' ORDER BY COALESCE(last_sync_at, 0)").all()).results;
  for (const shop of shops) {
    if (used + SHOP_COST > OUT_BUDGET) break;
    try {
      await reconcile(counted, shop, now);
      await fetchMedia(counted, shop, now, { limit: 8 });
    } catch (e) {
      console.log(`예약 실행: 가게 ${shop.id.slice(0, 6)}에서 오류 (${String((e && e.message) || e).slice(0, 80)})`);
    }
  }
  // 새 문자 미리 읽기. 남은 호출 수 안에서만 읽고, 남은 손님은 다음 차례나 사장이 화면에서 누를 때 읽는다.
  // AI 키가 없으면 읽지 않는다. 읽을 것이 있는 가게만 고른다.
  if (!hasAI(env)) return;
  for (const shopId of await shopsToRead(env, now)) {
    const room = Math.floor((OUT_BUDGET - used) / READ_COST);
    if (room < 1) break;
    try {
      const res = await readPending(env, shopId, now, { limit: Math.min(room, 10), parallel: 4, only: autoRetry(now), skipEntered: true });
      if (res) used += READ_COST * (res.asked || 0);
    } catch (e) {
      console.log(`예약 실행: 가게 ${shopId.slice(0, 6)} 읽기 오류 (${String((e && e.message) || e).slice(0, 80)})`);
    }
  }
}
