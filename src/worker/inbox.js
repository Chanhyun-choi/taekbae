// 문자함에 보일 문자를 DB에서 읽는 부분.
// 가게의 문자는 반드시 가게 id로 걸러서 읽는다. 다른 가게의 문자가 섞이지 않게 하는 벽이 여기다.

import { stitch } from '../core/stitch.js';

// 그날(한국 날짜) 받은 문자를 조각을 이어서 돌려준다. 반드시 가게 id로 걸러서 읽는다.
export async function inboxOf(env, shopId, day) {
  const start = Date.parse(`${day}T00:00:00+09:00`);
  const rows = (await env.DB.prepare(
    'SELECT id, from_no, type, subject, body, at, rowid AS seq FROM messages WHERE shop_id = ? AND at >= ? AND at < ? ORDER BY at, rowid',
  ).bind(shopId, start, start + 24 * 3600 * 1000).all()).results;
  const media = (await env.DB.prepare(
    'SELECT md.message_id, md.idx, md.status FROM media md JOIN messages m ON m.shop_id = md.shop_id AND m.id = md.message_id WHERE md.shop_id = ? AND m.at >= ? AND m.at < ? ORDER BY md.message_id, md.idx',
  ).bind(shopId, start, start + 24 * 3600 * 1000).all()).results;
  const mediaOf = (id) => media.filter((p) => p.message_id === id).map((p) => ({ messageId: p.message_id, idx: p.idx, status: p.status }));
  const subjectOf = new Map(rows.map((r) => [r.id, r.subject]));
  const items = stitch(rows.map((r) => ({ id: r.id, from: r.from_no, at: r.at, seq: r.seq, type: r.type, body: r.body, media: mediaOf(r.id) })))
    .map((m) => ({ ...m, subject: m.joined ? '' : subjectOf.get(m.id) || '' }));
  return { items, count: rows.length };
}
