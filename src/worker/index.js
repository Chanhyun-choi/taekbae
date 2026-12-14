// 서버의 들머리. 요청을 길에 따라 나누고, 예약 실행을 돌린다.
//
// 길
//   POST /hook/가게id          통신 업체가 문자를 넘겨주는 곳 (서명 확인)
//   GET  /                     문자함 (로그인한 가게의 문자만)
//   /orders…                   주문 정리: 미리보기, 고치기, 보류, 마감과 대한통운 파일 (orders.js)
//   GET  /m/문자id/순번         문자에 딸린 사진 (로그인한 가게의 것만)
//   GET·POST /in/값            한 번 쓰는 시작 링크
//   /settings…                 가게 설정 (다른 기기 연결, 통신 업체 연결, 나가기)
//   /admin…                    관리자 (가게 만들기, 시작 링크 만들기, 가게 설정)

import { ensureSchema, mediaKey } from './db.js';
import { handleHook } from './hook.js';
import { fetchMedia, reconcile, registerHook } from './provider.js';
import { seal, randomToken } from './crypto.js';
import { createSession, sessionOf, endSession, endAllSessions, createLoginCode, peekLoginCode, useLoginCode, adminTokenOk, sameOrigin, INVITE_MS, DEVICE_MS } from './auth.js';
import { inboxPage, startPage, enterPage, settingsPage, adminLoginPage, adminPage, messagePage } from './pages.js';
import { html, redirect, notFound, formOf, TooLong } from './http.js';
import { importBook, clearBook, bookCountOf, findInBook, dropFromBook } from './bookimport.js';
import { inboxOf } from './inbox.js';
import { handleOrders } from './orders.js';
import { MODELS, DEFAULT_MODEL, hasAI } from './reader.js';
import { tick, KEEP_DAYS_MIN } from './jobs.js';
import { dayOf, localDigits, clean } from '../core/util.js';

// 화면에 그대로 보여 줘도 되는 사진 종류. 나머지는 내려받기로만 준다.
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

const shopById = (env, id) => env.DB.prepare('SELECT * FROM shops WHERE id = ?').bind(id).first();

// 응답에 쿠키를 하나 더 붙인다 (로그인 기한을 늘릴 때 쓴다)
function withCookie(res, cookie) {
  if (!cookie) return res;
  const out = new Response(res.body, res);
  out.headers.append('Set-Cookie', cookie);
  return out;
}

/* ---------- 문자함 ---------- */

async function showInbox(request, env, session, now) {
  const shop = await shopById(env, session.shop_id);
  if (!shop) return html(startPage(), 401);
  const today = dayOf(now);
  const asked = new URL(request.url).searchParams.get('day') || '';
  // 날짜가 제 모양이 아니거나 오늘보다 뒤면 오늘을 보여 준다
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked) && Number.isFinite(Date.parse(`${asked}T00:00:00+09:00`)) && asked <= today ? asked : today;
  const { items, count, pasted, shots, older } = await inboxOf(env, shop.id, day);
  return html(inboxPage({ shop, day, today, items, count, pasted, shots, older, now }));
}

// 문자에 딸린 사진 한 장. 로그인한 가게의 것만 내준다.
// 브라우저가 사진을 간직해도 되지만, 보여 주기 전에 매번 서버에 다시 물어보게 한다(no-cache). 바뀌지 않았으면 304로 짧게 답한다.
// (하루 동안 묻지 않고 쓰게 했더니, 나간 뒤에도 그 기기에서 사진 주소를 열면 손님 이름과 주소가 든 캡처가 보였다. 12-14 검증에서 찾음)
async function showMedia(request, env, session, messageId, idx) {
  const row = await env.DB.prepare("SELECT content_type FROM media WHERE shop_id = ? AND message_id = ? AND idx = ? AND status = 'stored'")
    .bind(session.shop_id, messageId, Number(idx)).first();
  if (!row) return notFound();
  const key = mediaKey(session.shop_id, messageId, Number(idx));
  const cache = { 'Cache-Control': 'private, no-cache' };
  // 브라우저가 가진 것과 같은 사진이면 사진을 다시 보내지 않는다
  const have = request.headers.get('If-None-Match');
  if (have) {
    const head = await env.MEDIA.head(key);
    if (!head) return notFound();
    if (head.httpEtag === have) return new Response(null, { status: 304, headers: { ...cache, ETag: head.httpEtag } });
  }
  const obj = await env.MEDIA.get(key);
  if (!obj) return notFound();
  const shown = IMAGE_TYPES.includes(row.content_type);
  return new Response(obj.body, { headers: {
    'Content-Type': shown ? row.content_type : 'application/octet-stream',
    ...(shown ? {} : { 'Content-Disposition': 'attachment' }),
    'X-Content-Type-Options': 'nosniff', ...cache, ETag: obj.httpEtag, 'Content-Security-Policy': "default-src 'none'",
  } });
}

/* ---------- 통신 업체 연결 정보 저장 (가게 설정과 관리자 화면이 같이 쓴다) ---------- */

async function saveProvider(env, shop, form, origin) {
  if (!env.SECRET_KEY) return '서버 설정에 SECRET_KEY가 없어 키를 저장할 수 없어요.';
  // 칸에 값을 넣었을 때만 바꾼다. 빈칸으로 보낸 폼이 넣어 둔 값을 지우지 않게 한다.
  const sets = [], vals = [];
  // '주소 등록에만 쓸 키'(전체 권한 키). 문자 받을 주소를 등록하는 데 한 번만 쓰고 어디에도 저장하지 않는다.
  // 전체 권한 키는 문자 발송과 결제까지 되므로 서버에 두지 않는다 (12-14 관리자 결정)
  const regKey = clean(form.reg_key);
  // 같은 키를 API 키 칸에도 넣었으면 API 키 칸의 값을 저장하지 않는다 (전체 권한 키가 서버에 남지 않게)
  const apiKey = clean(form.api_key) && clean(form.api_key) !== regKey ? clean(form.api_key) : '';
  if (localDigits(form.number || '')) { sets.push('number = ?'); vals.push(localDigits(form.number)); }
  if (clean(form.account_id)) { sets.push('account_id = ?'); vals.push(clean(form.account_id)); }
  // 키와 서명 비밀 값은 잠가서 둔다
  if (apiKey) { sets.push('api_key_enc = ?'); vals.push(await seal(env.SECRET_KEY, apiKey)); }
  if (clean(form.signing)) { sets.push('signing_enc = ?'); vals.push(await seal(env.SECRET_KEY, clean(form.signing))); }
  const stmts = [];
  if (sets.length) stmts.push(env.DB.prepare(`UPDATE shops SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, shop.id));
  // 키를 새로 넣었으면 그동안 못 받은 사진을 처음부터 다시 받게 한다 (키가 틀려서 못 받은 사진이 돌아오게)
  if (apiKey) stmts.push(env.DB.prepare("UPDATE media SET status = 'pending', tries = 0, next_try_at = 0, last_error = '' WHERE shop_id = ? AND status IN ('pending', 'failed')").bind(shop.id));
  if (stmts.length) await env.DB.batch(stmts);
  const same = clean(form.api_key) && !apiKey
    ? " API 키 칸과 '주소 등록에만 쓸 키' 칸에 같은 키를 넣으셔서 API 키 칸의 값은 저장하지 않았어요. API 키 칸에는 권한을 골라 발급한 키(문자 조회)를 넣어 주세요."
    : '';
  // 등록용 키를 넣었으면 '등록하기'를 끄고 보냈어도 등록한다 (등록하려고 넣은 키다)
  if (!form.register && !regKey) return `저장했어요.${same}`;
  const res = await registerHook(env, await shopById(env, shop.id), `${origin}/hook/${shop.id}`, regKey);
  let tail = same;
  if (regKey) {
    // 등록을 마쳤으면 그 키를 업체 화면에서 폐기하게 이끈다. 못 마쳤으면 다시 할 때 그 키가 또 필요하다.
    tail += res.ok
      ? " 등록에 쓴 키는 저장하지 않았어요. 이제 통신 업체 화면의 개발자 메뉴, API 키에서 그 키(권한이 '전체 권한'인 키)를 폐기해 주세요. API 키 칸에 넣은 키는 지우지 마세요."
      : ' 등록에 쓴 키는 저장하지 않았어요. 다시 할 때는 그 키를 한 번 더 넣어 주세요.';
  } else if (res.wide) {
    // 넣어 둔 키로 웹훅 목록이 읽혔다: 권한을 고른 키는 403이므로 전체 권한 키로 보인다
    tail += " 넣어 둔 API 키로 웹훅 목록이 읽혀서 전체 권한 키로 보여요. 전체 권한 키는 문자 발송과 결제까지 되니, 권한을 골라 발급한 키(문자 조회)로 바꿔 넣고 이 키는 통신 업체 화면에서 폐기해 주세요.";
  }
  return `저장했어요. 문자 받을 주소: ${res.note}${tail}`;
}

/* ---------- 관리자 ---------- */

// 관리자 화면. 가게마다 받은 문자 수, 읽지 못한 손님 수, 최근 30일의 마감 숫자(되돌린 비율)를 같이 보여 준다.
async function adminView(env, origin, now, extra = {}) {
  const res = await env.DB.batch([
    env.DB.prepare("SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.shop_id = s.id) AS messages, (SELECT COUNT(*) FROM messages m WHERE m.shop_id = s.id AND m.source = 'sync') AS synced FROM shops s ORDER BY s.created_at"),
    env.DB.prepare("SELECT shop_id, COUNT(*) AS n FROM reads WHERE failed <> '' GROUP BY shop_id"),
    env.DB.prepare('SELECT shop_id, count, stats FROM exports WHERE created_at >= ?').bind(now - 30 * 24 * 3600 * 1000),
  ]);
  const stuck = new Map(res[1].results.map((r) => [r.shop_id, r.n]));
  const stats = new Map();
  for (const e of res[2].results) {
    const sum = stats.get(e.shop_id) || { closes: 0, rows: 0, fields: 0, changed: 0, filled: 0, manualRows: 0 };
    let st = {};
    try { st = JSON.parse(e.stats || '{}'); } catch (err) { st = {}; }
    sum.closes += 1;
    sum.rows += e.count;
    for (const k of ['fields', 'changed', 'filled', 'manualRows']) sum[k] += Number(st[k]) || 0;
    stats.set(e.shop_id, sum);
  }
  const shops = res[0].results.map((s) => ({ ...s, stuck: stuck.get(s.id) || 0, stats: stats.get(s.id) || null }));
  return html(adminPage({ shops, origin, models: MODELS, defaultModel: DEFAULT_MODEL, hasAI: hasAI(env), ...extra }));
}

// 가게 설정 저장: 읽는 모델, 품목 표기 목록, 보관 기간, 빨간 표시가 남으면 마감을 막을지
async function saveConfig(env, shop, form) {
  const within = (v, lo, hi, base) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : base; };
  await env.DB.prepare('UPDATE shops SET model = ?, products = ?, keep_days = ?, book_days = ?, strict_marks = ? WHERE id = ?').bind(
    MODELS.includes(form.model) ? form.model : '',
    clean(form.products).slice(0, 2000),
    within(form.keep_days, KEEP_DAYS_MIN, 60, shop.keep_days),
    within(form.book_days, 30, 730, shop.book_days),
    form.strict_marks === '1' ? 1 : 0,
    shop.id,
  ).run();
  return `${shop.name}의 설정을 저장했어요.`;
}

async function handleAdmin(request, env, url, now) {
  const path = url.pathname, post = request.method === 'POST';
  if (post && !sameOrigin(request)) return html(messagePage('요청을 받을 수 없어요', '화면을 새로 열어 다시 해 주세요.'), 403);
  if (post && path === '/admin/login') {
    const form = await formOf(request);
    if (!adminTokenOk(env, form.token)) return html(adminLoginPage('암호가 맞지 않아요.'), 401);
    return redirect('/admin', { 'Set-Cookie': await createSession(env, 'admin', '', now) });
  }
  const session = await sessionOf(request, env, 'admin', now);
  if (!session) return html(adminLoginPage(''), path === '/admin' && !post ? 200 : 401);
  const view = (extra) => adminView(env, url.origin, now, extra);
  if (!post) return path === '/admin' ? withCookie(await view(), session.renew) : notFound();

  if (path === '/admin/logout') return redirect('/admin', { 'Set-Cookie': await endSession(request, env, 'admin') });
  if (path === '/admin/shops') {
    const name = clean((await formOf(request)).name).slice(0, 40);
    if (!name) return view({ notice: '가게 이름을 적어 주세요.' });
    await env.DB.prepare('INSERT INTO shops (id, name, created_at) VALUES (?, ?, ?)').bind(randomToken(12), name, now).run();
    return view({ notice: `${name}을(를) 더했어요.` });
  }
  const m = path.match(/^\/admin\/shops\/([\w-]+)\/(link|sync|provider|config|logout-all)$/);
  const shop = m && await shopById(env, m[1]);
  if (!shop) return notFound();
  if (m[2] === 'link') {
    const code = await createLoginCode(env, shop.id, INVITE_MS, now);
    return view({ link: { shopId: shop.id, url: `${url.origin}/in/${code}` }, notice: '시작 링크를 만들었어요. 이 화면을 벗어나면 다시 볼 수 없어요.' });
  }
  if (m[2] === 'sync') {
    const res = await reconcile(env, shop, now);
    await fetchMedia(env, shop, now);
    return view({ notice: res ? res.note : '통신 업체 연결 정보가 아직 없어요.' });
  }
  if (m[2] === 'config') return view({ notice: await saveConfig(env, shop, await formOf(request)) });
  if (m[2] === 'logout-all') {
    await endAllSessions(env, shop.id);
    return view({ notice: `${shop.name}의 모든 기기를 내보냈어요. 새 시작 링크를 만들어 보내 주세요.` });
  }
  return view({ notice: await saveProvider(env, shop, await formOf(request), url.origin) });
}

/* ---------- 로그인한 가게의 길 ---------- */

async function handleShop(request, env, url, session, now) {
  const path = url.pathname;
  const post = request.method === 'POST';

  if (path === '/' && !post) return showInbox(request, env, session, now);
  if (path === '/orders' || path.startsWith('/orders/')) return handleOrders(request, env, url, session, now);
  const media = path.match(/^\/m\/([^/]+)\/(\d{1,2})$/);
  if (media && !post) {
    let id = '';
    try { id = decodeURIComponent(media[1]); } catch (e) { return notFound(); }
    return showMedia(request, env, session, id, media[2]);
  }

  if (path === '/settings' || path.startsWith('/settings/')) {
    const shop = await shopById(env, session.shop_id);
    if (!shop) return html(startPage(), 401);
    const view = async (extra = {}) => html(settingsPage({
      shop: extra.shop || shop, hookUrl: `${url.origin}/hook/${shop.id}`, bookCount: await bookCountOf(env, shop.id), ...extra,
    }));
    if (!post) return path === '/settings' ? view() : notFound();
    if (path === '/settings/device') return view({ deviceLink: `${url.origin}/in/${await createLoginCode(env, shop.id, DEVICE_MS, now)}` });
    if (path === '/settings/logout') return redirect('/', { 'Set-Cookie': await endSession(request, env, 'shop') });
    if (path === '/settings/logout-others') {
      await endAllSessions(env, shop.id, request);
      return view({ notice: '다른 기기를 모두 내보냈어요. 이 기기만 남았어요.' });
    }
    if (path === '/settings/provider') {
      const notice = await saveProvider(env, shop, await formOf(request), url.origin);
      return view({ shop: await shopById(env, shop.id), notice });
    }
    // 단골 주소록: 지난 엑셀로 채우기, 모두 지우기
    if (path === '/settings/book') return view({ bookNotice: await importBook(env, shop, request, now) });
    if (path === '/settings/book-clear') {
      if ((await formOf(request)).sure !== '1') return view({ bookNotice: '"모두 지울게요"에 표시한 뒤 눌러 주세요. 주소록은 바뀌지 않았어요.' });
      return view({ bookNotice: await clearBook(env, shop, now) });
    }
    // 손님 한 명: 전화번호로 찾아 보여 주고, 그 번호의 주소만 지운다 (손님이 자기 정보를 보여 달라, 지워 달라고 할 때)
    if (path === '/settings/book-find') return view(await findInBook(env, shop, (await formOf(request)).phone));
    if (path === '/settings/book-drop') return view({ bookNotice: await dropFromBook(env, shop, (await formOf(request)).phone, now) });
  }
  return notFound();
}

/* ---------- 요청 나누기 ---------- */

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const now = Date.now();
  const post = request.method === 'POST';
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response('method not allowed', { status: 405 });
  await ensureSchema(env);

  // 통신 업체가 문자를 넘겨주는 곳. 로그인이 아니라 서명으로 확인한다.
  const hook = path.match(/^\/hook\/([\w-]+)$/);
  if (hook) {
    if (!post) return new Response('method not allowed', { status: 405 });
    const shop = await shopById(env, hook[1]);
    return shop ? handleHook(request, env, ctx, shop, now) : new Response('not found', { status: 404 });
  }

  if (path === '/admin' || path.startsWith('/admin/')) return handleAdmin(request, env, url, now);

  // 한 번 쓰는 시작 링크. 열기만 해서는 쓰이지 않고, 단추를 눌러야(POST) 쓰인다.
  const enter = path.match(/^\/in\/([\w-]+)$/);
  if (enter) {
    if (!post) return html(enterPage(enter[1], !!(await peekLoginCode(env, enter[1], now))));
    if (!sameOrigin(request)) return html(messagePage('요청을 받을 수 없어요', '링크를 다시 눌러 주세요.'), 403);
    const shopId = await useLoginCode(env, enter[1], now);
    if (!shopId) return html(enterPage(enter[1], false), 410);
    return redirect('/', { 'Set-Cookie': await createSession(env, 'shop', shopId, now) });
  }

  // 시작 링크를 칸에 붙여 넣어 들어오기. 폰의 홈 화면 아이콘으로 연 화면에서는 링크를 눌러 들어올 수 없어서 둔 길이다.
  if (path === '/in' && post) {
    if (!sameOrigin(request)) return html(messagePage('요청을 받을 수 없어요', '화면을 새로 열어 다시 해 주세요.'), 403);
    const pasted = clean((await formOf(request)).link);
    const code = (pasted.match(/\/in\/([\w-]+)/) || [])[1] || (/^[\w-]+$/.test(pasted) ? pasted : '');
    const shopId = code ? await useLoginCode(env, code, now) : '';
    if (!shopId) return html(startPage('쓸 수 없는 링크예요. 이미 썼거나 기한이 지났어요.'), 410);
    return redirect('/', { 'Set-Cookie': await createSession(env, 'shop', shopId, now) });
  }

  // 여기부터는 로그인한 가게만
  const session = await sessionOf(request, env, 'shop', now);
  if (!session) return path === '/' ? html(startPage(), 401) : (post ? html(startPage(), 401) : redirect('/'));
  if (post && !sameOrigin(request)) return html(messagePage('요청을 받을 수 없어요', '화면을 새로 열어 다시 해 주세요.'), 403);
  // 로그인 기한을 늘렸으면 기기의 쿠키도 같이 늘린다. 나가기처럼 쿠키를 지우는 응답에는 붙이지 않는다.
  const res = await handleShop(request, env, url, session, now);
  return res.headers.has('Set-Cookie') ? res : withCookie(res, session.renew);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (e) {
      // 폼에 적은 글이 너무 길면 아무것도 바꾸지 않고 그렇다고 알린다
      if (e instanceof TooLong) return html(messagePage('적은 내용이 너무 길어요', '아무것도 바뀌지 않았어요. 뒤로 가서 글을 줄인 뒤 다시 저장해 주세요.'), 413);
      // 오류 내용은 서버 기록에만 남기고 화면에는 보이지 않는다. 기록에 손님 자료를 넣지 않는다.
      console.log(`오류: ${new URL(request.url).pathname.split('/').slice(0, 2).join('/')} ${String((e && e.message) || e).slice(0, 200)}`);
      return html(messagePage('잠깐 문제가 생겼어요', '조금 뒤에 다시 열어 주세요. 문자는 통신 업체 사이트의 문자 내역에서도 볼 수 있어요.'), 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, Date.now()));
  },
};
