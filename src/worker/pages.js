// 화면을 만드는 부분. 서버가 완성된 HTML을 내려보낸다.
// 손님 문자는 누가 무엇을 적어 보낼지 모르는 글이다. 화면에 넣는 모든 글은 esc()를 거쳐서, 글이 코드로 돌지 못하게 한다.

import { formatPhone, digitsOf, weekdayOf, addDays } from '../core/util.js';

const KST = 9 * 3600 * 1000;

// 글자를 화면에 그대로 보이게 바꾼다 (꺾쇠와 따옴표가 HTML로 읽히지 않게)
export const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 시각을 "오전 10:02"처럼, 날짜를 "12월 14일 월요일"처럼 (한국 시각)
export function clock(ms) {
  const d = new Date(ms + KST);
  const h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, '0');
  return `${h < 12 ? '오전' : '오후'} ${h % 12 === 0 ? 12 : h % 12}:${m}`;
}
export const dayLabel = (day) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일 ${weekdayOf(day)}요일`;
const whenLabel = (ms) => (ms ? `${dayLabel(new Date(ms + KST).toISOString().slice(0, 10))} ${clock(ms)}` : '아직 없음');

// 모든 화면의 겉틀
function layout(title, body) {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0b5a7a">
<title>${esc(title)}</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icon-180.png">
<link rel="stylesheet" href="/app.css">
</head>
<body>
${body}
<script src="/app.js" defer></script>
</body>
</html>`;
}

/* ---------- 문자함 ---------- */

// 문자 한 통. m은 조각을 이은 뒤의 문자다.
function messageCard(m) {
  const digits = digitsOf(m.from);
  const phone = formatPhone(m.from);
  const photos = m.media.map((p, i) => {
    if (p.status === 'stored') return `<a class="photo" href="/m/${encodeURIComponent(p.messageId)}/${p.idx}"><img src="/m/${encodeURIComponent(p.messageId)}/${p.idx}" alt="손님이 보낸 사진 ${i + 1}" loading="lazy"></a>`;
    if (p.status === 'failed') return '<p class="hint">사진을 받지 못했어요. 통신 업체 사이트의 문자 내역에서 볼 수 있어요.</p>';
    return '<p class="hint">사진을 받는 중이에요. 조금 뒤에 새 문자 확인을 눌러 주세요.</p>';
  }).join('');
  // 길어서 나뉘어 온 문자를 이어 붙였으면 알려 주고, 나뉜 그대로도 볼 수 있게 한다
  const pieces = m.joined ? `<details class="pieces"><summary>${m.unsure ? '나뉘어 온 문자를 이어 붙였는데 순서가 확실하지 않아요. 나뉜 그대로 보기' : `길어서 ${m.parts.length}건으로 나뉘어 온 문자를 이어 붙였어요. 나뉜 그대로 보기`}</summary>${m.parts.map((p) => `<p class="piece">${esc(p.body)}</p>`).join('')}</details>` : '';
  const body = m.body ? `<p class="body">${esc(m.body)}</p>` : (m.media.length ? '' : '<p class="hint">내용이 없는 문자예요.</p>');
  return `<article class="msg">
<header><span class="phone">${esc(phone)}</span><time>${esc(clock(m.at))}</time></header>
${m.subject ? `<p class="subject">${esc(m.subject)}</p>` : ''}
${body}
${photos ? `<div class="photos">${photos}</div>` : ''}
${pieces}
<div class="acts">
<a class="btn touch" href="sms:${esc(digits)}">문자 보내기</a>
<a class="btn touch" href="tel:${esc(digits)}">전화 걸기</a>
<button class="btn plain desk" type="button" data-copy="${esc(phone)}">번호 복사</button>
</div>
</article>`;
}

// 문자함. items는 그날의 문자(이은 뒤), count는 그날 받은 문자 건수(잇기 전)다.
export function inboxPage({ shop, day, today, items, count }) {
  const isToday = day === today;
  const empty = isToday ? '오늘은 아직 온 문자가 없어요.' : '이날은 온 문자가 없어요.';
  return layout(`${shop.name} 문자함`, `<div class="top">
<h1>${esc(shop.name)}</h1>
<a class="btn small" href="/settings">설정</a>
</div>
<nav class="days">
<a class="btn small" href="/?day=${addDays(day, -1)}">전날</a>
<strong>${esc(dayLabel(day))}${isToday ? ' (오늘)' : ''}</strong>
${isToday ? '<span class="btn small off">다음날</span>' : `<a class="btn small" href="/?day=${addDays(day, 1)}">다음날</a>`}
</nav>
<p class="count">받은 문자 ${count}건${isToday ? '' : ' · <a href="/">오늘로 가기</a>'}</p>
<main${isToday ? ' data-live' : ''}>
${items.length ? items.map(messageCard).join('\n') : `<p class="empty">${empty}</p>`}
</main>
<p class="refresh"><a class="btn wide" href="/${isToday ? '' : `?day=${day}`}">새 문자 확인</a></p>
<footer>
<p>마지막으로 문자가 들어온 때: ${esc(whenLabel(shop.last_hook_at))}</p>
<p>통신 업체 목록과 맞춰 본 때: ${esc(whenLabel(shop.last_sync_at))}${shop.last_sync_note ? ` · ${esc(shop.last_sync_note)}` : ''}</p>
</footer>`);
}

/* ---------- 들어오기 ---------- */

// 로그인이 없는 기기가 열었을 때
export const startPage = (notice = '') => layout('문자함', `<div class="box">
<h1>문자함</h1>
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
<p>이 기기에서는 아직 시작하지 않았어요.</p>
<p>받은 시작 링크를 눌러 들어와 주세요. 링크가 없으면 관리자에게 새 링크를 달라고 해 주세요.</p>
<details><summary>링크를 눌러도 이 화면이 나오면</summary>
<p>받은 링크를 길게 눌러 복사한 뒤, 아래 칸에 붙여 넣고 시작하기를 눌러 주세요.</p>
<form method="post" action="/in" class="form">
<label>시작 링크<input name="link" autocomplete="off" required></label>
<button class="btn" type="submit">시작하기</button>
</form>
</details>
</div>`);

// 시작 링크를 눌렀을 때. 단추를 눌러야 링크가 쓰인다.
export const enterPage = (code, alive) => layout('문자함 시작하기', alive ? `<div class="box">
<h1>문자함 시작하기</h1>
<p>아래 단추를 누르면 이 기기에서 문자함이 열려요. 다음부터는 누르지 않아도 바로 열려요.</p>
<form method="post" action="/in/${encodeURIComponent(code)}"><button class="btn wide" type="submit">이 기기에서 시작하기</button></form>
<p class="hint">이 링크는 한 번만 쓸 수 있어요. 다른 사람에게 보내지 마세요.</p>
</div>` : `<div class="box">
<h1>쓸 수 없는 링크예요</h1>
<p>이미 썼거나 기한이 지난 링크예요. 새 링크를 받아 다시 들어와 주세요.</p>
</div>`);

/* ---------- 설정 ---------- */

// 통신 업체 연결 정보 넣는 칸. 넣은 값은 다시 보여 주지 않는다.
function providerForm(action, shop, hookUrl) {
  const set = (v) => (v ? '<span class="ok">넣어 둠</span>' : '<span class="no">아직 없음</span>');
  return `<form method="post" action="${esc(action)}" class="form">
<label>가게 주문 번호 (070)<input name="number" inputmode="numeric" autocomplete="off" value="${esc(formatPhone(shop.number))}"></label>
<label>통신 업체 계정 ID<input name="account_id" autocomplete="off" value="${esc(shop.account_id)}"></label>
<label>API 키 ${set(shop.api_key_enc)}<input name="api_key" type="password" autocomplete="off" placeholder="바꿀 때만 넣어요"></label>
<label>웹훅 서명 비밀 값 ${set(shop.signing_enc)}<input name="signing" type="password" autocomplete="off" placeholder="바꿀 때만 넣어요"></label>
<label class="check"><input type="checkbox" name="register" value="1" checked> 저장하면서 문자 받을 주소를 통신 업체에 등록하기</label>
<button class="btn" type="submit">저장</button>
</form>
<p class="hint">문자 받을 주소: <code>${esc(hookUrl)}</code></p>`;
}

export function settingsPage({ shop, hookUrl, deviceLink, notice }) {
  return layout('설정', `<div class="top"><h1>설정</h1><a class="btn small" href="/">문자함으로</a></div>
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
<section class="box">
<h2>다른 기기에서도 보기</h2>
<p>폰과 PC에서 같은 문자함을 볼 수 있어요. 링크를 만들어 그 기기에서 열어 주세요. 링크는 10분 동안, 한 번만 쓸 수 있어요.</p>
${deviceLink ? `<p class="link"><code>${esc(deviceLink)}</code></p><button class="btn" type="button" data-copy="${esc(deviceLink)}">링크 복사</button>` : '<form method="post" action="/settings/device"><button class="btn" type="submit">링크 만들기</button></form>'}
</section>
<section class="box">
<h2>통신 업체 연결</h2>
<p>문자가 들어오려면 가게의 통신 업체 계정과 이어져 있어야 해요. 처음에 한 번만 하면 돼요. ${shop.api_key_enc && shop.signing_enc ? '<span class="ok">지금 이어져 있어요.</span>' : '<span class="no">아직 이어지지 않았어요.</span>'}</p>
<details${notice ? ' open' : ''}><summary>연결 정보 넣기·바꾸기</summary>
<p class="hint">키는 서버에만 두고 화면에 다시 보여 주지 않아요.</p>
${providerForm('/settings/provider', shop, hookUrl)}
</details>
</section>
<section class="box">
<h2>이 기기에서 나가기</h2>
<p>나가면 이 기기에서는 시작 링크를 다시 받아야 문자함이 열려요.</p>
<form method="post" action="/settings/logout"><button class="btn plain" type="submit">나가기</button></form>
</section>`);
}

/* ---------- 관리자 ---------- */

export const adminLoginPage = (notice) => layout('관리자', `<div class="box">
<h1>관리자</h1>
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
<form method="post" action="/admin/login" class="form">
<label>관리자 암호<input name="token" type="password" autocomplete="off"></label>
<button class="btn" type="submit">들어가기</button>
</form>
</div>`);

export function adminPage({ shops, origin, link, notice }) {
  const shopBox = (s) => `<section class="box">
<h2>${esc(s.name)}</h2>
<p>받은 문자 ${s.messages}건 · 마지막으로 들어온 때: ${esc(whenLabel(s.last_hook_at))}</p>
<p>맞춰 본 때: ${esc(whenLabel(s.last_sync_at))}${s.last_sync_note ? ` · ${esc(s.last_sync_note)}` : ''}</p>
${link && link.shopId === s.id ? `<p class="link">시작 링크 (24시간, 한 번): <code>${esc(link.url)}</code></p><button class="btn" type="button" data-copy="${esc(link.url)}">링크 복사</button>` : ''}
<div class="row">
<form method="post" action="/admin/shops/${esc(s.id)}/link"><button class="btn" type="submit">시작 링크 만들기</button></form>
<form method="post" action="/admin/shops/${esc(s.id)}/sync"><button class="btn plain" type="submit">지금 맞춰 보기</button></form>
</div>
<details><summary>통신 업체 연결</summary>${providerForm(`/admin/shops/${s.id}/provider`, s, `${origin}/hook/${s.id}`)}</details>
</section>`;
  return layout('관리자', `<div class="top"><h1>관리자</h1><form method="post" action="/admin/logout"><button class="btn small" type="submit">나가기</button></form></div>
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
${shops.map(shopBox).join('\n')}
<section class="box">
<h2>가게 더하기</h2>
<form method="post" action="/admin/shops" class="form">
<label>가게 이름<input name="name" autocomplete="off" required maxlength="40"></label>
<button class="btn" type="submit">더하기</button>
</form>
</section>`);
}

// 짧은 알림 화면 (없는 주소, 오류 등)
export const messagePage = (title, text) => layout(title, `<div class="box"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a class="btn" href="/">문자함으로</a></p></div>`);
