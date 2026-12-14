// 가게의 주문 자료를 DB에서 꺼내고(loadShop) 다시 싣는(saveShop) 부분.
//
// 주문 규칙(읽기, 고치기, 보류, 마감)은 src/core/shop.js에 있고 메모리의 묶음(state) 위에서 돈다.
// 서버는 규칙을 새로 짜지 않는다. 요청마다 "DB에서 꺼낸다 → 규칙을 돌린다 → 바뀐 것만 DB에 싣는다"를 한다.
//
// 가장 나쁜 사고는 주문이 빠지거나 두 번 나가는 것이다. 서버에서는 여러 일이 동시에 벌어져서 그 사고가 날 수 있다
// (폰과 PC에서 동시에 누름, 예약 실행이 읽는 중에 사장이 고침, 마감하는 순간에 새 문자가 옴). 그래서 두 가지를 지킨다.
//   1. 싣는 일은 한 묶음이다. 전부 들어가거나 하나도 안 들어간다.
//      꺼낸 뒤에 다른 요청이 먼저 바꿨으면(가게의 판 번호 rev가 달라졌으면) 묶음 전체가 없던 일이 되고, 다시 꺼내서 다시 한다.
//   2. 마감할 때 '끝난 문자'로 넘기는 것은 꺼낼 때 본 문자뿐이다.
//      꺼낸 뒤에 도착한 문자는 마감 전 문자로 남아 다음에 읽힌다. (통째로 넘기면 읽지도 않은 문자의 주문이 빠진다)

import { newShop } from '../core/shop.js';
import { newRow } from '../core/rows.js';
import { addDays, dayOf } from '../core/util.js';

const ROWS_PER_STMT = 50; // 주문 줄을 한 번에 몇 개씩 묶어 싣는지

// 가게의 주문 자료를 DB에서 꺼내 규칙이 쓰는 모양(state)으로 만든다. 가게가 없으면 null.
// 질의 일곱 개를 한 묶음으로 보낸다. 한 순간의 모습이 꺼내지고, DB 질의도 한 번으로 센다.
export async function loadShop(env, shopId, now) {
  const today = dayOf(now);
  const res = await env.DB.batch([
    env.DB.prepare('SELECT * FROM shops WHERE id = ?').bind(shopId),
    // 문자는 남아 있는 것 전부 (기한이 지난 것은 예약 실행이 지운다). 반드시 가게 id로 거른다.
    env.DB.prepare('SELECT rowid AS seq, id, from_no, to_no, type, subject, body, num_media, at, source, settled, settled_on FROM messages WHERE shop_id = ? ORDER BY at, rowid').bind(shopId),
    // 마감 전 문자의 사진 (화면에 보여 준다)
    env.DB.prepare(`SELECT md.message_id, md.idx, md.status FROM media md JOIN messages m ON m.shop_id = md.shop_id AND m.id = md.message_id
      WHERE md.shop_id = ? AND m.settled = 0 ORDER BY md.message_id, md.idx`).bind(shopId),
    // 주문 줄: 아직 내보내지 않은 것 전부와, 어제와 오늘 내보낸 것 (다시 온 주문을 알아보는 데 쓴다)
    env.DB.prepare('SELECT data FROM orders WHERE shop_id = ? AND (exported = 0 OR exported_on >= ?) ORDER BY id').bind(shopId, addDays(today, -1)),
    env.DB.prepare('SELECT thread_key, sig, failed, tries, summary, attention, carry, at FROM reads WHERE shop_id = ?').bind(shopId),
    // 주소록은 지금 필요한 손님 것만: 마감 전 문자를 보낸 손님과, 아직 내보내지 않은 줄의 손님
    env.DB.prepare(`SELECT cust_key, entries FROM book WHERE shop_id = ? AND (
      cust_key IN (SELECT from_no FROM messages WHERE shop_id = ? AND settled = 0)
      OR cust_key IN (SELECT json_extract(data, '$.custKey') FROM orders WHERE shop_id = ? AND exported = 0))`).bind(shopId, shopId, shopId),
    // 그제보다 앞서 내보낸 줄의 간추린 모습. 붙여 넣은 글이나 올린 캡처가 마감 전일 때만 꺼낸다(그럴 때가 아니면 빈 답이다).
    // 그런 글에는 며칠 전에 이미 보낸 주문이 같이 들어 있기 쉬워서, 보관 중인 내보낸 줄 전체와 견준다.
    env.DB.prepare(`SELECT id, json_extract(data, '$.items') AS items, json_extract(data, '$.phone') AS phone, json_extract(data, '$.address') AS address
      FROM orders WHERE shop_id = ? AND exported = 1 AND exported_on < ?
      AND EXISTS (SELECT 1 FROM messages WHERE shop_id = ? AND settled = 0 AND source IN ('paste', 'shot'))`).bind(shopId, addDays(today, -1), shopId),
  ]);
  const shop = res[0].results[0];
  if (!shop) return null;

  const mediaOf = new Map();
  for (const p of res[2].results) {
    if (!mediaOf.has(p.message_id)) mediaOf.set(p.message_id, []);
    mediaOf.get(p.message_id).push({ messageId: p.message_id, idx: p.idx, status: p.status });
  }
  const state = newShop({ products: shop.products, keepDays: shop.keep_days, bookDays: shop.book_days, strictMarks: !!shop.strict_marks });
  state.messages = res[1].results.map((m) => ({
    id: m.id, from: m.from_no, to: m.to_no, type: m.type, subject: m.subject, body: m.body,
    // 사진은 장수만 맞으면 규칙이 돈다. 끝난 문자의 사진은 자리만 채운다.
    media: mediaOf.get(m.id) || Array.from({ length: m.num_media }, (_, idx) => ({ messageId: m.id, idx, status: '' })),
    at: m.at, seq: m.seq, settled: m.settled, settledOn: m.settled_on, source: m.source,
  }));
  state.rows = res[3].results.map((r) => newRow(JSON.parse(r.data)));
  for (const r of res[4].results) {
    state.reads[r.thread_key] = { sig: r.sig, failed: r.failed, summary: r.summary, attention: r.attention, at: r.at };
    if (r.tries) state.reads[r.thread_key].tries = r.tries;
    if (r.carry) state.reads[r.thread_key].carry = r.carry; // 지난 문자에서 이어 온, 아직 안 본 알림 (있을 때만)
  }
  for (const b of res[5].results) state.book[b.cust_key] = JSON.parse(b.entries);
  // 줄 번호도 같이 꺼낸다. 사장이 '이미 내보낸 주문일 수 있음'을 확인하면 그 번호를 줄에 적어 두어, 줄을 고친 뒤 다시 묻지 않는다
  // (번호가 없으면 적을 수 없어서, 붙여 넣은 글의 줄을 고칠 때마다 같은 표시가 다시 붙었다. 12-14 아홉 번째 검증에서 찾음)
  state.sentOld = res[6].results.map((r) => ({ id: r.id, items: r.items || '', phone: r.phone || '', address: r.address || '' }));
  state.nextRowId = shop.next_row_id;
  state.readNo = shop.read_no;
  state.closeNo = shop.close_no;

  // 꺼낼 때의 모습을 적어 둔다. 실을 때 견줘서 바뀐 것만 싣는다.
  const snap = {
    rev: shop.rev, nextRowId: state.nextRowId, readNo: state.readNo, closeNo: state.closeNo,
    rows: new Map(state.rows.map((r) => [r.id, JSON.stringify(r)])),
    reads: new Map(Object.entries(state.reads).map(([k, v]) => [k, JSON.stringify(v)])),
    book: new Map(Object.entries(state.book).map(([k, v]) => [k, JSON.stringify(v)])),
    unsettled: new Set(state.messages.filter((m) => !m.settled).map((m) => m.id)),
  };
  return { shop, state, snap };
}

// 바뀐 것만 DB에 싣는다. 한 묶음이라 전부 들어가거나 하나도 안 들어간다.
// 꺼낸 뒤에 다른 요청이 먼저 바꿨으면 아무것도 싣지 않고 false를 돌려준다.
//   also  같은 묶음에 함께 실을 질의들 (마감할 때 내보낸 줄을 적는 것)
export async function saveShop(env, shopId, state, snap, also = []) {
  const db = env.DB;
  const rows = state.rows.filter((r) => snap.rows.get(r.id) !== JSON.stringify(r));
  const alive = new Set(state.rows.map((r) => r.id));
  const gone = [...snap.rows.keys()].filter((id) => !alive.has(id));
  const reads = Object.entries(state.reads).filter(([k, v]) => snap.reads.get(k) !== JSON.stringify(v));
  const book = Object.entries(state.book).filter(([k, v]) => snap.book.get(k) !== JSON.stringify(v));
  // 이번에 '끝난 문자'로 넘어간 문자. 꺼낼 때 마감 전이던 것만 넘긴다.
  const settled = state.messages.filter((m) => m.settled && snap.unsettled.has(m.id));
  const counters = state.nextRowId !== snap.nextRowId || state.readNo !== snap.readNo || state.closeNo !== snap.closeNo;
  if (!rows.length && !gone.length && !reads.length && !book.length && !settled.length && !counters && !also.length) return true;

  // 이번에 실으며 가게에 적을 새 판 번호. 아무도 미리 알 수 없는 값이라, 이 값이 적혀 있으면 이 묶음이 적은 것이다.
  // (1씩 올리는 번호로 하면, 다른 요청이 딱 한 번 바꾼 경우와 내가 바꾼 경우를 가릴 수 없다)
  const rnd = crypto.getRandomValues(new Uint32Array(2));
  const newRev = (rnd[0] % 0x200000) * 0x100000000 + rnd[1] + 1;
  const stmts = [
    // 1. 꺼낼 때의 판 번호 그대로일 때만 새 판 번호를 적는다
    db.prepare('UPDATE shops SET rev = ?, next_row_id = ?, read_no = ?, close_no = ? WHERE id = ? AND rev = ?')
      .bind(newRev, state.nextRowId, state.readNo, state.closeNo, shopId, snap.rev),
    // 2. 지킴이: 새 판 번호가 적히지 않았으면(다른 요청이 먼저 바꿨으면) 0이 들어가려다 막히고, 묶음 전체가 없던 일이 된다
    db.prepare('INSERT INTO guard (k, ok) VALUES (?, (SELECT COUNT(*) FROM shops WHERE id = ? AND rev = ?)) ON CONFLICT (k) DO UPDATE SET ok = excluded.ok')
      .bind(shopId, shopId, newRev),
  ];
  // 3. 주문 줄: 줄 여러 개를 JSON 하나로 넘겨 한 번에 넣거나 고친다
  for (let i = 0; i < rows.length; i += ROWS_PER_STMT) {
    stmts.push(db.prepare(`INSERT INTO orders (shop_id, id, status, exported, exported_on, closed_on, data)
      SELECT ?, json_extract(j.value, '$.id'), json_extract(j.value, '$.status'),
        CASE WHEN json_extract(j.value, '$.exported') THEN 1 ELSE 0 END,
        COALESCE(json_extract(j.value, '$.exportedOn'), ''), COALESCE(json_extract(j.value, '$.closedOn'), ''), j.value
      FROM json_each(?) AS j WHERE true
      ON CONFLICT (shop_id, id) DO UPDATE SET status = excluded.status, exported = excluded.exported,
        exported_on = excluded.exported_on, closed_on = excluded.closed_on, data = excluded.data`)
      .bind(shopId, JSON.stringify(rows.slice(i, i + ROWS_PER_STMT))));
  }
  // 다시 읽어서 새 줄로 바뀐 옛 줄은 지운다
  if (gone.length) stmts.push(db.prepare('DELETE FROM orders WHERE shop_id = ? AND id IN (SELECT value FROM json_each(?))').bind(shopId, JSON.stringify(gone)));
  // 4. 손님별 읽기 기록
  if (reads.length) {
    stmts.push(db.prepare(`INSERT INTO reads (shop_id, thread_key, sig, failed, tries, summary, attention, carry, at)
      SELECT ?, json_extract(j.value, '$.k'), json_extract(j.value, '$.sig'), json_extract(j.value, '$.failed'), json_extract(j.value, '$.tries'),
        json_extract(j.value, '$.summary'), json_extract(j.value, '$.attention'), json_extract(j.value, '$.carry'), json_extract(j.value, '$.at')
      FROM json_each(?) AS j WHERE true
      ON CONFLICT (shop_id, thread_key) DO UPDATE SET sig = excluded.sig, failed = excluded.failed, tries = excluded.tries,
        summary = excluded.summary, attention = excluded.attention, carry = excluded.carry, at = excluded.at`)
      .bind(shopId, JSON.stringify(reads.map(([k, v]) => ({ k, sig: v.sig, failed: v.failed || '', tries: v.tries || 0, summary: v.summary || '', attention: v.attention || '', carry: v.carry || '', at: v.at || 0 })))));
  }
  // 5. 단골 주소록
  if (book.length) {
    stmts.push(db.prepare(`INSERT INTO book (shop_id, cust_key, entries, last_date)
      SELECT ?, json_extract(j.value, '$.k'), json_extract(j.value, '$.entries'), json_extract(j.value, '$.last')
      FROM json_each(?) AS j WHERE true
      ON CONFLICT (shop_id, cust_key) DO UPDATE SET entries = excluded.entries, last_date = excluded.last_date`)
      .bind(shopId, JSON.stringify(book.map(([k, v]) => ({ k, entries: JSON.stringify(v), last: (v[0] && v[0].date) || '' })))));
  }
  // 6. 마감: 꺼낼 때 본 문자만 '끝난 문자'로 넘긴다
  if (settled.length) {
    const first = settled[0];
    stmts.push(db.prepare('UPDATE messages SET settled = ?, settled_on = ? WHERE shop_id = ? AND settled = 0 AND id IN (SELECT value FROM json_each(?))')
      .bind(first.settled, first.settledOn, shopId, JSON.stringify(settled.map((m) => m.id))));
  }
  stmts.push(...also);
  try {
    await db.batch(stmts);
    return true;
  } catch (e) {
    // 지킴이에 막힌 것이면 다른 요청이 먼저 바꾼 것이다. 그 밖의 오류는 그대로 올린다.
    if (/CHECK constraint failed/i.test(String((e && e.message) || e))) return false;
    throw e;
  }
}

// 가게 자료를 꺼내 규칙을 돌리고 싣는다. 다른 요청과 겹쳤으면 다시 꺼내서 다시 한다.
//   fn(state, tx)  규칙을 돌리는 함수. 돌려준 값이 out으로 나온다.
//                  tx.also(질의)로 같은 묶음에 함께 실을 질의를 더할 수 있다.
// 돌려주는 값: { shop, state, out }. 가게가 없으면 null.
export async function mutate(env, shopId, now, fn) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const loaded = await loadShop(env, shopId, now);
    if (!loaded) return null;
    const also = [];
    const out = await fn(loaded.state, { also: (stmt) => also.push(stmt), shop: loaded.shop });
    if (await saveShop(env, shopId, loaded.state, loaded.snap, also)) return { shop: loaded.shop, state: loaded.state, out };
  }
  throw new Error('가게 자료를 싣지 못했어요 (다른 요청과 계속 겹침)');
}
