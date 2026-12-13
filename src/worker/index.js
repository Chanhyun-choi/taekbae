// 서버의 들머리. 요청을 길에 따라 나누고, 예약 실행을 돌린다.
//
// 길
//   POST /hook/가게id          통신 업체가 문자를 넘겨주는 곳 (서명 확인)
//   GET  /                     문자함 (로그인한 가게의 문자만)
//   GET  /m/문자id/순번         문자에 딸린 사진 (로그인한 가게의 것만)
//   GET·POST /in/값            한 번 쓰는 시작 링크
//   /settings…                 가게 설정 (다른 기기 연결, 통신 업체 연결, 나가기)
//   /admin…                    관리자 (가게 만들기, 시작 링크 만들기)

import { ensureSchema, mediaKey } from './db.js';
import { handleHook } from './hook.js';
import { fetchMedia, reconcile, registerHook } from './provider.js';
import { seal, randomToken } from './crypto.js';
import { createSession, sessionOf, endSession, createLoginCode, peekLoginCode, useLoginCode, adminTokenOk, sameOrigin, INVITE_MS, DEVICE_MS } from './auth.js';
import { inboxPage, startPage, enterPage, settingsPage, adminLoginPage, adminPage, messagePage } from './pages.js';
import { inboxOf } from './inbox.js';
import { tick } from './jobs.js';
import { dayOf, localDigits, clean } from '../core/util.js';

// 화면에 그대로 보여 줘도 되는 사진 종류. 나머지는 내려받기로만 준다.
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/* ---------- 응답 만들기 ---------- */

// 모든 화면에 붙이는 지킴 머리글
const SECURITY = {
  // 우리 서버의 파일만 불러온다. 문자에 섞여 온 코드가 돌거나 밖으로 자료를 보내지 못한다.
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  // 시작 링크의 값이 다른 사이트로 새지 않게, 우리 화면끼리만 '어디서 왔는지'를 알린다.
  // ('no-referrer'로 하면 브라우저가 폼을 보낼 때 Origin을 null로 적어서, 옛 브라우저에서 모든 단추가 막힌다)
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',      // 손님 자료가 든 화면을 기기나 중간 서버가 저장해 두지 않게
};
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY, ...headers } });
const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { Location: to, ...SECURITY, ...headers } });
const notFound = () => html(messagePage('없는 주소예요', '주소를 다시 확인해 주세요.'), 404);

// 폼으로 온 값을 읽는다
async function formOf(request) {
  const text = await request.text();
  return text.length > 20000 ? {} : Object.fromEntries(new URLSearchParams(text));
}

const shopById = (env, id) => env.DB.prepare('SELECT * FROM shops WHERE id = ?').bind(id).first();

/* ---------- 문자함 ---------- */

async function showInbox(request, env, session, now) {
  const shop = await shopById(env, session.shop_id);
  if (!shop) return html(startPage(), 401);
  const today = dayOf(now);
  const asked = new URL(request.url).searchParams.get('day') || '';
  // 날짜가 제 모양이 아니거나 오늘보다 뒤면 오늘을 보여 준다
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked) && Number.isFinite(Date.parse(`${asked}T00:00:00+09:00`)) && asked <= today ? asked : today;
  const { items, count } = await inboxOf(env, shop.id, day);
  return html(inboxPage({ shop, day, today, items, count }));
}

// 문자에 딸린 사진 한 장. 로그인한 가게의 것만 내준다.
async function showMedia(env, session, messageId, idx) {
  const row = await env.DB.prepare("SELECT content_type FROM media WHERE shop_id = ? AND message_id = ? AND idx = ? AND status = 'stored'")
    .bind(session.shop_id, messageId, Number(idx)).first();
  if (!row) return notFound();
  const obj = await env.MEDIA.get(mediaKey(session.shop_id, messageId, Number(idx)));
  if (!obj) return notFound();
  const shown = IMAGE_TYPES.includes(row.content_type);
  return new Response(obj.body, { headers: {
    'Content-Type': shown ? row.content_type : 'application/octet-stream',
    ...(shown ? {} : { 'Content-Disposition': 'attachment' }),
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': "default-src 'none'",
  } });
}

/* ---------- 통신 업체 연결 정보 저장 (가게 설정과 관리자 화면이 같이 쓴다) ---------- */

async function saveProvider(env, shop, form, origin) {
  if (!env.SECRET_KEY) return '서버 설정에 SECRET_KEY가 없어 키를 저장할 수 없어요.';
  const sets = ['number = ?', 'account_id = ?'];
  const vals = [localDigits(form.number || ''), clean(form.account_id)];
  // 키와 서명 비밀 값은 새로 넣었을 때만 바꾼다. 잠가서 둔다.
  if (clean(form.api_key)) { sets.push('api_key_enc = ?'); vals.push(await seal(env.SECRET_KEY, clean(form.api_key))); }
  if (clean(form.signing)) { sets.push('signing_enc = ?'); vals.push(await seal(env.SECRET_KEY, clean(form.signing))); }
  await env.DB.prepare(`UPDATE shops SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, shop.id).run();
  if (!form.register) return '저장했어요.';
  const res = await registerHook(env, await shopById(env, shop.id), `${origin}/hook/${shop.id}`);
  return `저장했어요. 문자 받을 주소: ${res.note}`;
}

/* ---------- 관리자 ---------- */

async function adminView(env, origin, extra = {}) {
  const shops = (await env.DB.prepare(
    'SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.shop_id = s.id) AS messages FROM shops s ORDER BY s.created_at',
  ).all()).results;
  return html(adminPage({ shops, origin, ...extra }));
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
  if (!post) return path === '/admin' ? adminView(env, url.origin) : notFound();

  if (path === '/admin/logout') return redirect('/admin', { 'Set-Cookie': await endSession(request, env, 'admin') });
  if (path === '/admin/shops') {
    const name = clean((await formOf(request)).name).slice(0, 40);
    if (!name) return adminView(env, url.origin, { notice: '가게 이름을 적어 주세요.' });
    await env.DB.prepare('INSERT INTO shops (id, name, created_at) VALUES (?, ?, ?)').bind(randomToken(12), name, now).run();
    return adminView(env, url.origin, { notice: `${name}을(를) 더했어요.` });
  }
  const m = path.match(/^\/admin\/shops\/([\w-]+)\/(link|sync|provider)$/);
  const shop = m && await shopById(env, m[1]);
  if (!shop) return notFound();
  if (m[2] === 'link') {
    const code = await createLoginCode(env, shop.id, INVITE_MS, now);
    return adminView(env, url.origin, { link: { shopId: shop.id, url: `${url.origin}/in/${code}` }, notice: '시작 링크를 만들었어요. 이 화면을 벗어나면 다시 볼 수 없어요.' });
  }
  if (m[2] === 'sync') {
    const res = await reconcile(env, shop, now);
    await fetchMedia(env, shop, now);
    return adminView(env, url.origin, { notice: res ? res.note : '통신 업체 연결 정보가 아직 없어요.' });
  }
  return adminView(env, url.origin, { notice: await saveProvider(env, shop, await formOf(request), url.origin) });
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

  if (path === '/' && !post) return showInbox(request, env, session, now);
  const media = path.match(/^\/m\/([^/]+)\/(\d{1,2})$/);
  if (media && !post) {
    let id = '';
    try { id = decodeURIComponent(media[1]); } catch (e) { return notFound(); }
    return showMedia(env, session, id, media[2]);
  }

  if (path === '/settings' || path.startsWith('/settings/')) {
    const shop = await shopById(env, session.shop_id);
    if (!shop) return html(startPage(), 401);
    const view = (extra = {}) => html(settingsPage({ shop, hookUrl: `${url.origin}/hook/${shop.id}`, ...extra }));
    if (!post) return path === '/settings' ? view() : notFound();
    if (path === '/settings/device') return view({ deviceLink: `${url.origin}/in/${await createLoginCode(env, shop.id, DEVICE_MS, now)}` });
    if (path === '/settings/logout') return redirect('/', { 'Set-Cookie': await endSession(request, env, 'shop') });
    if (path === '/settings/provider') {
      const notice = await saveProvider(env, shop, await formOf(request), url.origin);
      return html(settingsPage({ shop: await shopById(env, shop.id), hookUrl: `${url.origin}/hook/${shop.id}`, notice }));
    }
  }
  return notFound();
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (e) {
      // 오류 내용은 서버 기록에만 남기고 화면에는 보이지 않는다. 기록에 손님 자료를 넣지 않는다.
      console.log(`오류: ${new URL(request.url).pathname.split('/').slice(0, 2).join('/')} ${String((e && e.message) || e).slice(0, 200)}`);
      return html(messagePage('잠깐 문제가 생겼어요', '조금 뒤에 다시 열어 주세요. 문자는 통신 업체 사이트의 문자 내역에서도 볼 수 있어요.'), 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, Date.now()));
  },
};
