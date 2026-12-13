// 들어오기: 한 번 쓰는 시작 링크와, 기기에 남는 로그인.
//
// 사장은 아이디와 비밀번호를 만들지 않는다. 받은 시작 링크를 한 번 누르면 그 기기에 로그인이 남는다.
// 링크는 한 번 쓰면 죽고 기한도 있어서, 나중에 새어 나가도 쓸 수 없다.
// 기기에 남는 표는 쿠키에만 있고(화면의 코드가 읽을 수 없다), DB에는 표의 지문만 둔다.

import { randomToken, sha256Hex, safeEqual } from './crypto.js';

const DAY = 24 * 3600 * 1000;
export const SESSION_MS = 365 * DAY;     // 로그인이 남는 기간. 쓰는 동안은 계속 늘어난다.
export const INVITE_MS = 24 * 3600 * 1000; // 관리자가 만든 시작 링크의 기한
export const DEVICE_MS = 10 * 60 * 1000;   // 사장이 '다른 기기에서도 보기'로 만든 링크의 기한
const COOKIE = { shop: 'tb_s', admin: 'tb_a' };

// 요청의 쿠키에서 값 하나를 꺼낸다
function cookieOf(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

// 쿠키를 심는 머리글. HttpOnly라 화면의 코드가 읽을 수 없고, Secure라 https로만 간다.
const setCookie = (kind, value, maxAgeSec) => `${COOKIE[kind]}=${value}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
export const clearCookie = (kind) => setCookie(kind, '', 0);

// 기기에 로그인을 남긴다. 돌려주는 값은 응답에 붙일 Set-Cookie 머리글이다.
export async function createSession(env, kind, shopId, now) {
  const token = randomToken(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, kind, shop_id, created_at, seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(await sha256Hex(token), kind, shopId || '', now, now, now + SESSION_MS).run();
  return setCookie(kind, token, Math.floor(SESSION_MS / 1000));
}

// 요청에 붙어 온 로그인을 확인한다. 맞으면 { kind, shop_id }를, 아니면 null을 돌려준다.
export async function sessionOf(request, env, kind, now) {
  const token = cookieOf(request, COOKIE[kind]);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare('SELECT kind, shop_id, seen_at, expires_at FROM sessions WHERE token_hash = ? AND kind = ?').bind(hash, kind).first();
  if (!row || row.expires_at <= now) return null;
  // 하루에 한 번만 '쓴 때'를 적고 기한을 늘린다 (요청마다 DB에 쓰지 않으려고)
  if (now - row.seen_at > DAY) {
    await env.DB.prepare('UPDATE sessions SET seen_at = ?, expires_at = ? WHERE token_hash = ?').bind(now, now + SESSION_MS, hash).run();
    // 기기의 쿠키도 같은 기한으로 다시 심는다. DB의 기한만 늘리면 매일 써도 처음 로그인한 지 1년 뒤에 풀린다.
    row.renew = setCookie(kind, token, Math.floor(SESSION_MS / 1000));
  }
  return row;
}

// 가게의 다른 기기를 모두 내보낸다: 남아 있는 로그인과 아직 안 쓴 시작 링크를 지운다.
// 폰을 잃어버렸거나 시작 링크가 다른 사람에게 갔을 때 쓴다.
//   keep  남겨 둘 요청(지금 누른 기기). 주지 않으면 그 가게의 모든 기기가 나간다(관리자가 누를 때).
export async function endAllSessions(env, shopId, keep) {
  const token = keep ? cookieOf(keep, COOKIE.shop) : '';
  const mine = token ? await sha256Hex(token) : '';
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE kind = 'shop' AND shop_id = ? AND token_hash <> ?").bind(shopId, mine),
    env.DB.prepare('DELETE FROM login_codes WHERE shop_id = ?').bind(shopId),
  ]);
}

// 이 기기의 로그인을 지운다
export async function endSession(request, env, kind) {
  const token = cookieOf(request, COOKIE[kind]);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  return clearCookie(kind);
}

// 한 번 쓰는 시작 링크의 값을 만든다
export async function createLoginCode(env, shopId, ttlMs, now) {
  const code = randomToken(24);
  await env.DB.prepare('INSERT INTO login_codes (code_hash, shop_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(code), shopId, now, now + ttlMs).run();
  return code;
}

// 시작 링크가 아직 살아 있는지 본다 (쓰지는 않는다). 카카오톡 같은 앱이 미리보기를 만들려고 링크를 먼저 열어도 죽지 않게 하려는 것이다.
export async function peekLoginCode(env, code, now) {
  const row = await env.DB.prepare('SELECT shop_id FROM login_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').bind(await sha256Hex(code), now).first();
  return row ? row.shop_id : '';
}

// 시작 링크를 쓴다. 한 번만 성공한다. 성공하면 가게 id를 돌려준다.
export async function useLoginCode(env, code, now) {
  const row = await env.DB.prepare('UPDATE login_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING shop_id')
    .bind(now, await sha256Hex(code), now).first();
  return row ? row.shop_id : '';
}

// 관리자 암호가 맞는지. 암호는 서버 설정의 비밀 값(ADMIN_TOKEN)이고, 짧으면 받지 않는다.
export function adminTokenOk(env, given) {
  const want = String(env.ADMIN_TOKEN || '');
  return want.length >= 24 && safeEqual(want, String(given || ''));
}

// 무언가를 바꾸는 요청(POST)이 우리 화면에서 온 것인지 본다.
// 다른 사이트가 사장의 로그인을 빌려 몰래 요청을 보내는 것을 막는다.
export function sameOrigin(request) {
  // 요즘 브라우저는 요청이 어디서 나왔는지를 스스로 적어 보낸다(Sec-Fetch-Site). 화면의 코드가 바꿀 수 없는 값이다.
  const site = request.headers.get('Sec-Fetch-Site');
  if (site) return site === 'same-origin';
  // 그 값을 보내지 않는 옛 브라우저는 Origin으로 본다. 둘 다 없으면 받지 않는다.
  const origin = request.headers.get('Origin');
  return !!origin && origin === new URL(request.url).origin;
}
