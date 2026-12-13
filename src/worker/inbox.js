// 문자함에 보일 문자를 DB에서 읽는 부분.
// 가게의 문자는 반드시 가게 id로 걸러서 읽는다. 다른 가게의 문자가 섞이지 않게 하는 벽이 여기다.

import { stitch } from '../core/stitch.js';
import { dayOf } from '../core/util.js';

// 그날(한국 날짜) 받은 문자를 조각을 이어서 돌려준다. 반드시 가게 id로 걸러서 읽는다.
// 질의 세 개를 한 묶음으로 보낸다 (DB 질의 한 번으로 센다).
//   items  그날의 문자 (이은 뒤). settled는 정리(마감)가 끝난 문자인지.
//   count  그날 받은 문자 건수 (잇기 전)
//   older  그날보다 앞서 왔는데 아직 정리하지 않은 문자 { n(건수), day(가장 오래된 날) }
export async function inboxOf(env, shopId, day) {
  const start = Date.parse(`${day}T00:00:00+09:00`);
  const end = start + 24 * 3600 * 1000;
  const res = await env.DB.batch([
    env.DB.prepare('SELECT id, from_no, type, subject, body, at, settled, rowid AS seq FROM messages WHERE shop_id = ? AND at >= ? AND at < ? ORDER BY at, rowid').bind(shopId, start, end),
    env.DB.prepare(`SELECT md.message_id, md.idx, md.status, md.last_error FROM media md JOIN messages m ON m.shop_id = md.shop_id AND m.id = md.message_id
      WHERE md.shop_id = ? AND m.at >= ? AND m.at < ? ORDER BY md.message_id, md.idx`).bind(shopId, start, end),
    env.DB.prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM messages WHERE shop_id = ? AND settled = 0 AND at < ?').bind(shopId, start),
  ]);
  const rows = res[0].results, media = res[1].results, old = res[2].results[0] || { n: 0 };
  // stuck: 받는 중인데 지난번에 받다가 실패한 사진 (화면에 '받는 중' 대신 '받지 못했어요'로 알린다)
  const mediaOf = (id) => media.filter((p) => p.message_id === id).map((p) => ({ messageId: p.message_id, idx: p.idx, status: p.status, stuck: p.status === 'pending' && !!p.last_error }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items = stitch(rows.map((r) => ({ id: r.id, from: r.from_no, at: r.at, seq: r.seq, type: r.type, subject: r.subject, body: r.body, media: mediaOf(r.id) })))
    .map((m) => ({ ...m, type: byId.get(m.id).type, settled: m.ids.every((id) => byId.get(id).settled > 0) }));
  // 붙여 넣은 글과 올린 캡처는 통신 업체가 준 문자가 아니라서 받은 문자 건수에 넣지 않는다 (건수는 업체 목록과 맞아야 한다)
  const pasted = rows.filter((r) => r.type === 'paste').length;
  const shots = rows.filter((r) => r.type === 'shot').length;
  return { items, count: rows.length - pasted - shots, pasted, shots, older: { n: old.n || 0, day: old.n ? dayOf(old.first) : '' } };
}
