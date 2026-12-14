// DB(D1)의 틀과, 틀을 스스로 맞추는 장치.
//
// 틀을 바꾸는 일은 서버가 처음 뜰 때 스스로 한다. 배포할 때 따로 돌리지 않는다.
// (저장소를 연결해 자동 배포할 때 쓰는 토큰에는 DB 권한이 없어서, 그렇게 하지 않으면 틀을 바꿀 때마다 사람 손이 간다)
// 틀을 바꾸려면 아래 MIGRATIONS 끝에 새 묶음을 더한다. 이미 있는 묶음은 고치지 않는다.

import { localDigits, isPasted } from '../core/util.js';

export const MIGRATIONS = [
  // 1번: 문자함 (가게, 로그인, 문자, 사진)
  [
    // 가게. id는 추측할 수 없는 글자이고 문자 받을 주소에 들어간다.
    `CREATE TABLE IF NOT EXISTS shops (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      number TEXT NOT NULL DEFAULT '',        -- 가게의 주문 번호(070)
      account_id TEXT NOT NULL DEFAULT '',    -- 통신 업체 계정 ID
      api_key_enc TEXT NOT NULL DEFAULT '',   -- 통신 업체 API 키 (잠근 값)
      signing_enc TEXT NOT NULL DEFAULT '',   -- 웹훅 서명 비밀 값 (잠근 값)
      keep_days INTEGER NOT NULL DEFAULT 7,   -- 내보낸 뒤 며칠 두는지
      created_at INTEGER NOT NULL,
      last_hook_at INTEGER,                   -- 마지막으로 웹훅을 받은 때
      last_sync_at INTEGER,                   -- 마지막으로 업체 목록과 맞춰 본 때
      last_sync_note TEXT NOT NULL DEFAULT '' -- 맞춰 본 결과 한 줄
    )`,
    // 로그인이 남아 있는 기기. 표의 지문만 둔다. kind는 shop(가게) 또는 admin(관리자).
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      shop_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      seen_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
    // 한 번만 쓸 수 있는 시작 링크. 값의 지문만 둔다.
    `CREATE TABLE IF NOT EXISTS login_codes (
      code_hash TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    )`,
    // 받은 문자. 같은 문자(같은 가게의 같은 MessageId)는 한 번만 들어간다.
    `CREATE TABLE IF NOT EXISTS messages (
      shop_id TEXT NOT NULL,
      id TEXT NOT NULL,                       -- 통신 업체의 MessageId
      from_no TEXT NOT NULL,
      to_no TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'sms',
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',          -- 원문 그대로
      num_media INTEGER NOT NULL DEFAULT 0,
      at INTEGER NOT NULL,                    -- 업체가 적어 준 시각
      received_at INTEGER NOT NULL,           -- 우리 서버가 받은 시각
      source TEXT NOT NULL DEFAULT 'hook',    -- hook(웹훅) 또는 sync(업체 목록과 맞춰 보다 채움)
      settled INTEGER NOT NULL DEFAULT 0,     -- 몇 번째 마감에서 끝났는지 (0이면 마감 전)
      settled_on TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (shop_id, id)
    )`,
    `CREATE INDEX IF NOT EXISTS messages_by_time ON messages (shop_id, at)`,
    // 문자에 딸린 사진. 들어올 때 한 번 받아 R2에 둔다.
    `CREATE TABLE IF NOT EXISTS media (
      shop_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      url TEXT NOT NULL,                      -- 업체가 준 사진 주소
      status TEXT NOT NULL DEFAULT 'pending', -- pending(받는 중), stored(받음), failed(못 받음)
      content_type TEXT NOT NULL DEFAULT '',
      size INTEGER NOT NULL DEFAULT 0,
      tries INTEGER NOT NULL DEFAULT 0,
      next_try_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (shop_id, message_id, idx)
    )`,
  ],
  // 2번: 주문 (주문 줄, 단골 주소록, 손님별 읽기 기록, 내보낸 파일)
  [
    // 가게에 더하는 칸
    'ALTER TABLE shops ADD COLUMN rev INTEGER NOT NULL DEFAULT 0',           // 주문 자료의 판 번호. 바꿀 때마다 새 값이 된다. 두 곳에서 동시에 바꾸는 것을 막는 데 쓴다.
    'ALTER TABLE shops ADD COLUMN next_row_id INTEGER NOT NULL DEFAULT 1',   // 다음 주문 줄의 번호
    'ALTER TABLE shops ADD COLUMN read_no INTEGER NOT NULL DEFAULT 0',       // 몇 번 읽었는지
    'ALTER TABLE shops ADD COLUMN close_no INTEGER NOT NULL DEFAULT 0',      // 몇 번 마감했는지
    "ALTER TABLE shops ADD COLUMN products TEXT NOT NULL DEFAULT ''",        // 품목 표기 목록 (AI가 품목을 이 표기로 적는다)
    "ALTER TABLE shops ADD COLUMN model TEXT NOT NULL DEFAULT ''",           // 읽는 AI 모델. 비어 있으면 기본 모델
    'ALTER TABLE shops ADD COLUMN book_days INTEGER NOT NULL DEFAULT 365',   // 단골 주소록을 마지막 주문 뒤 며칠 두는지
    'ALTER TABLE shops ADD COLUMN strict_marks INTEGER NOT NULL DEFAULT 1',  // 빨간 확인 표시가 남은 줄이 있으면 마감을 막을지 (1이면 막는다)
    // 주문 줄. 줄의 모든 값은 data에 JSON으로 두고, 지울 때 볼 칸만 따로 뺐다.
    `CREATE TABLE IF NOT EXISTS orders (
      shop_id TEXT NOT NULL,
      id INTEGER NOT NULL,                    -- 가게 안에서의 줄 번호
      status TEXT NOT NULL,                   -- today(오늘 보낼 줄), hold(맡아 둔 줄), drop(뺀 줄)
      exported INTEGER NOT NULL DEFAULT 0,    -- 내보냈으면 1
      exported_on TEXT NOT NULL DEFAULT '',   -- 내보낸 날
      closed_on TEXT NOT NULL DEFAULT '',     -- 뺀 줄이 마감을 지난 날
      data TEXT NOT NULL,
      PRIMARY KEY (shop_id, id)
    )`,
    // 단골 주소록. 손님(보낸 번호)마다 최근 주소 3개까지.
    `CREATE TABLE IF NOT EXISTS book (
      shop_id TEXT NOT NULL,
      cust_key TEXT NOT NULL,                 -- 손님이 문자를 보낸 번호
      entries TEXT NOT NULL,                  -- [{ name, phone, address, date }] 최근 것부터 (JSON)
      last_date TEXT NOT NULL,                -- 마지막으로 주문이 나간 날. 이날부터 book_days가 지나면 지운다
      PRIMARY KEY (shop_id, cust_key)
    )`,
    // 손님별 마지막 읽기. sig는 그때 읽은 새 문자들의 이름표다. 새 문자가 더 오면 이름표가 달라져서 다시 읽는다.
    `CREATE TABLE IF NOT EXISTS reads (
      shop_id TEXT NOT NULL,
      thread_key TEXT NOT NULL,
      sig TEXT NOT NULL,
      failed TEXT NOT NULL DEFAULT '',        -- 읽지 못했으면 그 이유
      tries INTEGER NOT NULL DEFAULT 0,       -- 같은 문자를 읽다 실패한 횟수
      summary TEXT NOT NULL DEFAULT '',
      attention TEXT NOT NULL DEFAULT '',     -- 주문은 아니지만 사장이 꼭 봐야 할 내용
      at INTEGER NOT NULL,
      PRIMARY KEY (shop_id, thread_key)
    )`,
    // 마감할 때 내보낸 줄들. 파일을 다시 받을 수 있게 둔다. 기한이 지나면 줄(lines)은 지우고 숫자(stats)만 남긴다.
    `CREATE TABLE IF NOT EXISTS exports (
      shop_id TEXT NOT NULL,
      close_no INTEGER NOT NULL,
      day TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      count INTEGER NOT NULL,                 -- 내보낸 줄 수
      lines TEXT NOT NULL,                    -- 내보낸 줄들 (JSON)
      stats TEXT NOT NULL DEFAULT '{}',       -- AI가 채운 칸 가운데 사람이 고친 칸 수 같은 숫자 (손님 자료 없음)
      PRIMARY KEY (shop_id, close_no)
    )`,
    // 마감 전 문자만 빨리 찾는 색인 (예약 실행이 10분마다 '읽을 것이 있는 가게'를 찾는다)
    'CREATE INDEX IF NOT EXISTS messages_unsettled ON messages (shop_id, from_no) WHERE settled = 0',
    // 지킴이 표. 값이 1이 아니면 들어가지 않는다. 묶음 안에서 '조건이 안 맞으면 전부 없던 일로' 만드는 데 쓴다 (store.js).
    'CREATE TABLE IF NOT EXISTS guard (k TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK (ok = 1))',
  ],
  // 3번: 읽기 기록에 '이어 온 알림' 칸을 더한다.
  // 사장이 '봤어요'를 누르지 않은 알림이, 그 손님의 새 문자를 읽으면서 지워지지 않게 옮겨 두는 칸이다 (src/core/shop.js의 carryOf).
  [
    "ALTER TABLE reads ADD COLUMN carry TEXT NOT NULL DEFAULT ''",
  ],
  // 4번: 쌓지 않고 넘긴 웹훅의 때와 까닭을 가게에 적어 두는 칸 (12-14 9차 검증 뒤).
  // 업체가 보낸 웹훅이 서명이 맞지 않거나 받은 문자가 아니라서 쌓이지 않으면 그 사실이 어디에도 남지 않아,
  // '주소를 등록하지 않았다'와 '보내오는데 받지 못한다'를 가릴 수 없었다. 손님 번호와 문자 내용은 적지 않는다.
  [
    'ALTER TABLE shops ADD COLUMN hook_miss_at INTEGER',
    "ALTER TABLE shops ADD COLUMN hook_miss_note TEXT NOT NULL DEFAULT ''",
  ],
];

// 틀이 맞춰졌는지는 서버가 떠 있는 동안 한 번만 확인한다
let ready = null;

export function ensureSchema(env) {
  if (!ready) ready = migrate(env.DB).catch((e) => { ready = null; throw e; });
  return ready;
}

// 시험에서 DB를 새로 만들 때 '확인했음' 표시를 지운다
export function forgetSchema() { ready = null; }

// 지금 틀이 몇 번까지 맞춰져 있는지 읽는다. 맨 처음이라 표가 없으면 표를 만들고 0을 돌려준다.
async function versionOf(db) {
  try {
    const row = await db.prepare("SELECT v FROM meta WHERE k = 'schema'").first();
    return row ? Number(row.v) || 0 : 0;
  } catch (e) {
    // 표가 아직 없을 때만 '처음'으로 본다. 잠깐의 DB 오류까지 처음으로 알면, 이미 맞춘 틀을 처음부터 다시 맞추려다
    // 틀 번호를 낮춰 적고 그 뒤로 모든 요청이 실패한다. 그런 오류는 그대로 올려서 다음 요청이 다시 해 보게 한다.
    if (!/no such table/i.test(String((e && e.message) || e))) throw e;
    await db.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
    return 0;
  }
}

async function migrate(db) {
  // 평소에는 질의 하나로 끝난다 (무료 요금제는 요청 하나에 DB 질의가 50번까지라 아낀다)
  let version = await versionOf(db);
  while (version < MIGRATIONS.length) {
    try {
      // 묶음 하나는 한꺼번에 들어가거나 하나도 안 들어간다. 틀 번호는 올리기만 하고 낮춰 적지 않는다.
      await db.batch([
        ...MIGRATIONS[version].map((sql) => db.prepare(sql)),
        db.prepare(`INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v
          WHERE CAST(meta.v AS INTEGER) < CAST(excluded.v AS INTEGER)`).bind(String(version + 1)),
      ]);
      version += 1;
    } catch (e) {
      // 다른 요청이 같은 묶음을 먼저 넣었으면 그 사이 틀 번호가 올라가 있다. 그러면 그다음 묶음부터 잇는다.
      const after = await versionOf(db);
      if (after <= version) throw e;
      version = after;
    }
  }
}

// 사진을 R2에 둘 때의 이름. 가게 id로 시작해서, 가게를 지울 때 그 가게 것만 골라낼 수 있다.
export const mediaKey = (shopId, messageId, idx) => `${shopId}/${messageId}/${idx}`;

// 문자 여러 건을 DB에 한 묶음으로 쌓는다. 웹훅과 '업체 목록과 맞춰 보기'가 같이 쓴다.
// 이미 있는 문자(같은 가게의 같은 MessageId)는 건드리지 않는다. 그래서 같은 문자가 두 번 와도 한 건이다.
// 문자와 딸린 사진 줄은 한꺼번에 들어가거나 하나도 안 들어간다.
// 돌려주는 값: 새로 쌓인 문자들 [{ id, media(사진 수) }]
export async function storeMessages(env, shopId, list, now) {
  // 업체가 보낸 값이 글자가 아닐 수도 있다(숫자, 빈 값, 묶음). DB에 넣기 전에 글자로 맞춘다.
  const text = (v) => (v == null || typeof v === 'object' ? '' : String(v));
  const build = (items) => {
    const stmts = [];
    const heads = []; // 묶음 안에서 문자 줄이 놓인 자리
    for (const m of items) {
      const id = text(m.id).trim();
      if (!id || !Number.isFinite(m.at)) continue;
      const urls = (Array.isArray(m.media) ? m.media : []).map(text).filter(Boolean);
      // 사장이 붙여 넣은 글과 올린 캡처는 우리 서버만 만든다(source가 paste, shot). 그것의 from은 번호가 아니라 이름표라 그대로 둔다.
      // 업체가 보낸 문자가 종류를 paste나 shot이라고 적어 와도 그렇게 치지 않는다.
      const pasted = isPasted(m.source);
      const kind = (text(m.type) || 'sms').toLowerCase();
      // 올린 캡처의 사진은 우리가 R2에 둔다(files: [{ type, size, hash }]). 받을 주소가 없으니 처음부터 '받음'으로 적는다.
      // 주소 칸에는 사진 내용의 지문을 적어 둔다. 사라진 사진을 되살릴 때 어느 자리의 사진인지 가리는 데 쓴다.
      const files = m.source === 'shot' && Array.isArray(m.files) ? m.files : [];
      heads.push({ at: stmts.length, id, media: urls.length + files.length });
      stmts.push(env.DB.prepare(
        `INSERT INTO messages (shop_id, id, from_no, to_no, type, subject, body, num_media, at, received_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (shop_id, id) DO NOTHING`,
      ).bind(shopId, id, pasted ? text(m.from).trim() : localDigits(text(m.from)), localDigits(text(m.to)), pasted ? m.source : (isPasted(kind) ? 'sms' : kind), text(m.subject), text(m.body), urls.length + files.length, m.at, now, text(m.source) || 'hook'));
      files.forEach((f, i) => stmts.push(env.DB.prepare(
        "INSERT INTO media (shop_id, message_id, idx, url, status, content_type, size) VALUES (?, ?, ?, ?, 'stored', ?, ?) ON CONFLICT DO NOTHING",
      ).bind(shopId, id, i, text(f.hash), text(f.type), Number(f.size) || 0)));
      urls.forEach((url, i) => stmts.push(env.DB.prepare(
        'INSERT INTO media (shop_id, message_id, idx, url) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
      ).bind(shopId, id, i, url)));
    }
    return { stmts, heads };
  };
  // 줄이 실제로 들어간 문자만 새 문자다
  const run = async ({ stmts, heads }) => {
    if (!stmts.length) return [];
    const res = await env.DB.batch(stmts);
    return heads.filter((h) => res[h.at].meta.changes > 0).map((h) => ({ id: h.id, media: h.media }));
  };
  try {
    return await run(build(list));
  } catch (e) {
    // 한 건 때문에 묶음 전체가 실패했으면 한 건씩 다시 쌓는다. 이상한 한 건이 나머지 문자를 막지 않게 한다.
    if (list.length < 2) throw e;
    const out = [];
    let bad = 0;
    for (const m of list) {
      try { out.push(...await run(build([m]))); } catch (err) { bad += 1; }
    }
    if (bad) console.log(`문자 쌓기: ${list.length}건 가운데 ${bad}건을 쌓지 못함 (가게 ${String(shopId).slice(0, 6)})`);
    return out;
  }
}

// 문자 한 건을 쌓는다. 이미 있는 문자면 null을 돌려준다.
export async function storeMessage(env, shopId, m, now) {
  return (await storeMessages(env, shopId, [m], now))[0] || null;
}
