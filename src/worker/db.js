// DB(D1)의 틀과, 틀을 스스로 맞추는 장치.
//
// 틀을 바꾸는 일은 서버가 처음 뜰 때 스스로 한다. 배포할 때 따로 돌리지 않는다.
// (저장소를 연결해 자동 배포할 때 쓰는 토큰에는 DB 권한이 없어서, 그렇게 하지 않으면 틀을 바꿀 때마다 사람 손이 간다)
// 틀을 바꾸려면 아래 MIGRATIONS 끝에 새 묶음을 더한다. 이미 있는 묶음은 고치지 않는다.

import { localDigits } from '../core/util.js';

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
];

// 틀이 맞춰졌는지는 서버가 떠 있는 동안 한 번만 확인한다
let ready = null;

export function ensureSchema(env) {
  if (!ready) ready = migrate(env.DB).catch((e) => { ready = null; throw e; });
  return ready;
}

// 시험에서 DB를 새로 만들 때 '확인했음' 표시를 지운다
export function forgetSchema() { ready = null; }

async function migrate(db) {
  // 평소에는 이 질의 하나로 끝난다 (무료 요금제는 요청 하나에 DB 질의가 50번까지라 아낀다)
  let version = 0;
  try {
    const row = await db.prepare("SELECT v FROM meta WHERE k = 'schema'").first();
    version = row ? Number(row.v) : 0;
  } catch (e) {
    // 맨 처음이라 표가 아직 없다
    await db.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
  }
  for (; version < MIGRATIONS.length; version++) {
    // 묶음 하나는 한꺼번에 들어가거나 하나도 안 들어간다
    await db.batch([
      ...MIGRATIONS[version].map((sql) => db.prepare(sql)),
      db.prepare("INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(String(version + 1)),
    ]);
  }
}

// 사진을 R2에 둘 때의 이름. 가게 id로 시작해서, 가게를 지울 때 그 가게 것만 골라낼 수 있다.
export const mediaKey = (shopId, messageId, idx) => `${shopId}/${messageId}/${idx}`;

// 문자 여러 건을 DB에 한 묶음으로 쌓는다. 웹훅과 '업체 목록과 맞춰 보기'가 같이 쓴다.
// 이미 있는 문자(같은 가게의 같은 MessageId)는 건드리지 않는다. 그래서 같은 문자가 두 번 와도 한 건이다.
// 문자와 딸린 사진 줄은 한꺼번에 들어가거나 하나도 안 들어간다.
// 돌려주는 값: 새로 쌓인 문자들 [{ id, media(사진 수) }]
export async function storeMessages(env, shopId, list, now) {
  const stmts = [];
  const heads = []; // 묶음 안에서 문자 줄이 놓인 자리
  for (const m of list) {
    const id = String(m.id || '').trim();
    if (!id || !Number.isFinite(m.at)) continue;
    const urls = (m.media || []).filter(Boolean);
    heads.push({ at: stmts.length, id, media: urls.length });
    stmts.push(env.DB.prepare(
      `INSERT INTO messages (shop_id, id, from_no, to_no, type, subject, body, num_media, at, received_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (shop_id, id) DO NOTHING`,
    ).bind(shopId, id, localDigits(m.from), localDigits(m.to), String(m.type || 'sms').toLowerCase(), m.subject || '', m.body == null ? '' : String(m.body), urls.length, m.at, now, m.source || 'hook'));
    urls.forEach((url, i) => stmts.push(env.DB.prepare(
      'INSERT INTO media (shop_id, message_id, idx, url) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
    ).bind(shopId, id, i, url)));
  }
  if (!stmts.length) return [];
  const res = await env.DB.batch(stmts);
  // 줄이 실제로 들어간 문자만 새 문자다
  return heads.filter((h) => res[h.at].meta.changes > 0).map((h) => ({ id: h.id, media: h.media }));
}

// 문자 한 건을 쌓는다. 이미 있는 문자면 null을 돌려준다.
export async function storeMessage(env, shopId, m, now) {
  return (await storeMessages(env, shopId, [m], now))[0] || null;
}
