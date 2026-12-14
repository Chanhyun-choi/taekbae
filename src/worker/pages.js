// 화면을 만드는 부분. 서버가 완성된 HTML을 내려보낸다.
// 손님 문자는 누가 무엇을 적어 보낼지 모르는 글이다. 화면에 넣는 모든 글은 esc()를 거쳐서, 글이 코드로 돌지 못하게 한다.
// 여기에는 겉틀, 문자 보여 주기, 문자함, 들어오기, 설정, 관리자 화면이 있다. 주문 화면은 orderpages.js에 있다.

import { formatPhone, digitsOf, weekdayOf, addDays, isPasted } from '../core/util.js';

const KST = 9 * 3600 * 1000;
// 주소록 채우기에 한 번에 올리는 엑셀 수 (src/worker/bookimport.js의 MAX_BOOK_FILES와 같은 값)
const BOOK_FILES_MAX = 20;

// 글자를 화면에 그대로 보이게 바꾼다 (꺾쇠와 따옴표가 HTML로 읽히지 않게)
export const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 시각을 "오전 10:02"처럼, 날짜를 "12월 14일 월요일"처럼 (한국 시각)
export function clock(ms) {
  const d = new Date(ms + KST);
  const h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, '0');
  return `${h < 12 ? '오전' : '오후'} ${h % 12 === 0 ? 12 : h % 12}:${m}`;
}
export const dayLabel = (day) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일 ${weekdayOf(day)}요일`;
export const dayOfMs = (ms) => new Date(ms + KST).toISOString().slice(0, 10);
export const whenLabel = (ms) => (ms ? `${dayLabel(dayOfMs(ms))} ${clock(ms)}` : '아직 없음');

// 모든 화면의 겉틀
export function layout(title, body) {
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

// 가게 화면의 맨 위: 가게 이름, 설정, 그리고 두 화면(문자함, 주문 정리)을 오가는 줄
export function topBar(shop, here) {
  const tab = (key, href, label) => `<a href="${href}"${here === key ? ' class="on" aria-current="page"' : ''}>${label}</a>`;
  return `<div class="top">
<h1>${esc(shop.name)}</h1>
<a class="btn small" href="/settings">설정</a>
</div>
<nav class="tabs">${tab('inbox', '/', '문자함')}${tab('orders', '/orders', '주문 정리')}</nav>`;
}

/* ---------- 문자 보여 주기 (문자함과 주문 화면이 같이 쓴다) ---------- */

// 손님 번호를 화면에 보일 모양으로. 번호가 없으면 '번호 없음'.
export const whoLabel = (from) => (digitsOf(from) ? formatPhone(from) : '번호 없음');
// 손님 문자 묶음의 이름: 번호, 또는 사장이 붙여 넣은 글이면 그렇다고 적는다
export const threadLabel = (thread) => (thread.shots ? '올린 캡처' : thread.pasted ? '붙여 넣은 글' : whoLabel(thread.phone));

// 문자 한 통의 내용: 제목, 본문, 사진, 나뉘어 온 조각. m은 조각을 이은 뒤의 문자다.
export function messageBody(m) {
  const media = m.media || [];
  const photos = media.map((p, i) => {
    if (p.status === 'stored') return `<a class="photo" href="/m/${encodeURIComponent(p.messageId)}/${p.idx}"><img src="/m/${encodeURIComponent(p.messageId)}/${p.idx}" alt="${m.type === 'shot' ? '올린 캡처' : '손님이 보낸 사진'} ${i + 1}" loading="lazy"></a>`;
    if (p.status === 'failed') return '<p class="hint">사진을 받지 못했어요. 통신 업체 사이트의 문자 내역에서 볼 수 있어요.</p>';
    // 받다가 한 번 실패한 사진은 '받는 중'이라고 하지 않는다 (계속 기다리게 만들지 않게)
    if (p.stuck) return '<p class="hint">사진을 아직 받지 못했어요. 다시 받아 보고 있어요. 급하면 통신 업체 사이트의 문자 내역에서 볼 수 있어요.</p>';
    if (p.status === 'pending') return '<p class="hint">사진을 받는 중이에요. 조금 뒤에 다시 열어 주세요.</p>';
    return '<p class="hint">사진이 있던 문자예요.</p>'; // 정리가 끝난 문자의 사진은 여기서 다시 보여 주지 않는다
  }).join('');
  // 길어서 나뉘어 온 문자를 이어 붙였으면 알려 주고, 나뉜 그대로도 볼 수 있게 한다
  const pieces = m.joined ? `<details class="pieces"><summary>${m.unsure ? '나뉘어 온 문자를 이어 붙였는데 순서가 확실하지 않아요. 나뉜 그대로 보기' : `길어서 ${m.parts.length}건으로 나뉘어 온 문자를 이어 붙였어요. 나뉜 그대로 보기`}</summary>${m.parts.map((p) => `<p class="piece">${esc(p.body)}</p>`).join('')}</details>` : '';
  // 사진 문자인데 사진 주소가 오지 않은 경우를 알린다 (통신 업체가 사진 없이 넘긴 것이라 우리 쪽에서는 받을 길이 없다)
  const lost = m.type === 'mms' && !media.length ? '<p class="hint">사진 문자인데 사진이 같이 오지 않았어요. 통신 업체 사이트의 문자 내역에서 확인해 주세요.</p>' : '';
  const body = m.body ? `<p class="body">${esc(m.body)}</p>` : (media.length || lost ? '' : '<p class="hint">내용이 없는 문자예요.</p>');
  return `${m.subject ? `<p class="subject">${esc(m.subject)}</p>` : ''}
${body}
${photos ? `<div class="photos">${photos}</div>` : ''}${lost}
${pieces}`;
}

// 손님에게 연락하는 단추. 폰에서는 문자앱과 전화가 손님 번호가 채워진 채로 열리고, PC에서는 번호를 복사한다.
export function contactButtons(from) {
  const digits = digitsOf(from), phone = formatPhone(from);
  if (digits.length < 8) return ''; // 번호가 아닌 것(붙여 넣은 글 등)에는 단추를 달지 않는다
  return `<div class="acts">
<a class="btn touch" href="sms:${esc(digits)}">문자 보내기</a>
<a class="btn touch" href="tel:${esc(digits)}">전화 걸기</a>
<button class="btn plain desk" type="button" data-copy="${esc(phone)}">번호 복사</button>
</div>`;
}

/* ---------- 문자함 ---------- */

// 문자 한 통
function messageCard(m) {
  // 사장이 붙여 넣은 글과 올린 캡처는 보낸 번호가 없다. 번호 자리에 그렇다고 적고 단추는 달지 않는다.
  const pasted = isPasted(m.type);
  return `<article class="msg">
<header><span class="phone">${m.type === 'shot' ? '올린 캡처' : pasted ? '붙여 넣은 글' : esc(whoLabel(m.from))}</span><time>${m.settled ? '<span class="tag">정리 끝</span> ' : ''}${esc(clock(m.at))}</time></header>
${messageBody(m)}
${pasted ? '' : contactButtons(m.from)}
</article>`;
}

// 문자가 제대로 들어오고 있는지 맨 위에 알릴 말. 문제가 없으면 빈 글자.
function healthNotice(shop, now) {
  const where = '통신 업체 사이트의 문자 내역에서도 문자를 볼 수 있어요.';
  if (!shop.api_key_enc || !shop.signing_enc) return `<p class="notice">아직 통신 업체와 이어지지 않아 문자가 들어오지 않아요. <a href="/settings">설정</a>에서 이어 주세요.</p>`;
  if (/^맞춰 보지 못함/.test(shop.last_sync_note || '')) return `<p class="notice">통신 업체의 문자 목록과 맞춰 보지 못하고 있어요. 빠진 문자가 있을 수 있어요. ${where}</p>`;
  if (shop.last_sync_at && now - shop.last_sync_at > 40 * 60 * 1000) return `<p class="notice">통신 업체의 문자 목록과 맞춰 본 지 오래됐어요(${esc(whenLabel(shop.last_sync_at))}). 빠진 문자가 있을 수 있어요. ${where}</p>`;
  // 맞춰 보기가 "빠진 문자 없음"이라고 하지 못한 까닭들. 여럿이면 모두 알린다 (전에는 하나만 골라 까닭을 틀리게 말했다. 12-14 여섯 번째 검증)
  const note = shop.last_sync_note || '';
  const why = [];
  // 최근 문자가 너무 많아 업체 목록을 끝까지 맞춰 보지 못했다 (한 번에 500건까지 본다). 맨 아래 작은 글에만 두지 않고 여기서도 알린다 (12-14 네 번째 검증)
  if (/문자가 많아 최근 \d+일을 끝까지 보지 못함/.test(note)) why.push('최근 문자가 많아서 통신 업체의 문자 목록과 끝까지 맞춰 보지 못했어요.');
  // 업체 목록의 쪽을 넘겨도 같은 문자만 나왔다 (업체가 쪽 번호를 다르게 센다. 12-14 여섯 번째 검증)
  if (/쪽을 넘겨 보지 못해/.test(note)) why.push('통신 업체의 문자 목록을 끝까지 넘겨 보지 못했어요.');
  // 업체 목록의 둘째 쪽부터를 받지 못해 거기서 멈췄다 (12-14 여덟 번째 검증)
  if (/쪽을 받지 못해/.test(note)) why.push('통신 업체의 문자 목록을 중간까지만 받아 왔어요.');
  // 업체 목록에 이 프로그램이 알아보지 못한 모양의 문자가 있었다 (업체가 목록의 모양을 바꿨을 수 있다. 12-14 다섯 번째 검증)
  if (/알아보지 못한 문자/.test(note)) why.push('통신 업체의 문자 목록에 이 프로그램이 알아보지 못한 문자가 있어요.');
  // 서버에는 있는 최근 문자가 업체 목록에 없었다: 업체 목록을 다 보지 못한 것이다 (목록의 모양이 문서와 다를 때. 12-14 일곱 번째 검증)
  if (/업체 목록에 보이지 않음/.test(note)) why.push('통신 업체의 문자 목록을 다 보지 못한 것 같아요.');
  // 업체 목록에서 찾은 빠진 문자를 서버에 쌓지 못했다 (12-14 일곱 번째 검증)
  if (/건은 쌓지 못함/.test(note)) why.push('통신 업체의 문자 목록에서 찾은 빠진 문자 가운데 쌓지 못한 것이 있어요.');
  if (why.length) return `<p class="notice">${why.join(' ')} 빠진 문자가 있을 수 있어요. ${where}</p>`;
  return '';
}

// 문자함. items는 그날의 문자(이은 뒤), count는 그날 받은 문자 건수(잇기 전)다.
// older는 아직 정리하지 않은 지난 문자 { n(건수), day(가장 오래된 날) }다. 오늘 화면에서만 알린다.
export function inboxPage({ shop, day, today, items, count, pasted, shots, older, now }) {
  const isToday = day === today;
  const empty = isToday ? '오늘은 아직 온 문자가 없어요.' : '이날은 온 문자가 없어요.';
  const olderNote = isToday && older && older.n
    ? `<p class="notice">아직 정리하지 않은 지난 문자가 ${older.n}건 있어요. 이 화면에는 오늘 온 문자만 보여요. <a href="/?day=${esc(older.day)}">${esc(dayLabel(older.day))} 문자 보기</a> · <a href="/orders">주문 정리에서 모아 보기</a></p>` : '';
  // 길어서 나뉘어 온 문자는 이어서 한 통으로 보여 주므로, 받은 건수와 보이는 통 수가 다를 수 있다. 다르면 까닭을 적는다.
  const shown = items.filter((m) => m.type !== 'paste' && m.type !== 'shot').length;
  const joinedNote = shown < count ? ` (길어서 나뉘어 온 문자는 이어 붙여서 ${shown}통으로 보여요)` : '';
  return layout(`${shop.name} 문자함`, `${topBar(shop, 'inbox')}
${healthNotice(shop, now)}${olderNote}
<nav class="days">
<a class="btn small" href="/?day=${addDays(day, -1)}">전날</a>
<strong>${esc(dayLabel(day))}${isToday ? ' (오늘)' : ''}</strong>
${isToday ? '<span class="btn small off">다음날</span>' : `<a class="btn small" href="/?day=${addDays(day, 1)}">다음날</a>`}
</nav>
<p class="count">받은 문자 ${count}건${joinedNote}${pasted ? ` · 붙여 넣은 글 ${pasted}건` : ''}${shots ? ` · 올린 캡처 ${shots}건` : ''}${isToday ? '' : ' · <a href="/">오늘로 가기</a>'}</p>
<main${isToday ? ' data-live' : ''}>
${items.length ? items.map(messageCard).join('\n') : `<p class="empty">${empty}</p>`}
</main>
<p class="refresh"><a class="btn wide" href="/${isToday ? '' : `?day=${day}`}">새 문자 확인</a></p>
<p class="hint">택배를 보내기 전에 <a href="/orders">주문 정리</a>에서 주문을 확인하고 대한통운 파일을 만들어요.</p>
<footer>
<p>마지막으로 문자가 들어온 때: ${esc(whenLabel(shop.last_hook_at))}</p>
<p>빠진 문자가 없는지 통신 업체와 맞춰 본 때: ${shop.last_sync_at ? esc(whenLabel(shop.last_sync_at)) : '아직 맞춰 보지 않았어요 (10분마다 저절로 맞춰 봐요)'}${shop.last_sync_note ? ` · ${esc(shop.last_sync_note)}` : ''}</p>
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
// 통신 업체와 이어졌는지 한 줄. 키와 서명 비밀 값을 넣었다는 것만으로 '이어져 있어요'라고 하지 않고,
// 웹훅으로 문자가 실제로 들어온 적이 있는지로 말한다 (전에는 주소를 등록하지 못했는데도 '지금 이어져 있어요'가 떴다. 12-14 9차 검증)
function linkState(shop) {
  if (!shop.api_key_enc || !shop.signing_enc) return '<span class="no">아직 이어지지 않았어요.</span>';
  if (shop.last_hook_at) return `<span class="ok">지금 이어져 있어요.</span> 마지막으로 문자가 들어온 때: ${esc(whenLabel(shop.last_hook_at))}`;
  return '<span class="no">연결 정보는 넣었지만, 통신 업체에서 문자가 넘어온 적이 아직 없어요.</span> 아래 문자 받을 주소를 통신 업체에 등록했는지 보고, 가게 번호로 시험 문자를 보내 확인해 주세요. 그동안 문자는 10분마다 통신 업체의 목록과 맞춰 보면서 들어와요.';
}

// 통신 업체가 보낸 웹훅을 쌓지 않고 넘겼으면(서명이 맞지 않음 같은 것) 그 때와 까닭. 그 뒤로 문자가 제대로 들어왔으면 보이지 않는다.
function hookMiss(shop) {
  if (!shop.hook_miss_at || (shop.last_hook_at && shop.last_hook_at > shop.hook_miss_at)) return '';
  return `<p class="no">통신 업체에서 온 웹훅을 받지 못했어요 (${esc(whenLabel(shop.hook_miss_at))}): ${esc(shop.hook_miss_note)}</p>`;
}

function providerForm(action, shop, hookUrl) {
  const set = (v) => (v ? '<span class="ok">넣어 둠</span>' : '<span class="no">아직 없음</span>');
  return `<form method="post" action="${esc(action)}" class="form">
<label>가게 주문 번호 (070)<input name="number" inputmode="numeric" autocomplete="off" value="${esc(formatPhone(shop.number))}"></label>
<label>통신 업체 계정 ID<input name="account_id" autocomplete="off" value="${esc(shop.account_id)}"></label>
<label>API 키 ${set(shop.api_key_enc)}<input name="api_key" type="password" autocomplete="off" placeholder="바꿀 때만 넣어요"></label>
<label>웹훅 서명 비밀 값 ${set(shop.signing_enc)}<input name="signing" type="password" autocomplete="off" placeholder="바꿀 때만 넣어요"></label>
<label class="check"><input type="checkbox" name="register" value="1" checked> 저장하면서 문자 받을 주소를 통신 업체에 등록하기</label>
<label>주소 등록에만 쓸 키 (처음 한 번, 저장하지 않아요)<input name="reg_key" type="password" autocomplete="off" placeholder="권한이 '전체 권한'인 키"></label>
<button class="btn" type="submit">저장</button>
</form>
<p class="hint">문자 받을 주소: <code>${esc(hookUrl)}</code> <button class="btn small" type="button" data-copy="${esc(hookUrl)}">주소 복사</button></p>
<p class="hint">문자 받을 주소는 처음에 한 번만 등록해요. 권한을 골라 발급한 API 키로는 등록할 수 없어서, 통신 업체 화면에서 권한을 '전체 권한'으로 고른 키를 하나 더 발급해 '주소 등록에만 쓸 키' 칸에 넣고 저장해 주세요. 그 키는 저장하지 않아요. '등록했어요'나 '이미 등록돼 있어요'가 나오면 통신 업체 화면에서 그 키를 폐기해 주세요.</p>`;
}

// 전화번호로 찾은 손님 한 명의 주소들과, 그 번호의 주소를 지우는 단추.
// 주소마다 이름, 받는 분 번호, 주소, 기억한 날을 보여 준다. 다른 손님이 이 번호로 보낸 주소에는 누가 보낸 것인지 적는다.
function foundBox(found, shop) {
  const items = found.list.map((e) => `<li><b>${esc(e.name || '이름 없음')}</b> ${esc(e.phone)}<br>${esc(e.address)}<br><span class="hint">${e.date ? `기억한 날 ${esc(e.date)}` : '기억한 날 모름 (지난 엑셀에서 읽음)'}</span>${e.via ? `<br><span class="hint">${esc(e.via)} 손님이 이 번호로 보낸 주소</span>` : ''}</li>`).join('\n');
  return `<section class="box found">
<h2>${esc(found.phone)} 번호로 기억한 주소</h2>
<ul>
${items}
</ul>
<form method="post" action="/settings/book-drop" class="form">
<input type="hidden" name="phone" value="${esc(found.phone)}">
<div class="row"><button class="btn plain" type="submit">이 주소 ${esc(found.list.length)}개 지우기</button></div>
</form>
<p class="hint">지우면 되돌릴 수 없어요. 이미 주문에 채워 둔 주소는 그대로 남아요. 이 손님이 다시 주문하면 그때 보낸 주소는 다시 기억해요. 문자와 주문은 엑셀 파일을 만든 뒤 ${esc(shop.keep_days)}일이 지나면 저절로 지워져요.</p>
</section>`;
}

//   bookCount   지금 주소록에 기억한 손님 수
//   bookNotice  주소록을 채우거나 지운 뒤의 알림
//   bookFound   전화번호로 찾은 손님 한 명의 주소들 { phone, list }. 알림 바로 아래에 보여 주고 지우는 단추를 둔다
export function settingsPage({ shop, hookUrl, deviceLink, notice, bookCount = 0, bookNotice = '', bookFound = null }) {
  return layout('설정', `<div class="top"><h1>설정</h1><a class="btn small" href="/">문자함으로</a></div>
${notice || bookNotice ? `<p class="notice">${esc(notice || bookNotice)}</p>` : ''}
${bookFound ? foundBox(bookFound, shop) : ''}
<section class="box">
<h2>다른 기기에서도 보기</h2>
<p>폰과 PC에서 같은 문자함을 볼 수 있어요. 링크를 만들어 그 기기에서 열어 주세요. 링크는 10분 동안, 한 번만 쓸 수 있어요.</p>
${deviceLink ? `<p class="link"><code>${esc(deviceLink)}</code></p><button class="btn" type="button" data-copy="${esc(deviceLink)}">링크 복사</button>` : '<form method="post" action="/settings/device"><button class="btn" type="submit">링크 만들기</button></form>'}
</section>
<section class="box">
<h2>통신 업체 연결</h2>
<p>문자가 들어오려면 가게의 통신 업체 계정과 이어져 있어야 해요. 처음에 한 번만 하면 돼요. ${linkState(shop)}</p>
${hookMiss(shop)}
<details${notice ? ' open' : ''}><summary>연결 정보 넣기·바꾸기</summary>
<p class="hint">키는 서버에만 두고 화면에 다시 보여 주지 않아요.</p>
${providerForm('/settings/provider', shop, hookUrl)}
</details>
</section>
<section class="box">
<h2>단골 주소록</h2>
<p>단골이 품목만 보내도 지난번에 보낸 주소를 찾아 채워 줘요. 주문을 내보낼 때마다 저절로 쌓여요. ${bookCount ? `지금 기억한 손님은 ${esc(bookCount)}명이에요.` : '아직 기억한 손님이 없어요.'}</p>
<details><summary>지난 대한통운 엑셀로 채우기</summary>
<p class="hint">전에 대한통운에 올린 엑셀 파일(.xlsx)을 올리면 받는 분의 이름, 전화번호, 주소를 주소록에 넣어요. 한 번에 ${BOOK_FILES_MAX}개까지 올릴 수 있어요. 파일 이름에 날짜(20261201)가 있으면 그 날짜로, 없으면 오늘 날짜로 기억해요. 이미 읽어 둔 주문에는 저절로 채워지지 않아요. 주소가 빈 주문에 '지난번 주소' 단추가 나오니 눌러서 채워 주세요.</p>
<form method="post" action="/settings/book" enctype="multipart/form-data" class="form" data-wait="읽는 중이에요…">
<label>엑셀 파일<input type="file" name="files" accept=".xlsx" multiple required></label>
<div class="row"><button class="btn" type="submit">주소록에 넣기</button></div>
</form>
</details>
<details><summary>손님 한 명의 주소 찾기·지우기</summary>
<p class="hint">손님이 자기 정보를 보여 달라거나 지워 달라고 할 때 써요. 전화번호를 넣으면 그 번호로 기억한 주소를 보여 줘요. 지우는 것은 그다음에 골라요.</p>
<form method="post" action="/settings/book-find" class="form">
<label>손님 전화번호<input name="phone" inputmode="tel" autocomplete="off" required></label>
<div class="row"><button class="btn" type="submit">찾기</button></div>
</form>
</details>
<details><summary>주소록 모두 지우기</summary>
<p class="hint">기억한 손님의 이름, 전화번호, 주소를 모두 지워요. 되돌릴 수 없어요. 이미 주문에 채워 둔 주소는 그대로 남아요.</p>
<form method="post" action="/settings/book-clear" class="form">
<label class="check"><input type="checkbox" name="sure" value="1" required> 모두 지울게요</label>
<div class="row"><button class="btn plain" type="submit">주소록 모두 지우기</button></div>
</form>
</details>
</section>
<section class="box">
<h2>이 기기에서 나가기</h2>
<p>나가면 이 기기에서는 시작 링크를 다시 받아야 문자함이 열려요.</p>
<form method="post" action="/settings/logout"><button class="btn plain" type="submit">나가기</button></form>
</section>
<section class="box">
<h2>다른 기기 모두 내보내기</h2>
<p>폰을 잃어버렸거나 시작 링크가 다른 사람에게 갔을 때 눌러 주세요. 이 기기만 남고, 다른 기기와 아직 안 쓴 링크는 모두 쓸 수 없게 돼요.</p>
<form method="post" action="/settings/logout-others"><button class="btn plain" type="submit">다른 기기 모두 내보내기</button></form>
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

// 가게별 설정 칸: 읽는 모델, 품목 표기 목록, 보관 기간, 빨간 표시가 남으면 마감을 막을지
function configForm(s, models, defaultModel) {
  const picked = models.includes(s.model) ? s.model : defaultModel;
  return `<form method="post" action="/admin/shops/${esc(s.id)}/config" class="form">
<label>읽는 AI 모델<select name="model">${models.map((m) => `<option value="${esc(m)}"${m === picked ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
<label>품목 표기 목록 (AI가 품목을 이 표기로 적어요. 쉼표나 줄바꿈으로 나눠요)<textarea name="products" rows="3" maxlength="2000">${esc(s.products)}</textarea></label>
<label>내보낸 뒤 문자와 주문을 두는 날수 (4~60)<input name="keep_days" type="number" min="4" max="60" value="${esc(s.keep_days)}"></label>
<label>단골 주소록을 마지막 주문 뒤 두는 날수 (30~730)<input name="book_days" type="number" min="30" max="730" value="${esc(s.book_days)}"></label>
<label class="check"><input type="checkbox" name="strict_marks" value="1"${s.strict_marks ? ' checked' : ''}> 빨간 확인 표시가 남은 주문이 있으면 파일을 만들지 않기</label>
<button class="btn" type="submit">저장</button>
</form>`;
}

// shops의 가게마다 messages(받은 문자 수), stuck(읽지 못한 손님 수), stats(최근 30일의 마감 숫자)가 붙어 온다
export function adminPage({ shops, origin, link, notice, models, defaultModel, hasAI }) {
  const shopBox = (s) => {
    const st = s.stats || { closes: 0, rows: 0, fields: 0, changed: 0, filled: 0, manualRows: 0 };
    const rate = st.fields ? `${Math.round((st.changed / st.fields) * 1000) / 10}%` : '아직 없음';
    return `<section class="box">
<h2>${esc(s.name)}</h2>
<p>받은 문자 ${s.messages}건${s.synced ? ` (그 가운데 맞춰 보기로 채운 문자 ${s.synced}건)` : ''} · 마지막으로 문자가 들어온 때: ${esc(whenLabel(s.last_hook_at))}</p>
${hookMiss(s)}
<p>맞춰 본 때: ${esc(whenLabel(s.last_sync_at))}${s.last_sync_note ? ` · ${esc(s.last_sync_note)}` : ''}</p>
<p>최근 30일: 마감 ${st.closes}번, 내보낸 주문 ${st.rows}건 (손으로 넣은 주문 ${st.manualRows}건)</p>
<p>되돌린 비율: ${esc(rate)} (AI가 채운 칸 ${st.fields}개 가운데 사람이 고친 칸 ${st.changed}개, 빈칸을 사람이 채운 칸 ${st.filled}개)${s.stuck ? ` · <span class="no">읽지 못한 손님 ${s.stuck}명</span>` : ''}</p>
${link && link.shopId === s.id ? `<p class="link">시작 링크 (24시간, 한 번): <code>${esc(link.url)}</code></p><button class="btn" type="button" data-copy="${esc(link.url)}">링크 복사</button>` : ''}
<div class="row">
<form method="post" action="/admin/shops/${esc(s.id)}/link"><button class="btn" type="submit">시작 링크 만들기</button></form>
<form method="post" action="/admin/shops/${esc(s.id)}/sync"><button class="btn plain" type="submit">지금 맞춰 보기</button></form>
</div>
<details><summary>통신 업체 연결</summary>${providerForm(`/admin/shops/${s.id}/provider`, s, `${origin}/hook/${s.id}`)}</details>
<details><summary>가게 설정</summary>${configForm(s, models, defaultModel)}</details>
<details><summary>기기 내보내기</summary>
<p class="hint">이 가게의 모든 기기에서 로그인이 풀리고, 아직 안 쓴 시작 링크도 쓸 수 없게 돼요. 사장에게 새 시작 링크를 보내 주세요.</p>
<form method="post" action="/admin/shops/${esc(s.id)}/logout-all"><button class="btn plain" type="submit">모든 기기 내보내기</button></form>
</details>
</section>`;
  };
  return layout('관리자', `<div class="top"><h1>관리자</h1><form method="post" action="/admin/logout"><button class="btn small" type="submit">나가기</button></form></div>
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
${hasAI ? '' : '<p class="notice">서버에 AI 키(ANTHROPIC_API_KEY)가 없어요. 문자는 쌓이지만 주문으로 읽지 못해요.</p>'}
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
