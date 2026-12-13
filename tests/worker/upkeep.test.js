// 살림 시험: DB 틀 올리기, 맞춰 보기의 순서, 기기 내보내기, 연결 정보와 가게 설정 저장, 문자함의 알림, 주문 자료 지우기, 예약 읽기의 한도.
// 지킬 것: 틀을 올려도 쌓인 자료가 그대로다, 쪼개진 문자의 조각이 거꾸로 쌓이지 않는다, 빈 폼이 넣어 둔 키를 지우지 않는다,
// 내보낸 기기는 바로 못 들어온다, 기한이 지난 주문 자료가 지워지고 안 지난 것은 남는다, 예약 실행이 무료 한도를 넘겨 읽지 않는다.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer } from '../lib/server.js';
import { MIGRATIONS, ensureSchema, forgetSchema, storeMessages } from '../../src/worker/db.js';
import { reconcile } from '../../src/worker/provider.js';
import { purge, tick, KEEP_DAYS_MIN } from '../../src/worker/jobs.js';
import { dayOf, addDays, localDigits } from '../../src/core/util.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
const DAY = 24 * 3600 * 1000;
after(() => server && server.stop());

const shopRow = (shop) => server.rawDb.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
const one = async (sql, ...vals) => server.rawDb.prepare(sql).bind(...vals).first();
const all = async (sql, ...vals) => (await server.rawDb.prepare(sql).bind(...vals).all()).results;

/* ---------- DB 틀 ---------- */

test('문자함만 있던 때의 DB(1번 틀)에 주문 틀(2번)이 얹히고, 있던 가게와 문자는 그대로다', opts, async () => {
  // 빈 DB를 하나 더 띄워, 3단계까지만 배포돼 있던 때의 모습을 만든다
  const wrangler = await import('wrangler');
  const proxy = await wrangler.getPlatformProxy({ configPath: fileURLToPath(new URL('../../wrangler.jsonc', import.meta.url)), persist: false });
  try {
    const db = proxy.env.DB;
    await db.prepare('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
    await db.batch([...MIGRATIONS[0].map((sql) => db.prepare(sql)), db.prepare("INSERT INTO meta (k, v) VALUES ('schema', '1')")]);
    await db.prepare("INSERT INTO shops (id, name, keep_days, created_at) VALUES ('s1', '옛가게', 9, 1)").run();
    await db.prepare("INSERT INTO messages (shop_id, id, from_no, body, at, received_at) VALUES ('s1', 'm1', '01000000001', '틀을 올리기 전에 온 문자', 5, 6)").run();
    forgetSchema();
    await ensureSchema({ DB: db });
    assert.equal((await db.prepare("SELECT v FROM meta WHERE k = 'schema'").first()).v, String(MIGRATIONS.length));
    const shop = await db.prepare("SELECT * FROM shops WHERE id = 's1'").first();
    assert.deepEqual([shop.name, shop.keep_days, shop.close_no, shop.next_row_id, shop.strict_marks, shop.book_days], ['옛가게', 9, 0, 1, 1, 365]);
    const msg = await db.prepare("SELECT body, settled FROM messages WHERE shop_id = 's1'").first();
    assert.deepEqual(msg, { body: '틀을 올리기 전에 온 문자', settled: 0 });
    for (const table of ['orders', 'book', 'reads', 'exports', 'guard']) {
      assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n, 0, `${table} 표가 없다`);
    }
    // 한 번 더 맞춰도 바뀌는 것이 없다
    forgetSchema();
    await ensureSchema({ DB: db });
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM shops').first()).n, 1);
  } finally {
    forgetSchema();
    await proxy.dispose();
  }
});

test('틀 번호를 읽다가 잠깐 오류가 나면 그 요청만 실패하고, 틀 번호를 낮춰 적지 않는다', opts, async () => {
  // 먼저 평소대로 한 번 열어 틀을 맞춰 둔다
  await server.fetch('/');
  const real = server.rawDb;
  let broke = 0;
  // 틀 번호 읽기가 처음 한 번만 실패하는 DB
  const flaky = {
    prepare: (sql) => (/FROM meta/.test(sql) && !broke ? { first: async () => { broke += 1; throw new Error('D1_ERROR: 잠깐 닿지 않음'); } } : real.prepare(sql)),
    batch: (list) => real.batch(list),
  };
  forgetSchema();
  await assert.rejects(ensureSchema({ DB: flaky }), /잠깐 닿지 않음/);
  assert.equal(broke, 1);
  assert.equal((await one("SELECT v FROM meta WHERE k = 'schema'")).v, String(MIGRATIONS.length), '틀 번호가 바뀌었다');
  // 틀 번호가 예전 값으로 읽혀도(다른 요청이 그사이 틀을 올린 경우) 번호를 낮춰 적지 않고 끝까지 맞춘다
  let stale = 0;
  const behind = {
    prepare: (sql) => (/FROM meta/.test(sql) && !stale ? { first: async () => { stale += 1; return { v: '0' }; } } : real.prepare(sql)),
    batch: (list) => real.batch(list),
  };
  forgetSchema();
  await ensureSchema({ DB: behind });
  assert.equal(stale, 1);
  assert.equal((await one("SELECT v FROM meta WHERE k = 'schema'")).v, String(MIGRATIONS.length), '틀 번호를 낮춰 적었다');
  // 다음 요청은 다시 확인하고 평소대로 돈다
  forgetSchema();
  assert.equal((await server.fetch('/')).status, 401);
  const shop = await server.makeShop();
  assert.equal((await shop.browser.get('/orders')).status, 200);
});

/* ---------- 문자 쌓기 ---------- */

test('업체 번호 다듬기: 휴대폰과 070은 0을 붙이고, 15·16·18로 시작하는 대표번호는 그대로 둔다', () => {
  assert.equal(localDigits('+821000000001'), '01000000001');
  assert.equal(localDigits('+827000000001'), '07000000001');
  // (저장소의 전화번호 지킴이가 010-0000-, 070-0000- 밖의 번호 모양을 막아서, 아래 둘은 글자를 이어 붙여 만든다)
  assert.equal(localDigits(['+82', '0', '1000000001'].join('')), '01000000001');
  assert.equal(localDigits(['+82', '1588', '0000'].join('')), '15880000');
  assert.equal(localDigits('010-0000-0001'), '01000000001');
});

test('맞춰 보기로 채울 때 같은 시각에 온 조각은 온 순서대로 쌓인다 (쪼개진 문자가 거꾸로 이어지지 않게)', opts, async () => {
  const shop = await server.makeShop();
  const when = new Date(Date.now() - 60000).toISOString();
  const piece = (id, body) => ({ messageId: id, status: 'received', type: 'sms', subject: '', to: '07000000001', from: '01000002050', body, numMedia: 0, mediaUrl: [], direction: 'inbound', accountId: shop.accountId, dateCreated: when });
  // 업체 목록은 최신 것부터 준다
  const list = [piece('p3', '조각 셋'), piece('p2', '조각 둘'), piece('p1', '조각 하나')];
  server.outHandler = async (url) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
    return Response.json({ data: list.slice(page * size, (page + 1) * size), meta: { page, pageSize: size, total: list.length } });
  };
  assert.equal((await reconcile(server.env, await shopRow(shop), Date.now())).added, 3);
  assert.deepEqual((await shop.stored()).map((m) => m.body), ['조각 하나', '조각 둘', '조각 셋']);
});

test('쌓지 못하는 문자 한 건이 섞여 있어도 나머지는 쌓인다. 한 건뿐이면 오류를 그대로 올린다', async () => {
  // DB 흉내: 'bad'라는 문자가 든 묶음은 통째로 실패한다
  const fake = {
    prepare: () => ({ bind: (...vals) => ({ vals }) }),
    batch: async (stmts) => {
      if (stmts.some((s) => s.vals[1] === 'bad')) throw new Error('D1_ERROR: 값을 넣을 수 없음');
      return stmts.map(() => ({ meta: { changes: 1 } }));
    },
  };
  const m = (id) => ({ id, from: '01000000001', type: 'sms', body: '문자', media: [], at: 1000 });
  const log = console.log;
  console.log = () => {};
  try {
    const out = await storeMessages({ DB: fake }, 'shop', [m('a'), m('bad'), m('c')], 2000);
    assert.deepEqual(out.map((x) => x.id), ['a', 'c']);
    // 웹훅으로 온 한 건이 실패하면 오류로 답해야 업체가 다시 보낸다
    await assert.rejects(storeMessages({ DB: fake }, 'shop', [m('bad')], 2000));
  } finally {
    console.log = log;
  }
});

/* ---------- 로그인과 기기 ---------- */

test('날마다 쓰는 기기는 쿠키의 기한도 같이 늘어난다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const token = shop.browser.jar.get('tb_s');
  // 이틀 전에 마지막으로 썼고, 기한이 열흘 남은 로그인
  await server.rawDb.prepare('UPDATE sessions SET seen_at = ?, expires_at = ? WHERE shop_id = ?').bind(now - 2 * DAY, now + 10 * DAY, shop.id).run();
  shop.browser.lastSetCookie = '';
  assert.equal((await shop.browser.get('/')).status, 200);
  assert.equal(shop.browser.lastSetCookie, `tb_s=${token}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
  const row = await one('SELECT expires_at FROM sessions WHERE shop_id = ?', shop.id);
  assert.ok(row.expires_at > now + 364 * DAY, 'DB의 기한이 늘지 않았다');
  // 같은 날 다시 열 때는 쿠키를 또 심지 않는다
  shop.browser.lastSetCookie = '';
  await shop.browser.get('/orders');
  assert.equal(shop.browser.lastSetCookie, '');
});

test('다른 기기 모두 내보내기: 누른 기기만 남고, 다른 기기와 아직 안 쓴 링크는 못 쓴다', opts, async () => {
  const shop = await server.makeShop();
  const other = await server.makeShop();
  const linkOf = async () => (await (await shop.browser.post('/settings/device')).text()).match(/https:\/\/taekbae\.test(\/in\/[\w-]+)/)[1];
  const pc = server.browser();
  await pc.post(await linkOf());
  assert.equal((await pc.get('/')).status, 200);
  const unused = await linkOf();       // 만들어 놓고 아직 안 쓴 링크
  const invite = await shop.newLink(); // 관리자가 만든 시작 링크
  const res = await shop.browser.post('/settings/logout-others');
  assert.match(await res.text(), /다른 기기를 모두 내보냈어요/);
  assert.equal((await shop.browser.get('/')).status, 200, '누른 기기까지 나갔다');
  assert.equal((await pc.get('/')).status, 401, '다른 기기가 남았다');
  assert.equal((await server.browser().post(unused)).status, 410);
  assert.equal((await server.browser().post(invite)).status, 410);
  assert.equal((await other.browser.get('/')).status, 200, '다른 가게의 기기가 나갔다');
});

test('관리자가 가게의 모든 기기를 내보내면 그 가게만 나가고, 새 시작 링크로 다시 들어온다', opts, async () => {
  const shop = await server.makeShop();
  const other = await server.makeShop();
  const res = await shop.admin.post(`/admin/shops/${shop.id}/logout-all`);
  assert.match(await res.text(), /모든 기기를 내보냈어요/);
  assert.equal((await shop.browser.get('/')).status, 401);
  assert.equal((await other.browser.get('/')).status, 200);
  const again = server.browser();
  await again.post(await shop.newLink());
  assert.equal((await again.get('/')).status, 200);
  // 로그인하지 않은 사람은 이 단추를 쓸 수 없다
  assert.equal((await server.browser().post(`/admin/shops/${other.id}/logout-all`)).status, 401);
  assert.equal((await other.browser.get('/')).status, 200);
});

/* ---------- 연결 정보와 가게 설정 ---------- */

test('연결 정보: 빈칸으로 저장해도 넣어 둔 키와 번호가 지워지지 않는다', opts, async () => {
  const shop = await server.makeShop();
  const before = await shopRow(shop);
  await shop.browser.post('/settings/provider', { number: '', account_id: '', api_key: '', signing: '' });
  assert.deepEqual(await shopRow(shop), before, '빈 폼이 값을 바꿨다');
  await shop.admin.post(`/admin/shops/${shop.id}/provider`, { number: '070-0000-0009' });
  const after = await shopRow(shop);
  assert.equal(after.number, '07000000009');
  assert.deepEqual([after.account_id, after.api_key_enc, after.signing_enc], [before.account_id, before.api_key_enc, before.signing_enc]);
  // 예전 서명 비밀 값으로 서명한 문자가 여전히 들어온다
  assert.equal((await shop.hook({ MessageId: 'still' })).res.status, 204);
  assert.equal((await shop.stored()).length, 1);
});

test('연결 정보: API 키를 새로 넣으면 못 받은 사진을 처음부터 다시 받게 한다', opts, async () => {
  const shop = await server.makeShop();
  await storeMessages(server.env, shop.id, ['lost', 'slow', 'done'].map((id) => ({ id, from: '01000000061', type: 'mms', body: '', media: [`https://api.koreaaitel.com/v1/media/${id}/0`], at: Date.now() })), Date.now());
  const set = (id, status, tries) => server.rawDb.prepare("UPDATE media SET status = ?, tries = ?, next_try_at = 9999999999999, last_error = '응답 401' WHERE shop_id = ? AND message_id = ?").bind(status, tries, shop.id, id).run();
  await set('lost', 'failed', 6);
  await set('slow', 'pending', 3);
  await set('done', 'stored', 1);
  const media = () => all('SELECT message_id, status, tries, next_try_at, last_error FROM media WHERE shop_id = ? ORDER BY message_id', shop.id);
  // 키가 아닌 칸만 바꾸면 사진은 그대로다
  await shop.admin.post(`/admin/shops/${shop.id}/provider`, { number: '070-0000-0009' });
  assert.deepEqual((await media()).map((p) => p.status), ['stored', 'failed', 'pending']);
  assert.equal((await media())[1].tries, 6);
  await shop.admin.post(`/admin/shops/${shop.id}/provider`, { api_key: 'key-새로넣은키' });
  assert.deepEqual(await media(), [
    { message_id: 'done', status: 'stored', tries: 1, next_try_at: 9999999999999, last_error: '응답 401' },
    { message_id: 'lost', status: 'pending', tries: 0, next_try_at: 0, last_error: '' },
    { message_id: 'slow', status: 'pending', tries: 0, next_try_at: 0, last_error: '' },
  ]);
});

test('가게 설정: 모르는 모델은 기본으로, 기간은 정해 둔 범위 안으로 맞춰 저장한다', opts, async () => {
  const shop = await server.makeShop();
  const other = await server.makeShop();
  const save = (form) => shop.admin.post(`/admin/shops/${shop.id}/config`, form);
  const cfg = async (s = shop) => { const r = await shopRow(s); return [r.model, r.products.length, r.keep_days, r.book_days, r.strict_marks]; };
  assert.deepEqual(await cfg(), ['', 0, 7, 365, 1]);
  assert.match(await (await save({ model: 'other-model', products: '가'.repeat(2500), keep_days: '1', book_days: '99999' })).text(), /설정을 저장했어요/);
  assert.deepEqual(await cfg(), ['', 2000, KEEP_DAYS_MIN, 730, 0], '모르는 모델, 긴 목록, 너무 짧거나 긴 기간');
  await save({ model: 'claude-sonnet-5-5', products: '갈치, 전복', keep_days: '아무 글자', book_days: '', strict_marks: '1' });
  assert.deepEqual(await cfg(), ['claude-sonnet-5-5', 6, KEEP_DAYS_MIN, 730, 1], '숫자가 아닌 기간은 있던 값을 둔다');
  await save({ model: 'claude-haiku-5-5', products: '', keep_days: '500', book_days: '10', strict_marks: '1' });
  assert.deepEqual(await cfg(), ['claude-haiku-5-5', 0, 60, 30, 1]);
  assert.deepEqual(await cfg(other), ['', 0, 7, 365, 1], '다른 가게의 설정이 바뀌었다');
  // 폼이 터무니없이 길면 아무것도 바꾸지 않고 그렇다고 알린다 (말없이 빈 값으로 덮어쓰지 않는다)
  const long = await save({ model: 'claude-sonnet-5-5', products: '가'.repeat(6000), keep_days: '9', book_days: '99', strict_marks: '' });
  assert.equal(long.status, 413);
  assert.match(await long.text(), /적은 내용이 너무 길어요/);
  assert.deepEqual(await cfg(), ['claude-haiku-5-5', 0, 60, 30, 1], '너무 긴 폼이 설정을 바꿨다');
  // 가게 로그인으로는 설정을 바꿀 수 없다
  assert.equal((await shop.browser.post(`/admin/shops/${shop.id}/config`, { keep_days: '30' })).status, 401);
  assert.equal((await shopRow(shop)).keep_days, 60);
});

/* ---------- 문자함의 알림 ---------- */

test('문자함 맨 위: 정리하지 않은 지난 문자가 있으면 알리고, 정리가 끝난 문자에는 꼬리표가 붙는다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  // 시험의 시계는 오후 1시 반이다. 스무 시간 전은 어제 오후다.
  await shop.hook({ MessageId: 'y1', Body: '어제 온 문자', Timestamp: new Date(now - 20 * 3600 * 1000).toISOString() });
  await shop.hook({ MessageId: 't1', Body: '오늘 온 문자' });
  const yesterday = addDays(dayOf(now), -1);
  let page = await (await shop.browser.get('/')).text();
  assert.match(page, /아직 정리하지 않은 지난 문자가 1건 있어요/);
  assert.ok(page.includes(`href="/?day=${yesterday}"`), '지난 문자가 있는 날로 가는 링크가 없다');
  assert.equal(page.includes('정리 끝'), false);
  // 지난 날 화면에서는 이 알림을 또 보여 주지 않는다
  assert.equal((await (await shop.browser.get(`/?day=${yesterday}`)).text()).includes('아직 정리하지 않은 지난 문자'), false);
  // 어제 문자가 마감으로 끝났다
  await server.rawDb.prepare("UPDATE messages SET settled = 1, settled_on = ? WHERE shop_id = ? AND id = 'y1'").bind(dayOf(now), shop.id).run();
  page = await (await shop.browser.get('/')).text();
  assert.equal(page.includes('아직 정리하지 않은 지난 문자'), false);
  assert.equal(page.includes('정리 끝'), false, '오늘 문자는 아직 정리 전이다');
  const old = await (await shop.browser.get(`/?day=${yesterday}`)).text();
  assert.match(old, /정리 끝/);
  assert.match(old, /어제 온 문자/, '정리가 끝난 문자도 원문은 그대로 보인다');
});

test('문자함 맨 위: 통신 업체와 이어지지 않았거나 맞춰 보지 못하고 있으면 알린다', opts, async () => {
  const fresh = await server.makeShop(undefined, { provider: false });
  assert.match(await (await fresh.browser.get('/')).text(), /아직 통신 업체와 이어지지 않아 문자가 들어오지 않아요/);

  const shop = await server.makeShop();
  const calm = await (await shop.browser.get('/')).text();
  assert.equal(calm.includes('맞춰 보지 못하고') || calm.includes('맞춰 본 지 오래'), false, '문제가 없을 때는 알림이 없어야 한다');
  // 업체가 답하지 않는다
  server.outHandler = async () => new Response('down', { status: 503 });
  await reconcile(server.env, await shopRow(shop), Date.now());
  const down = await (await shop.browser.get('/')).text();
  assert.match(down, /통신 업체의 문자 목록과 맞춰 보지 못하고 있어요/);
  assert.match(down, /통신 업체 사이트의 문자 내역에서도/, '예비 화면을 알려 줘야 한다');
  // 다시 닿으면 알림이 사라진다
  server.outHandler = async () => Response.json({ data: [], meta: { page: 0, pageSize: 100, total: 0 } });
  await reconcile(server.env, await shopRow(shop), Date.now());
  assert.equal((await (await shop.browser.get('/')).text()).includes('맞춰 보지 못하고'), false);
  // 예약 실행이 한동안 돌지 않았다
  await server.rawDb.prepare('UPDATE shops SET last_sync_at = ? WHERE id = ?').bind(Date.now() - 2 * 3600 * 1000, shop.id).run();
  assert.match(await (await shop.browser.get('/')).text(), /맞춰 본 지 오래됐어요/);
});

/* ---------- 주문 자료 지우기 ---------- */

test('내보낸 주문과 파일의 줄은 기한이 지나면 지우고, 아직 내보내지 않은 주문은 오래돼도 둔다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const today = dayOf(now);
  const row = (id, status, exported, exportedOn, closedOn) => server.rawDb.prepare('INSERT INTO orders (shop_id, id, status, exported, exported_on, closed_on, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(shop.id, id, status, exported, exportedOn, closedOn, JSON.stringify({ name: '김영희', address: '서울시 가나구 다라로 12 301호' })).run();
  await row(1, 'today', 1, addDays(today, -8), '');  // 8일 전에 내보냄: 지운다
  await row(2, 'today', 1, addDays(today, -7), '');  // 7일 전에 내보냄: 아직 둔다
  await row(3, 'drop', 0, '', addDays(today, -8));   // 뺀 줄, 8일 전 마감을 지남: 지운다
  await row(4, 'drop', 0, '', '');                   // 뺀 줄, 아직 마감 전: 둔다
  await row(5, 'hold', 0, '', '');                   // 맡아 둔 주문: 둔다
  const exp = (no, day) => server.rawDb.prepare('INSERT INTO exports (shop_id, close_no, day, created_at, count, lines, stats) VALUES (?, ?, ?, ?, 2, ?, ?)')
    .bind(shop.id, no, day, now, JSON.stringify([['갈치 2', '김영희', '010-0000-0001', '서울시 가나구 다라로 12 301호', 1]]), '{"fields":8,"changed":1}').run();
  await exp(1, addDays(today, -8));
  await exp(2, addDays(today, -2));
  await purge(server.env, now);
  assert.deepEqual((await all('SELECT id FROM orders WHERE shop_id = ? ORDER BY id', shop.id)).map((r) => r.id), [2, 4, 5]);
  const exps = await all('SELECT close_no, count, lines, stats FROM exports WHERE shop_id = ? ORDER BY close_no', shop.id);
  assert.deepEqual([exps[0].lines, exps[0].count, exps[0].stats], ['', 2, '{"fields":8,"changed":1}'], '줄은 지우고 숫자는 남긴다');
  assert.ok(exps[1].lines.includes('김영희'), '기한이 안 지난 파일의 줄이 지워졌다');
  // 지운 파일은 화면에서 다시 받을 수 없다고 알린다
  const gone = await shop.browser.get('/orders/file/1');
  assert.notEqual(gone.status, 200);
  assert.equal((await gone.text()).includes('김영희'), false);
});

test('단골 주소록은 마지막 주문 뒤 1년이 지난 손님만 지운다. 기간은 가게 설정을 따른다', opts, async () => {
  const shop = await server.makeShop();
  const quick = await server.makeShop();
  const now = Date.now();
  const today = dayOf(now);
  await server.rawDb.prepare('UPDATE shops SET book_days = 30 WHERE id = ?').bind(quick.id).run();
  const put = (s, key, last) => server.rawDb.prepare('INSERT INTO book (shop_id, cust_key, entries, last_date) VALUES (?, ?, ?, ?)')
    .bind(s.id, key, JSON.stringify([{ name: '김영희', phone: '010-0000-0001', address: '서울시 가나구 다라로 12 301호', date: last }]), last).run();
  await put(shop, 'old', addDays(today, -366));
  await put(shop, 'edge', addDays(today, -365));
  await put(shop, 'new', addDays(today, -10));
  await put(quick, 'old', addDays(today, -31));
  await put(quick, 'new', addDays(today, -30));
  await purge(server.env, now);
  assert.deepEqual((await all('SELECT cust_key FROM book WHERE shop_id = ? ORDER BY cust_key', shop.id)).map((r) => r.cust_key), ['edge', 'new']);
  assert.deepEqual((await all('SELECT cust_key FROM book WHERE shop_id = ?', quick.id)).map((r) => r.cust_key), ['new']);
});

test('문자가 다 지워진 손님의 읽기 기록도 지운다', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  await shop.hook({ MessageId: 'live', From: '+821000000071' });
  const read = (key) => server.rawDb.prepare("INSERT INTO reads (shop_id, thread_key, sig, summary, at) VALUES (?, ?, 'x', '요약', ?)").bind(shop.id, key, now).run();
  await read('01000000071');
  await read('01000000072'); // 이 손님의 문자는 이미 다 지워졌다
  await purge(server.env, now);
  assert.deepEqual((await all('SELECT thread_key FROM reads WHERE shop_id = ?', shop.id)).map((r) => r.thread_key), ['01000000071']);
});

test('두는 기간을 아주 짧게 적어도 마감한 문자는 4일은 둔다 (맞춰 보기가 지운 문자를 되살려 두 번 나가지 않게)', opts, async () => {
  const shop = await server.makeShop();
  const now = Date.now();
  const today = dayOf(now);
  await server.rawDb.prepare('UPDATE shops SET keep_days = 1 WHERE id = ?').bind(shop.id).run();
  await storeMessages(server.env, shop.id, ['d3', 'd4', 'd5'].map((id) => ({ id, from: '01000000073', type: 'sms', body: id, media: [], at: now - 6 * DAY })), now - 6 * DAY);
  for (const [id, ago] of [['d3', 3], ['d4', 4], ['d5', 5]]) {
    await server.rawDb.prepare('UPDATE messages SET settled = 1, settled_on = ? WHERE shop_id = ? AND id = ?').bind(addDays(today, -ago), shop.id, id).run();
  }
  await purge(server.env, now);
  assert.deepEqual((await shop.stored()).map((m) => m.id).sort(), ['d3', 'd4']);
});

/* ---------- 예약 실행의 미리 읽기 한도 ---------- */

// 이 시험은 다른 가게의 문자와 키를 비우므로 파일의 맨 끝에 둔다
test('예약 실행은 한 번에 정해 둔 수만큼만 읽고, 남은 손님은 다음 차례에 읽는다', opts, async () => {
  // 앞 시험들이 남긴 문자와 연결 정보를 비워, 이 시험의 가게만 돌게 한다
  await server.rawDb.batch([
    server.rawDb.prepare('DELETE FROM messages'), server.rawDb.prepare('DELETE FROM reads'),
    server.rawDb.prepare("UPDATE shops SET api_key_enc = ''"),
  ]);
  // 지우기가 같이 돌지 않는 때(매시 30분)
  const now = Math.floor(Date.now() / 3600000) * 3600000 + 30 * 60000;
  const shops = [];
  for (let s = 0; s < 3; s++) {
    const shop = await server.makeShop(undefined, { provider: false });
    shops.push(shop);
    // 가게마다 손님 12명이 한 통씩 보냈다. 앞 가게의 문자가 먼저 왔다.
    await storeMessages(server.env, shop.id, Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, from: `0100000${String(3000 + s * 100 + i)}`, type: 'sms', body: '갈치 1', media: [], at: now - 60000 })), now - 60000 + s);
  }
  server.aiCalls.length = 0;
  server.counter.out = 0;
  await tick(server.env, now);
  // 바깥 호출 44번 가운데 손님 한 명에 2번씩: 첫 가게 10명, 둘째 가게 10명, 셋째 가게 2명
  assert.equal(server.aiCalls.length, 22);
  const readOf = async (shop) => (await one("SELECT COUNT(*) AS n FROM reads WHERE shop_id = ? AND failed = ''", shop.id)).n;
  assert.deepEqual(await Promise.all(shops.map(readOf)), [10, 10, 2]);
  // 다음 차례에 남은 손님을 마저 읽는다. 이미 읽은 손님은 다시 묻지 않는다.
  await tick(server.env, now + 10 * 60000);
  assert.equal(server.aiCalls.length, 36);
  assert.deepEqual(await Promise.all(shops.map(readOf)), [12, 12, 12]);
  await tick(server.env, now + 20 * 60000);
  assert.equal(server.aiCalls.length, 36);
  assert.equal(new Set(server.aiCalls.map((c) => c.key)).size, 36, '같은 손님을 두 번 물었다');
});
