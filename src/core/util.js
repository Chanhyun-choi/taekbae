// 글자, 전화번호, 주소, 날짜를 다루는 작은 도구들.
// 서버(Cloudflare Workers)와 시험(Node)에서 같이 쓰려고, 어디서나 도는 기본 기능만 쓴다.

/* ---------- 글자 ---------- */

// 앞뒤 빈칸을 뗀 글자로 바꾼다. 값이 없으면 빈 글자.
export const clean = (v) => (v == null ? '' : String(v)).trim();

// 숫자만 남긴다 (전화번호를 견줄 때 쓴다)
export const digitsOf = (v) => clean(v).replace(/\D/g, '');

// 긴 글을 가리키는 짧은 이름표. 글이 한 글자라도 다르면 값이 달라진다.
// 화면이 보여 준 것을 단추에 실어 보냈다가, 누른 순간의 것과 같은지 견주는 데 쓴다. 비밀 값을 만드는 데는 쓰지 않는다.
export function tagOf(text) {
  const t = String(text);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

/* ---------- 전화번호 ---------- */

// 통신 업체가 보내는 번호(+821000000001)를 우리가 쓰는 숫자(01000000001)로 바꾼다
export function localDigits(raw) {
  let a = clean(raw).replace(/[\s\-()]/g, '');
  if (a.startsWith('+82')) {
    const rest = a.slice(3);
    // 1588-0000 같은 대표번호(15, 16, 18로 시작하는 8자리)는 앞에 0이 없는 번호다
    a = rest.startsWith('0') || /^1[568]\d{6}$/.test(rest) ? rest : '0' + rest;
  }
  return a.replace(/\D/g, '');
}

// 010-0000-0001 모양으로 맞춘다. 전화번호처럼 생기지 않았으면 적힌 그대로 둔다.
// +82로 적힌 번호(+82 10-…)는 0으로 시작하는 번호로 바꾼다. 그대로 두면 파일과 주소록에 +82 모양으로 남아,
// 그 번호로 주소록을 찾거나 지울 때 걸리지 않는다 (12-14 네 번째 검증에서 찾음).
export function formatPhone(raw) {
  const d = /^\+\s*82/.test(clean(raw)) ? localDigits(raw) : digitsOf(raw);
  if (/^01[016789]\d{8}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  // 10자리 휴대폰 번호는 옛 번호(011, 016 등)뿐이다. 010인데 10자리면 한 자리가 빠진 것이라 그대로 둔다.
  if (/^01[16789]\d{7}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.startsWith('010')) return clean(raw); // 자릿수가 안 맞는 010 번호는 적힌 그대로 (빨간 표시로 걸린다)
  if (/^02\d{7,8}$/.test(d)) return `02-${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
  if (/^0\d{9,10}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, d.length - 4)}-${d.slice(-4)}`;
  return clean(raw);
}

// 맞는 전화번호인지: 010으로 시작하면 11자리여야 하고, 그 밖에는 0으로 시작하는 9~11자리
export const isValidPhone = (s) => {
  const d = digitsOf(s);
  return d.startsWith('010') ? /^010\d{8}$/.test(d) : /^0\d{8,10}$/.test(d);
};

/* ---------- 주소 ---------- */

// 주소처럼 생겼는지 대강 본다: 어느 정도 길고, 숫자가 있고, 시·군·구·로·길 같은 글자가 있어야 한다
export const looksLikeAddress = (s) => {
  const t = clean(s);
  return t.replace(/\s/g, '').length >= 8 && /\d/.test(t) && /[시군구도읍면동리로길]/.test(t);
};

/* ---------- 날짜 (한국 시각 기준) ---------- */

// 서버는 세계 표준시로 돈다. 가게의 '오늘'은 한국 날짜여야 해서 9시간을 더해 계산한다.
const KST = 9 * 3600 * 1000;
export const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

// 시각(밀리초)을 한국 날짜 YYYY-MM-DD로
export const dayOf = (ms) => new Date(ms + KST).toISOString().slice(0, 10);
// 시각(밀리초)을 한국 시각 HH:MM으로
export const timeOf = (ms) => new Date(ms + KST).toISOString().slice(11, 16);
// 날짜 글자(YYYY-MM-DD)의 요일
export const weekdayOf = (day) => WEEK[new Date(`${day}T00:00:00Z`).getUTCDay()];
// 달력에 있는 날짜인지 (2027-02-30이나 2026-13-45 같은 것을 거른다. 모양만 보면 이런 날짜가 그대로 지나간다)
export function isRealDay(day) {
  const d = clean(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const ms = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d;
}
// 날짜 글자에 며칠을 더한다
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// AI와 사람에게 보여 줄 시각: 2026-12-14(월) 10:02
export const stampOf = (ms) => `${dayOf(ms)}(${weekdayOf(dayOf(ms))}) ${timeOf(ms)}`;

// 손님이 주문 번호로 보낸 문자가 아니라 사장이 직접 넣은 것인지: 붙여 넣은 글(paste)과 올린 캡처(shot).
// 이런 것은 보낸 번호가 없고, 번호 자리에 그 글이나 캡처의 이름표가 들어 있다.
export const isPasted = (type) => type === 'paste' || type === 'shot';
