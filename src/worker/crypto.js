// 암호 도구: 서명 확인, 비밀 값 잠그기, 로그인 표 만들기.
// 브라우저 표준 기능(Web Crypto)만 써서 Cloudflare Workers와 시험(Node) 양쪽에서 똑같이 돈다.

const enc = new TextEncoder();
const dec = new TextDecoder();

/* ---------- 글자와 바이트 바꾸기 ---------- */

export function b64(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
export function unb64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
// 주소에 넣어도 되는 모양의 Base64 (+ / = 를 쓰지 않는다)
const b64url = (bytes) => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/* ---------- 서명과 견주기 ---------- */

// HMAC-SHA256 서명을 Base64로 (통신 업체의 웹훅 서명 방식)
export async function hmacB64(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

// 두 글자가 같은지 본다. 어디서 달라졌는지에 따라 걸리는 시간이 달라지지 않게 끝까지 견준다.
// (걸리는 시간으로 비밀 값을 한 글자씩 알아내는 공격을 막는다)
export function safeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// 글자의 지문(SHA-256). 로그인 표는 지문만 DB에 둔다. DB가 새도 표 자체는 알 수 없다.
export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

// 추측할 수 없는 무작위 글자 (로그인 표, 일회용 링크, 가게 주소에 쓴다)
export function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/* ---------- 비밀 값 잠그기 ---------- */

// 가게의 통신 업체 키와 서명 비밀 값은 DB에 그대로 두지 않고 잠가서 둔다(AES-GCM).
// 여는 열쇠(SECRET_KEY)는 DB가 아니라 서버 설정의 비밀 값에만 있다. DB만 새서는 열 수 없다.
// SECRET_KEY는 32자 이상의 아무 글자다(비밀번호 생성기로 만든 긴 글자). 그 글자의 지문을 열쇠로 쓴다.
// 이 값을 바꾸면 전에 잠근 값을 열 수 없어서, 가게의 키와 서명 비밀 값을 다시 넣어야 한다.
async function masterKey(secret) {
  const text = String(secret || '');
  if (text.length < 32) throw new Error('SECRET_KEY는 32자 이상이어야 한다');
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode(text)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// 잠그기: "v1.<한 번만 쓰는 값>.<잠근 글>" 모양으로 돌려준다
export async function seal(secret, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await masterKey(secret), enc.encode(String(text)));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

// 열기. 값이 비었으면 빈 글자, 열쇠가 다르거나 글이 바뀌었으면 오류가 난다.
export async function unseal(secret, sealed) {
  if (!sealed) return '';
  const [v, iv, ct] = String(sealed).split('.');
  if (v !== 'v1' || !iv || !ct) throw new Error('잠근 값의 모양이 맞지 않는다');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await masterKey(secret), unb64(ct)));
}
