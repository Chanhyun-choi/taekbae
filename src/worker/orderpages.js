// 주문 화면: 주문 정리(미리보기), 주문 고치기·직접 넣기, 마감 결과.
// 화면에 넣는 모든 글은 esc()를 거친다. 손님 문자는 원문 그대로 보여 준다.

import { layout, esc, clock, dayLabel, dayOfMs, topBar, messageBody, contactButtons, threadLabel } from './pages.js';
import { FLAG, flagsOf, hasRed, CONFIRMABLE, FAR_SHIP_DAYS } from '../core/rows.js';
import { clean, formatPhone, weekdayOf, tagOf, addDays } from '../core/util.js';
import { seamsOf } from '../core/stitch.js';
import { twinsOf, goneOf } from '../core/shop.js';
import { likeItems, likeAddr, sameSpot, firmSpot } from '../core/dedupe.js';

// 한 번에 붙여 넣을 수 있는 글자 수
export const PASTE_MAX = 4000;
// 한 번에 올릴 수 있는 캡처 사진 수 (src/worker/shots.js의 MAX_SHOTS와 같은 값)
const SHOTS_MAX = 10;

/* ---------- 알림 글 ---------- */

// 방금 한 일을 알리는 글 (주소 뒤의 ?n=…)
function noticeOf(q) {
  const n = q.get('n') || '';
  const num = (k) => Math.max(0, parseInt(q.get(k), 10) || 0);
  if (n === 'saved') return '고친 내용을 저장했어요.';
  if (n === 'added') return '주문을 넣었어요.';
  if (n === 'addedtwin') return "주문은 넣었어요. 이미 받아 두었거나 내보낸 주문과 같은 주문일 수 있어서 빨간 표시를 붙였어요. 표시 아래의 까닭을 보고, 같은 주문이면 한쪽을 빼 주세요.";
  if (n === 'addedlatetwin') return "주문은 넣었어요. 적는 사이에 이 손님의 새 문자가 와서 AI가 읽었어요. 넣은 주문이 AI가 만든 주문과 같은 주문일 수 있어서 빨간 표시를 붙였어요. 같은 주문이면 한쪽을 빼 주세요. 새 문자가 취소나 변경이 아닌지도 봐 주세요.";
  if (n === 'addedlate') return "주문은 넣었어요. 적는 사이에 이 손님의 새 문자가 왔어요. 넣은 주문에 '이 손님의 새 문자 있음'을 붙여 두었으니, 새 문자가 취소나 변경이 아닌지 보고 표시를 눌러 주세요.";
  if (n === 'addedopen') return "주문을 넣었어요. 이 문자에 주문이 더 있으면 더 넣고, 다 넣었으면 '다 넣었어요'를 눌러 주세요.";
  if (n === 'addeddone') return '주문을 넣었고, 그 문자는 정리했어요.';
  if (n === 'addeddonerow') return "주문을 넣었고, 그 문자는 정리했어요. 그런데 이 손님에게는 먼저 읽어 둔 주문이 있어요. 방금 넣은 주문과 겹치지 않는지, 새 문자가 그 주문을 취소하거나 바꾸는 내용이 아닌지 보고, 그대로 보낼 주문이면 '이대로 보내요'를 눌러 주세요.";
  if (n === 'addednew') return '주문은 넣었어요. 그사이 이 손님의 새 문자가 와서 문자는 끝내지 않았어요. 새 문자를 보고, 주문이 더 있거나 바뀐 내용이 있으면 넣어 주세요.';
  if (n === 'nofill') return '빈칸에 적은 내용이 없거나, 그 칸이 이미 채워져 있어요. 아무것도 바꾸지 않았어요.';
  if (n === 'pasted') return '붙여 넣은 글을 읽었어요. 아래에서 주문을 확인해 주세요.';
  if (n === 'pastefail') return '붙여 넣은 글을 읽지 못했어요. 글은 먼저 볼 것에 남겨 두었어요. 다시 읽거나, 글을 보면서 주문을 직접 넣어 주세요.';
  if (n === 'pastedup') return '같은 글이 오늘 이미 들어와 있어요. 다시 넣지 않았어요.';
  if (n === 'pasteempty') return '붙여 넣은 글이 없어요.';
  if (n === 'pastelong') return `붙여 넣은 글이 너무 길어요. 한 번에 ${PASTE_MAX.toLocaleString('ko-KR')}자까지 넣을 수 있어요. 아무것도 넣지 않았어요. 글을 나눠서 넣어 주세요.`;
  if (n === 'pastenone') return '붙여 넣은 글을 읽었는데 주문을 찾지 못했어요. 글은 남겨 두었어요. 주문이 있으면 글을 보면서 직접 넣어 주세요.';
  if (n === 'shotnone') return '올린 캡처를 읽었는데 주문을 찾지 못했어요. 캡처는 남겨 두었어요. 주문이 있으면 캡처를 보면서 직접 넣어 주세요.';
  // 빼기로 같은 주문일 수 있던 줄의 표시가 풀렸다. 뺀 까닭은 사장만 안다 (12-14 아홉 번째 검증을 반영하며 더함)
  if (n === 'droptwin') return `뺐어요. 방금 뺀 주문과 같은 주문일 수 있던 이 주문${num('k') > 1 ? `(그리고 다른 주문 ${num('k') - 1}건)` : ''}은 짝이 빠져서 빨간 표시가 풀렸어요. 손님이 취소해서 뺀 것이면, 이 주문도 같은 주문인지 보고 빼 주세요. 같은 주문이 두 줄로 읽혀서 하나를 뺀 것이면 그대로 두세요.`;
  if (n === 'twinchanged') return '그사이 비슷한 주문이 바뀌었어요. 아무것도 지우지 않았어요. 비슷한 주문을 다시 보고 눌러 주세요.';
  if (n === 'newmsg') return '그사이 이 손님의 새 문자가 왔거나 문자가 다시 읽혔어요. 아무것도 넘기지 않았어요. 문자를 다시 보고 눌러 주세요.';
  if (n === 'shots') return '올린 캡처를 읽었어요. 아래에서 주문을 확인해 주세요.';
  if (n === 'shotfail') return '올린 캡처를 읽지 못했어요. 캡처는 먼저 볼 것에 남겨 두었어요. 다시 읽거나, 캡처를 보면서 주문을 직접 넣어 주세요.';
  if (n === 'shotdup') return '같은 캡처가 오늘 이미 올라와 있어요. 다시 넣지 않았어요.';
  if (n === 'shottall') return '길게 이어 찍은 캡처는 글자가 작아져서 읽을 수 없어요. 화면 한 장씩 캡처해서 올려 주세요. 아무것도 넣지 않았어요.';
  if (n === 'shotempty') return '올린 사진이 없어요. 캡처 사진을 고른 뒤 눌러 주세요.';
  if (n === 'shotkind') return '읽을 수 없는 파일이 섞여 있어요. 화면을 캡처한 사진(PNG, JPG)만 올려 주세요. 아무것도 넣지 않았어요.';
  // 길게 이어 찍은 캡처는 화면이 여러 장으로 나눠 올리므로, 한 장만 골랐어도 너무 클 수 있다 (12-14 네 번째 검증)
  if (n === 'shotbig') return '사진이 너무 커요. 몇 장씩 나눠서 올려 주세요. 길게 이어 찍은 캡처라면 화면을 몇 번에 나눠 캡처해서 올려 주세요. 아무것도 넣지 않았어요.';
  if (n === 'shotstore') return '캡처 사진을 보관하지 못했어요. 같은 캡처를 한 번 더 올려 주세요. 주문은 새로 생기지 않아요.';
  if (n === 'shotmany') return `사진은 한 번에 ${SHOTS_MAX}장까지 올릴 수 있어요. 나눠서 올려 주세요. 아무것도 넣지 않았어요.`;
  if (n === 'empty') return '품목, 이름, 주소 가운데 하나는 적어 주세요.';
  // 그사이 다시 읽기가 실패했을 수도 있어서 '읽혔어요'라고 하지 않는다 (12-14 여섯 번째 검증)
  if (n === 'readagain') return '그사이 이 손님의 문자를 다시 읽어 보았어요. 아래에서 지금 모습을 보고, 그래도 다시 읽어야 하면 한 번 더 눌러 주세요.';
  // 다른 기기에서 한 일은 빼기, 되살리기만이 아니라 보류나 오늘 보내기일 수도 있다 (12-14 여섯 번째 검증)
  if (n === 'moved') return '그사이 다른 기기에서 이 주문을 바꿨어요(고치기, 빼기, 되살리기, 보류, 오늘 보내기 같은 것). 지금 모습을 보고 다시 눌러 주세요. 고치던 내용은 저장되지 않았어요.';
  if (n === 'editgone') return '고친 내용은 저장되지 않았어요. 그사이 손님의 새 문자가 와서 그 주문이 다시 읽혔거나, 이미 정리됐어요. 아래에서 그 손님의 주문을 찾아 다시 봐 주세요.';
  if (n === 'gone') return '그 주문이나 문자는 지금 목록에 없어요. 손님의 새 문자가 와서 다시 읽혔거나, 이미 정리된 것이에요.';
  if (n === 'skipped') return "이 문자는 정리했어요. 주문 없이 넘긴 문자는 아래 '주문이 없다고 읽은 문자'에서 다시 볼 수 있어요.";
  if (n === 'skippedhas') return "이 문자는 정리했어요. 문자는 이 손님의 주문에 있는 '손님 문자 보기'와 문자함에서 다시 볼 수 있어요.";
  if (n === 'skippedrow') return "이 문자는 정리했어요. 그런데 이 손님에게는 먼저 읽어 둔 주문이 있어요. 새 문자가 그 주문을 취소하거나 바꾸는 내용이 아닌지 보고, 그대로 보낼 주문이면 '이대로 보내요'를 눌러 주세요.";
  if (n === 'seen') return "봤다고 적어 두었어요. 문자는 지워지지 않고 문자함에 그대로 있어요. 주문이 없는 문자는 아래 '주문이 없다고 읽은 문자'에도 보여요.";
  if (n === 'nokey') return '서버에 AI 키가 없어 문자를 읽을 수 없어요. 관리자에게 알려 주세요.';
  if (n === 'badkey') return 'AI 키가 맞지 않아 문자를 읽지 못했어요. 관리자에게 알려 주세요.';
  if (n === 'read') {
    const r = num('r'), f = num('f'), l = num('l');
    return `문자를 읽었어요. 읽은 손님 ${r}명${f ? `, 읽지 못한 손님 ${f}명` : ''}.${l ? ` 아직 ${l}명이 남았어요. 지금 읽기를 한 번 더 눌러 주세요.` : ''}`;
  }
  return '';
}

// 파일을 만들지 못한 까닭 (주소 뒤의 ?b=…)
const BLOCKED = {
  raised: '미리 받아 둔 주문이 오늘 보낼 주문으로 올라왔어요. 한 번 보고 다시 눌러 주세요.',
  failed: '읽지 못한 문자가 있어요. 먼저 정리해 주세요.',
  unread: '아직 안 읽은 새 문자가 있어요. 먼저 읽어 주세요.',
  blank: '빈칸이 있는 주문이 있어요. 채우거나 보류해 주세요.',
  maybe: '같은 주문일 수 있다는 표시나, 꼭 확인해야 하는 표시가 남아 있어요. 확인해 주세요.',
  red: '확인할 표시가 남은 주문이 있어요. 고치거나 눌러서 확인해 주세요.',
  nothing: '보낼 주문이 없어요.',
  changed: '그사이 새 문자가 왔거나 주문 목록이 바뀌었어요. 다시 훑어보고 눌러 주세요.',
};

/* ---------- 확인 표시 ---------- */

// 표시를 눌러 확인할 때 단추에 적는 말
const OK_TEXT = {
  addr_unclear: '주소가 맞아요', addr_short: '주소가 맞아요', check_items: '품목이 맞아요', check_name: '이름이 맞아요',
  check_phone: '번호가 맞아요', phone_invalid: '번호가 맞아요', check_date: '출고일이 맞아요', check: '확인했어요',
  maybe_same: '다른 주문이에요', maybe_sent: '새 주문이에요', maybe_dropped: '새 주문이에요', stitch_unsure: '순서가 맞아요', new_msg: '봤어요',
  new_unread: '이대로 보내요',
};
// 칸이 비어서 붙은 표시. 눌러서 넘어갈 수 없고 칸을 채워야 한다.
const isBlankFlag = (row, k) => ['name_missing', 'addr_missing', 'items_missing'].includes(k) || (k === 'phone_invalid' && !clean(row.phone));

// 줄에 붙은 표시들. 빨간 표시는 눌러서 확인한다(맞아요). 빈칸 표시와 그 밖의 표시는 글자로만 보인다.
//   twins  '다른 주문이에요' 단추에 실을, 화면이 보여 준 비슷한 줄들 (서버는 이 줄들과의 짝만 지운다)
//   gone   '새 주문이에요' 단추에 실을, 화면이 보여 준 뺀 주문들의 번호 (서버는 이 줄들과의 짝만 바꾼다)
function markChips(row, acts, twins = [], gone = []) {
  const chips = flagsOf(row).map((k) => {
    const [label, color] = FLAG[k];
    if (!acts) return `<span class="mark ${color}">${esc(label)}</span>`;
    // 빈칸 표시는 눌러서 넘어갈 수 없다. 카드 안의 채우는 칸(fillBox)에 적어서 없앤다.
    if (isBlankFlag(row, k)) return `<span class="mark ${color}">${esc(label)}</span>`;
    const canOk = OK_TEXT[k] && (row.marks.includes(k) || CONFIRMABLE.includes(k)) && (color === 'red' || k === 'new_msg');
    if (!canOk) return `<span class="mark ${color}">${esc(label)}</span>`;
    // '새 문자' 표시에는 이 줄이 어느 문자까지 본 것인지의 이름표를 싣는다. 화면을 연 뒤에 새 문자가 더 왔으면 서버가 지우지 않는다.
    const seen = k === 'new_msg' || k === 'new_unread' ? `<input type="hidden" name="sig" value="${esc(tagOf(row.seenSig || ''))}">`
      : (k === 'maybe_same' ? `<input type="hidden" name="twins" value="${esc(twins.map((t) => t.id).join(','))}">`
        : (k === 'maybe_dropped' ? `<input type="hidden" name="gone" value="${esc(gone.join(','))}">` : ''));
    // 화면이 보여 준 줄의 상태도 싣는다. 다른 기기에서 그 줄을 뺀 뒤에 옛 화면의 '맞아요'를 누르면, 하지 않고 지금 모습을 보게 한다 (12-14 일곱 번째 검증)
    return `<form method="post" action="/orders/${row.id}/ok" class="mark ${color} act"><input type="hidden" name="mark" value="${esc(k)}"><input type="hidden" name="st" value="${esc(row.status)}">${seen}<span>${esc(label)}</span><button type="submit">${esc(OK_TEXT[k])}</button></form>`;
  });
  return chips.length ? `<div class="marks">${chips.join('')}</div>` : '';
}

/* ---------- 손님 문자 ---------- */

// 손님 한 명의 문자들. 이번에 새로 온 문자를 보여 주고, 없으면 마지막 몇 통을 보여 준다.
//   withOld  새로 온 문자가 있어도 지난 문자 몇 통을 같이 보여 줄지 (지난 문자에 대한 알림이 남아 있을 때)
function threadMessages(thread, withOld = false) {
  if (!thread) return '';
  const fresh = thread.msgs.filter((m) => m.isNew);
  const shown = fresh.length ? [...(withOld ? thread.msgs.filter((m) => !m.isNew).slice(-3) : []), ...fresh] : thread.msgs.slice(-3);
  return shown.map((m) => `<div class="tmsg"><time>${esc(dayLabel(dayOfMs(m.at)))} ${esc(clock(m.at))}${m.isNew ? '' : ' · 지난 문자'}</time>${messageBody(m)}</div>`).join('');
}

// 주문 카드 안의 '손님 문자 보기'
function sourceOf(row, view, open) {
  const thread = view.threads.get(row.threadKey);
  if (!thread) return row.source === 'manual' ? '<p class="hint">손으로 넣은 주문이에요.</p>' : '';
  return `<details class="src"${open ? ' open' : ''}><summary>${thread.shots ? '올린 캡처 보기' : thread.pasted ? '붙여 넣은 글 보기' : `손님 문자 보기 (${esc(threadLabel(thread))})`}</summary>
${threadMessages(thread)}
${contactButtons(thread.phone)}
</details>`;
}

// 손님 문자 묶음 하나 (읽지 못한 문자, 꼭 봐야 할 문자, 주문이 없다고 읽은 문자에 쓴다)
//   past  지난(이미 정리된) 문자에 대한 알림 가운데 사장이 아직 '봤어요'를 누르지 않은 것. 있으면 맨 위에 알리고 지난 문자도 같이 보여 준다.
function threadBox(thread, head, buttons, past = '') {
  return `<article class="order" id="t${esc(thread.key)}">
<p class="who"><b>${esc(threadLabel(thread))}</b></p>
${past ? `<p class="notice">지난 문자에서 꼭 봐 주세요: ${esc(past)}</p>` : ''}
${head}
${threadMessages(thread, !!past)}
${contactButtons(thread.phone)}
${buttons ? `<div class="row">${buttons}</div>` : ''}
</article>`;
}
// tag는 화면이 그 손님에 대해 보여 준 것의 이름표다. 누른 순간에 새 문자가 와 있으면 서버가 넘기지 않는다.
const threadForm = (act, key, label, cls = 'plain', tag = '') => `<form method="post" action="/orders/thread/${act}"${act === 'reread' ? ' data-wait="읽는 중이에요…"' : ''}><input type="hidden" name="key" value="${esc(key)}"><input type="hidden" name="tag" value="${esc(tag)}"><button class="btn small ${cls}" type="submit">${esc(label)}</button></form>`;
// 주문 직접 넣기 링크. 이 화면을 만들 때의 읽기 번호(at)를 싣는다. 넣는 화면이 그 뒤에 AI가 읽은 줄을 알아보는 데 쓴다
// (화면을 보고 링크를 누르기 직전에 AI가 같은 문자를 읽어 두면, 손으로 넣은 줄과 AI 줄이 표시 없이 둘 다 나갔다. 12-14 다섯 번째 검증에서 찾음)
const newLink = (key, label = '주문 직접 넣기', at = '') => `<a class="btn small" href="/orders/new?from=${encodeURIComponent(key)}${at !== '' ? `&amp;at=${esc(at)}` : ''}">${esc(label)}</a>`;

/* ---------- 확인 표시의 까닭 ---------- */

// 나뉘어 온 문자를 이은 자리가 이 줄의 주소 안에 있으면, 그 자리의 앞뒤 글을 돌려준다 (없으면 null)
function seamIn(row, thread) {
  const addr = clean(row.address).replace(/\s/g, '');
  if (!addr || !thread) return null;
  for (const m of thread.msgs) {
    if (!m.isNew) continue;
    const hit = seamsOf(m).find((s) => s.keys.some((k) => addr.includes(k)));
    if (hit) return [[...hit.before.trim()].slice(-10).join('').trim(), [...hit.after.trim()].slice(0, 10).join('').trim()];
  }
  return null;
}

// 프로그램이 붙인 표시의 까닭을 쉬운 말로 적는다. 어디를 봐야 하는지 모르면 표시가 있어도 그냥 '맞아요'를 누르게 된다.
// (AI가 붙인 표시의 까닭은 AI가 적은 '읽은 방법'에 있다)
function hintsOf(row, view) {
  const flags = flagsOf(row);
  const out = [];
  const seam = flags.includes('addr_unclear') ? seamIn(row, view.threads.get(row.threadKey)) : null;
  if (seam) out.push(`문자가 길어서 나뉘어 왔는데, 나뉜 자리가 주소 안에 있어요: "…${seam[0]}" 다음이 "${seam[1]}…"이에요. 그 자리에서 빈칸이나 글자가 빠졌을 수 있으니 주소를 봐 주세요.`);
  if (flags.includes('stitch_unsure')) out.push('나뉘어 온 문자의 순서가 바뀌어 온 것 같아 순서를 바꿔 이었어요. 손님 문자 보기에서 글이 맞게 이어졌는지 봐 주세요.');
  if (flags.includes('check_date')) {
    if (row.shipDate && row.shipDate < view.today) out.push('출고일이 이미 지난 날이에요. 언제 보낼지 정해 주세요.');
    else if (row.shipDate && weekdayOf(row.shipDate) === '일') out.push('출고일이 일요일이에요. 택배가 쉬는 날일 수 있어요.');
    else if (row.shipDate && row.shipDate > addDays(view.today, FAR_SHIP_DAYS)) out.push('출고일이 두 달도 넘게 남은 날이에요. 날짜가 맞는지 봐 주세요.');
    else if (!row.shipDate && row.shipNote) out.push('손님이 날짜 얘기를 했는데 출고일을 정하지 못했어요.');
    else if (!row.shipDate && !row.reason) out.push('출고일을 정하지 못했어요. 손님 문자를 보고 정해 주세요.');
  }
  if (flags.includes('addr_short')) out.push('주소가 짧거나 주소처럼 보이지 않아요.');
  if (flags.includes('phone_invalid') && clean(row.phone)) out.push('전화번호의 자릿수나 앞자리가 보통 번호와 달라요.');
  if (flags.includes('maybe_sent')) {
    const thread = view.threads.get(row.threadKey);
    out.push(thread && thread.pasted
      ? `지난 며칠 사이에 내보낸 주문과 번호나 주소가 같고 품목이 비슷해요. ${thread.shots ? '캡처' : '붙여 넣은 글'}에 이미 보낸 주문이 같이 들어 있는 것은 아닌지 봐 주세요.`
      : (row.source === 'manual'
        // 손으로 넣은 줄: 적는 사이에 AI가 같은 문자를 읽어 만든 주문이 파일로 나갔을 수도 있다 (품목 글자가 달라도 붙는다)
        ? "어제나 오늘 내보낸 주문과 같은 주문일 수 있어요. 아래 '오늘 내보낸 주문'에서 보고, 같은 주문이면 빼 주세요."
        : '어제나 오늘 내보낸 주문과 번호나 주소가 같고 품목이 비슷해요.'));
  }
  if (flags.includes('maybe_dropped')) {
    // 사장은 그 주문을 왜 뺐는지 안다. 뺀 까닭(취소인지, 같은 주문이 두 줄로 읽혀 하나를 뺀 것인지)으로 고르게 한다.
    // 전에는 "손님이 다시 보내 달라고 한 것이면 '새 주문이에요', 아니면 빼 주세요"로만 갈라서, 같은 주문 두 줄 가운데 하나를 뺀 주문이나
    // 품목이 다른 새 주문까지 안내대로 빼면 주문이 빠졌다 (12-14 여섯 번째 검증에서 찾음). 품목이 다르면 그렇다고 적는다.
    const was = view.rowById.get(row.droppedOf);
    const gone = goneOf(view.rowById, row).map((i) => view.rowById.get(i)).filter(Boolean);
    const differ = gone.length > 0 && !gone.some((g) => likeItems(g.items, row.items));
    const hand = was && was.source === 'manual' && row.source === 'ai';
    // 받는 곳이 정말 비슷한지 따로 적는다. 한쪽 주소가 비었거나 이 줄의 주소가 주소록에서 채운 지난번 주소면 같은 곳인지 모른다.
    // 전에는 그때도 "주소가 비슷해요"라고 적어서, 사장이 다른 곳으로 가는 주문을 취소한 그 주문으로 알고 빼 주문이 빠졌다 (12-14 일곱 번째 검증에서 찾음)
    // 뺀 줄의 주소가 주소록에서 채운 것이어도 같은 곳인지 모른다. 전에는 이 줄만 봐서, 주소 없이 읽혀 지난번 주소(서울)가 채워진 주문을 취소로 뺀 뒤
    // 같은 주문이 진짜 주소(부산)로 다시 읽히면 "받는 주소는 달라요"라고 적었다. 사장이 다른 주문으로 알고 남기면 취소한 주문이 나갔다 (12-14 여덟 번째 검증에서 찾음).
    // 받는 주소가 같은지는 같은 읽기의 두 줄을 견줄 때와 같은 기준(sameSpot)으로 적는다. 301호와 303호는 다른 집이다.
    // 비슷하지만 같은 곳은 아니면(호수만 다르거나 글자가 조금 다름) 그렇다고 적고 같은 집인지 보게 한다 (12-14 여덟 번째 검증에서 찾음).
    const memo = (x) => x.marks.includes('addr_from_memory');
    // 받는 곳 문장은 품목이 비슷한 뺀 줄만 두고 적는다. 전에는 품목이 비슷한 뺀 줄(대전으로 가던 병어)과 받는 곳이 같은 다른 뺀 줄(서울로 가던
    // 고등어)을 한데 묶어 "품목이 비슷해요 … 받는 주소도 같은 곳으로 보여요"라고 적어서, 새 주문을 취소한 주문으로 알고 빼게 했다 (12-14 아홉 번째 검증에서 찾음).
    const near = differ ? gone : gone.filter((g) => likeItems(g.items, row.items));
    // 처음 읽힌 주소: 사장이 주소를 고친 줄은 고치기 전의 주소로도 견준다. AI가 받는 곳을 잘못(부산) 읽어 사장이 서울로 고친 뒤 취소로 뺐는데,
    // 같은 주문이 또 부산으로 읽히면 "받는 주소는 달라요"라고 적어서 사장이 다른 주문으로 알고 남기면 취소한 주문이 나갔다 (아홉 번째 검증에서 찾음).
    // 같은 주문 쪽으로 미는 말은 하지 않는다. 처음 읽힌 주소가 실은 다른 주문의 주소(AI가 두 주문의 주소를 엇갈려 읽음)일 수도 있어서,
    // "같은 주문일 수 있어요"라고 적었더니 무작위 누르기에서 그 말을 믿고 다른 주문을 빼는 일이 나왔다. 사실만 적고 손님 문자를 보게 한다.
    // 한쪽 주소의 앞이나 뒤가 잘린 것(같은 읽기의 두 줄을 견줄 때는 같은 곳으로 보는 것)은 같은 곳이라고 말하지 않는다. '다라로 12'와
    // '다라로 12 302호'를 "같은 곳으로 보여요"라고 적었더니, 무작위 누르기에서 그 말을 믿고 다른 집으로 가는 새 주문을 빼는 일이 가장 많았다
    // (12-14 아홉 번째 검증을 반영하며 찾음). 글자가 같을 때(시·도 이름의 꼴만 다른 것 포함)만 같은 곳이라고 적는다.
    const readAddr = (x) => String(x.orig || '').split('|')[1] || '';
    // (지금 주소끼리 같은 곳이면 앞 갈래에서 끝나므로, 여기서 같은 곳으로 나오면 어느 한쪽의 고치기 전 주소로 같은 것이다)
    const viaRead = near.some((g) => [g.address, readAddr(g)].some((a) => [row.address, readAddr(row)].some((b) => clean(a) && clean(b) && sameSpot(a, b))));
    // 뺀 줄이 보관 기간이 지나 지워졌으면 견줄 주소가 없다. 주소 얘기는 하지 않는다 (카드 아래에 지워졌다고 따로 알린다)
    const spot = !near.length ? '' : !clean(row.address) || near.some((g) => !clean(g.address)) ? '한쪽 주소가 비어 있어서 같은 곳으로 가는 주문인지는 몰라요.'
      : memo(row) ? '이 줄의 주소는 손님이 이번에 적은 것이 아니라 주소록에서 채운 지난번 주소라서, 같은 곳으로 가는 주문인지는 몰라요.'
        : near.some(memo) ? "'뺀 주문 보기'의 주소는 손님이 적은 것이 아니라 주소록에서 채운 지난번 주소라서, 같은 곳으로 가는 주문인지는 몰라요."
          : near.some((g) => firmSpot({ address: g.address }, { address: row.address })) ? '받는 주소도 같은 곳으로 보여요.'
            : near.some((g) => sameSpot(g.address, row.address)) ? '받는 주소가 한쪽은 더 짧게 적혀 있어요(호수나 앞쪽이 빠졌어요). 같은 집인지 봐 주세요.'
            : viaRead ? '지금 적힌 주소는 서로 다르지만, 주소를 고친 주문이 있어요. 고치기 전에 처음 읽힌 주소로는 같은 곳이에요. 손님 문자를 보고 같은 주문인지 봐 주세요.'
              : near.some((g) => likeAddr(g.address, row.address)) ? '받는 주소가 비슷하지만 조금 달라요(호수나 글자가 달라요). 같은 집인지 봐 주세요.'
                : '받는 주소는 달라요.';
    if (differ) {
      out.push(`${hand ? '이 손님의 문자를 보고 손으로 넣었다가 빼 둔 주문이 있어요. AI가 같은 문자에서 읽은 줄이라 짝을 지어 두었는데, 품목이 달라요.'
        : '이 손님의 문자에서 나온 줄 가운데 빼 둔 주문이 있어요. 품목이 달라요.'} 아래 '뺀 주문 보기'의 주문과 견줘 봐 주세요. 다른 주문이거나, 같은 주문이 두 줄로 읽혀서 하나를 뺀 것이면 '새 주문이에요'를 눌러 남겨 주세요. 취소라서 뺀 그 주문을 다르게 적은 것이면 빼 주세요.`);
    } else {
      out.push(`${hand ? '이 손님의 문자를 보고 손으로 넣었다가 빼 둔 주문이 있어요. AI가 같은 문자를 다시 읽어서 그 주문이 또 나온 것일 수 있어요.'
        : '빼 둔 주문과 손님, 품목이 비슷해요. 문자를 다시 읽으면서 그 주문이 또 나온 것일 수 있어요.'} ${spot ? `${spot} ` : ''}아래 '뺀 주문 보기'의 주문과 같은 주문인지 먼저 봐 주세요. 같은 주문이고 취소라서 뺀 것이면 이 줄도 빼 주세요. 같은 주문이 두 줄로 읽혀서 하나를 뺀 것이거나, 다른 주문이거나, 손님이 다시 보내 달라고 했으면 '새 주문이에요'를 눌러 남겨 주세요.`);
    }
  }
  if (flags.includes('maybe_same') && view.rowById.get(row.maybeOf) && view.rowById.get(row.maybeOf).source === 'manual' && row.source === 'ai') {
    out.push('이 손님의 문자를 보고 손으로 넣어 둔 주문이 있어요. 같은 문자를 AI가 다시 읽어서 나온 줄이라 같은 주문일 수 있어요. 같은 주문이면 한쪽을 빼 주세요.');
  }
  if (flags.includes('maybe_same') && view.rowById.get(row.maybeOf) && view.rowById.get(row.maybeOf).source === 'ai' && row.source === 'manual') {
    out.push('이 주문을 적는 사이에 AI가 같은 문자를 읽어 주문을 만들어 두었어요. 같은 주문이면 한쪽을 빼 주세요.');
  }
  // 한 번에 읽은 문자나 캡처에서 받는 곳과 품목이 같은 주문이 두 줄 나왔다 (겹쳐 찍힌 캡처, 두 번 보낸 문자)
  const pair = flags.includes('maybe_same') && view.rowById.get(row.maybeOf);
  if (pair && pair.source === 'ai' && row.source === 'ai' && pair.threadKey === row.threadKey && pair.readNo === row.readNo) {
    const thread = view.threads.get(row.threadKey);
    out.push(`${thread && thread.shots ? '올린 캡처' : (thread && thread.pasted ? '붙여 넣은 글' : '이 손님의 문자')}에서 받는 곳과 품목이 같은 주문이 두 줄 읽혔어요. ${thread && thread.shots ? '캡처가 겹쳐 찍힌 자리의 주문을 두 번 읽은 것일 수 있어요.' : '같은 주문을 두 번 읽은 것일 수 있어요.'} 같은 주문이면 한쪽을 빼 주세요. 따로 보낼 주문이면 '다른 주문이에요'를 눌러 주세요.`);
  }
  if (flags.includes('new_msg')) out.push('이 주문을 받아 둔 뒤에 손님이 새 문자를 보냈어요. 취소나 변경이 아닌지 봐 주세요.');
  if (flags.includes('new_unread')) out.push("이 주문을 읽어 둔 뒤에 손님의 새 문자가 왔는데, 그 문자는 AI가 읽지 않고 넘긴 문자예요. 새 문자가 이 주문을 취소하거나 바꾸는 내용이 아닌지 손님 문자를 보고, 그대로 보낼 주문이면 '이대로 보내요'를 눌러 주세요. 바뀌었으면 고치거나 빼 주세요.");
  return out;
}

// AI가 적은 '읽은 방법'을 보여 줄지. 사람이 손대서 빨간 표시가 다 풀린 줄에는 보여 주지 않는다.
// (채우고 확인한 뒤에도 "주소를 찾지 못함" 같은 옛 설명이 남으면 아직 덜 된 줄처럼 보인다)
const showReason = (row) => !!row.reason && (!row.touched || hasRed(row));

/* ---------- 주문 카드 ---------- */

// '비슷한 주문 보기', '뺀 주문 보기' 링크의 글. 받는 주소까지 적는다. 같은 품목을 두 곳으로 보내는 손님이면
// 어느 곳의 주문인지 링크만 보고도 가리게 하려는 것이다 (12-14 일곱 번째 검증)
// 주소록에서 채운 주소에는 그렇다고 붙인다 (손님이 적은 주소가 아니다. 12-14 여덟 번째 검증)
const linkText = (x) => [x.items, x.name, x.address ? `${x.address}${(x.marks || []).includes('addr_from_memory') ? ' (주소록에서 채운 지난번 주소)' : ''}` : '주소 없음'].filter(Boolean).map((v) => esc(v)).join(' · ');

// 줄 하나에 하는 일의 단추. 화면이 보여 준 줄의 상태(오늘 보낼 줄, 맡아 둔 줄, 뺀 줄)를 같이 싣는다.
// 다른 기기에서 그 줄을 빼거나 되살린 뒤에 옛 화면의 단추를 누르면, 서버가 하지 않고 지금 모습을 다시 보게 한다 (12-14 다섯 번째 검증).
// '빈칸 저장', '지난번 주소', 고치기 화면의 폼에도 같이 싣는다. 전에는 다른 기기에서 뺀 줄을 옛 화면에서 고칠 수 있었고,
// "저장했어요"가 나와 사장은 그 주문이 나갈 줄로 알았다 (12-14 여섯 번째 검증 뒤의 망가뜨리기를 가르다 찾음).
const rowForm = (row, act, label, cls = 'plain') => `<form method="post" action="/orders/${row.id}/${act}"><input type="hidden" name="st" value="${esc(row.status)}"><button class="btn small ${cls}" type="submit">${esc(label)}</button></form>`;

// 주문 한 줄. kind: today(오늘 보낼 주문), held(맡아 둔 주문), dropped(뺀 주문), sent(내보낸 주문)
function orderCard(row, view, kind) {
  const red = kind === 'today' && hasRed(row);
  const acts = kind === 'today' || kind === 'held';
  // 같은 주문일 수 있는 줄들 (셋 넘게 겹치면 여럿이다. 모두 보여 주고, '다른 주문이에요'는 보여 준 줄들과의 짝만 지운다)
  const twins = row.marks.includes('maybe_same') ? twinsOf(view.rowById, row) : [];
  // 다시 읽은 것일 수 있는 뺀 주문들 (여럿일 수 있다. 모두 보여 주고, '새 주문이에요'는 보여 준 것들과의 짝만 바꾼다)
  const goneIds = row.marks.includes('maybe_dropped') ? goneOf(view.rowById, row) : [];
  const gone = goneIds.map((i) => view.rowById.get(i)).filter(Boolean);
  const goneOld = goneIds.length > gone.length; // 보관 기간이 지나 지워진 뺀 주문
  // 새 문자 표시가 붙은 줄은 맡아 둔 주문이어도 손님 문자를 펼쳐 둔다 (취소나 변경인지 한 번 덜 누르고 바로 보이게)
  const newMsg = acts && (row.marks.includes('new_unread') || row.marks.includes('new_msg'));
  const ship = row.shipDate ? `<p class="ship">출고일 ${esc(dayLabel(row.shipDate))}${row.shipNote ? ` · 손님 말: ${esc(row.shipNote)}` : ''}</p>`
    : (kind === 'held' ? '<p class="ship">날짜 없이 보류했어요. 다음 파일을 만든 뒤에 다시 나와요.</p>' : (row.shipNote ? `<p class="ship">손님 말: ${esc(row.shipNote)}</p>` : ''));
  // 주소가 빈 줄: 이 손님에게 지난번에 보낸 주소가 있으면 눌러서 고르게 한다
  const picks = acts && view.memory ? view.memory(row) : [];
  const pickBox = picks.length ? `<div class="picks"><p class="hint">이 손님에게 지난번에 보낸 주소가 있어요. 맞는 주소를 누르면 채워져요.</p>
${picks.map((e) => `<form method="post" action="/orders/${row.id}/fill"><input type="hidden" name="address" value="${esc(e.address)}"><input type="hidden" name="st" value="${esc(row.status)}"><button class="btn small pick" type="submit">지난번 주소: ${e.name ? `${esc(e.name)} · ` : ''}${esc(e.address)}</button></form>`).join('\n')}</div>` : '';
  const buttons = {
    today: `<a class="btn small" href="/orders/${row.id}/edit">고치기</a>${rowForm(row, 'hold', '보류')}${rowForm(row, 'drop', '빼기')}`,
    held: `${rowForm(row, 'today', '오늘 보내기', '')}<a class="btn small" href="/orders/${row.id}/edit">고치기</a>${rowForm(row, 'drop', '빼기')}`,
    dropped: rowForm(row, 'restore', '되살리기', ''),
    sent: '',
  }[kind];
  // 방금 한 일로 이 줄을 봐야 할 때의 알림 (빼기로 이 줄의 표시가 풀렸을 때). 화면이 이 줄로 내려오므로 맨 위가 아니라 카드 안에 둔다.
  const cardNote = view.cardNote && view.cardNote.id === row.id ? `<p class="notice">${esc(view.cardNote.text)}</p>\n` : '';
  return `<article class="order${red ? ' red' : ''}" id="r${row.id}">
${cardNote}<p class="items">${row.items ? esc(row.items) : '<span class="blank">품목 없음</span>'} <span class="boxes">박스수량 ${esc(row.boxes)}</span></p>
<p class="who"><b>${row.name ? esc(row.name) : '<span class="blank">이름 없음</span>'}</b> ${row.phone ? `<span class="tel">${esc(formatPhone(row.phone))}</span>` : '<span class="blank">전화번호 없음</span>'}${row.nickname ? ` · 닉네임 ${esc(row.nickname)}` : ''}</p>
<p class="addr">${row.address ? esc(row.address) : '<span class="blank">주소 없음</span>'}</p>
${pickBox}
${acts ? fillBox(row) : ''}
${ship}
${markChips(row, acts, twins, goneIds)}
${acts ? hintsOf(row, view).map((t) => `<p class="why">${esc(t)}</p>`).join('\n') : ''}
${twins.map((twin) => `<p class="hint"><a href="#r${twin.id}">비슷한 주문 보기: ${linkText(twin)}</a></p>`).join('\n')}
${gone.map((g) => `<p class="hint"><a href="#r${g.id}">뺀 주문 보기: ${linkText(g)}</a></p>`).join('\n')}
${goneOld ? '<p class="hint">전에 뺀 주문과도 비슷해요. 그 주문은 보관 기간이 지나 목록에서 지워졌어요.</p>' : ''}
${acts && showReason(row) ? `<p class="why">읽은 방법: ${esc(row.reason)}</p>` : ''}
${kind === 'sent' ? '' : sourceOf(row, view, red || newMsg)}
${buttons ? `<div class="row">${buttons}</div>` : ''}
</article>`;
}

// 빈칸이 있는 줄: 카드 안에서 빈칸만 바로 적어 저장하게 한다 (고치기 화면으로 갔다 오지 않게. 한 줄에 한 번 덜 누른다).
// 빈 칸만 폼에 넣는다. 서버는 폼에 실려 온 칸만 고치므로 나머지 칸과 그 칸의 확인 표시는 그대로다.
const FILL_FIELDS = [
  ['items', '품목과 수량', (v) => `<textarea name="items" rows="2" maxlength="300" placeholder="예: 갈치 2, 대하 1">${v}</textarea>`],
  ['name', '받는 분 이름', (v) => `<input name="name" autocomplete="off" maxlength="60" value="${v}">`],
  ['phone', '받는 분 전화번호', (v) => `<input name="phone" inputmode="tel" autocomplete="off" maxlength="30" value="${v}">`],
  ['address', '받는 분 주소', (v) => `<textarea name="address" rows="2" maxlength="300">${v}</textarea>`],
];
function fillBox(row) {
  const blanks = FILL_FIELDS.filter(([k]) => !clean(row[k]));
  if (!blanks.length) return '';
  return `<form method="post" action="/orders/${row.id}/edit" class="form fillin">
<input type="hidden" name="only" value="blank"><input type="hidden" name="st" value="${esc(row.status)}">
${blanks.map(([, label, input]) => `<label>${label}${input('')}</label>`).join('\n')}
<div class="row"><button class="btn small" type="submit">빈칸 저장</button></div>
</form>`;
}

/* ---------- 주문 정리 화면 ---------- */

export function ordersPage({ shop, view: view0, query, exports, hasKey }) {
  const notice0 = noticeOf(query);
  // 빼기로 표시가 풀린 줄로 데려온 알림은 그 줄의 카드 안에 보인다 (맨 위에 두면 폰에서 화면이 그 줄로 내려가 알림이 보이지 않는다)
  const noteRow = query.get('n') === 'droptwin' && view0.rowById.has(Number(query.get('t'))) ? Number(query.get('t')) : 0;
  const view = noteRow ? { ...view0, cardNote: { id: noteRow, text: notice0 } } : view0;
  const notice = noteRow ? '' : notice0;
  // 제 것으로 적어 둔 까닭만 찾는다 (b=constructor 같은 값에 엉뚱한 글이 나오지 않게)
  const blockKey = query.get('b') || '';
  const blocked = Object.hasOwn(BLOCKED, blockKey) ? BLOCKED[blockKey] : '';
  const total = view.fix.length + view.ready.length;
  const firstCount = view.failed.length + view.unread.length + view.attention.length;
  // 방금 한 일로 막던 것이 모두 풀렸다는 표시 (주소 뒤의 c=줄 번호, 문자를 넘겨서 풀렸으면 c=t). 지금도 파일을 만들 수 있을 때만 알린다.
  const cleared = query.has('c') && view.canClose && total > 0;
  const clearedRow = cleared && view.rowById.has(Number(query.get('c'))) ? Number(query.get('c')) : 0;
  // 빨간 표시를 막지 않는 가게에서는, 파일을 막던 것이 다 풀려도 빨간 표시가 남은 주문이 있을 수 있다.
  // 그때 "모두 끝났어요"라고 하면 남은 표시를 안 보고 넘어가게 된다 (12-14 세 번째 검증에서 찾음).
  const clearedWord = view.fix.length
    ? `이제 파일을 만들 수 있어요. 다만 <a href="#fix">빨간 표시가 남은 주문 ${view.fix.length}건</a>이 있어요. 한 번 보고 만들어 주세요.`
    : '';

  // 1. 먼저 볼 것: 읽지 못한 문자, 아직 안 읽은 문자, 사장이 꼭 봐야 할 문자
  const thing = (thread) => (thread.shots ? '캡처' : thread.pasted ? '글' : '문자');
  // 사장이 그 문자를 보면서 이미 주문을 넣었으면, "읽지 못했어요" 대신 넣은 주문 수와 남은 일을 알려 준다.
  // 손으로 넣은 뒤에 다시 읽히면 같은 주문이 두 번 생기므로 다시 읽기 단추는 거둔다.
  const entered = (thread, n) => `<p class="notice">이 ${thing(thread)}${thread.pasted && !thread.shots ? '을' : '를'} 보고 넣은 주문이 ${n}건 있어요. 주문이 더 있으면 더 넣고, 다 넣었으면 '다 넣었어요'를 눌러 주세요.</p>`;
  // 넘기기와 봤어요 단추에는 화면이 보여 준 문자의 이름표를 싣는다
  const tForm = (act, thread, label, cls) => threadForm(act, thread.key, label, cls, act === 'reread' ? view.readTagOf(thread) : view.tagOf(thread));
  const nLink = (thread, label) => newLink(thread.key, label, view.readNo);
  const enteredButtons = (thread) => `${tForm('skip', thread, '다 넣었어요', '')}${nLink(thread, '주문 하나 더 넣기')}`;
  // 아직 읽지 않은 손님에게 지난 문자의 알림이 남아 있으면 그 카드에 같이 보여 준다 (새 문자가 읽힌 뒤에는 '꼭 봐야 할 문자'로 나온다)
  const pastOf = (thread) => (view.pastOf ? view.pastOf(thread.key) : '');
  const failed = view.failed.map(({ thread, why, manual }) => (manual ? threadBox(thread, entered(thread, manual), enteredButtons(thread), pastOf(thread)) : threadBox(thread,
    `<p class="notice">${thread.shots ? '올린 캡처를' : thread.pasted ? '붙여 넣은 글을' : '이 손님의 문자를'} 읽지 못했어요. ${thing(thread)}${thread.pasted && !thread.shots ? '을' : '를'} 보고, 주문이 있으면 직접 넣어 주세요.</p>
<p class="why">읽지 못한 까닭: ${esc(why)}</p>
<p class="hint">'다시 읽기'를 누르면 AI가 한 번 더 읽어 봐요. 그래도 안 되면 ${thing(thread)}${thread.pasted && !thread.shots ? '을' : '를'} 보면서 주문을 직접 넣어 주세요.</p>`,
    `${tForm('reread', thread, '다시 읽기', '')}${nLink(thread)}${tForm('skip', thread, '주문이 없는 문자예요')}`, pastOf(thread)))).join('\n');
  // 읽지 못한 손님이 여럿이면(AI가 한동안 멈췄던 날) 한 번에 다시 읽게 한다. 손으로 넣기 시작한 문자는 다시 읽히지 않게 뺀다.
  const retryable = view.failed.filter((f) => !f.manual).length;
  const retryAll = retryable >= 2 && hasKey ? `<div class="box"><p><b>읽지 못한 문자가 손님 ${retryable}명 있어요.</b> AI가 잠깐 멈췄던 것이면 다시 읽으면 돼요.</p>
<form method="post" action="/orders/read" data-wait="읽는 중이에요…"><button class="btn wide" type="submit">읽지 못한 문자 모두 다시 읽기</button></form></div>` : '';
  // 아직 안 읽은 문자 가운데 사장이 보면서 이미 주문을 넣어 둔 것은 따로 꺼내 보여 준다 ('지금 읽기'는 그런 문자를 건너뛴다)
  const unreadEntered = view.unread.filter((t) => view.manualOf(t.key));
  const unreadPlain = view.unread.filter((t) => !view.manualOf(t.key));
  const unread = `${unreadEntered.map((thread) => threadBox(thread, entered(thread, view.manualOf(thread.key)), enteredButtons(thread), pastOf(thread))).join('\n')}
${unreadPlain.length ? `<div class="box">
<p><b>아직 안 읽은 새 문자가 손님 ${unreadPlain.length}명에게서 와 있어요.</b></p>
${hasKey ? '<form method="post" action="/orders/read" data-wait="읽는 중이에요…"><button class="btn wide" type="submit">지금 읽기</button></form>'
    : '<p class="notice">서버에 AI 키가 없어 문자를 읽을 수 없어요. 관리자에게 알려 주세요. 그동안은 문자를 직접 보고 주문을 넣을 수 있어요.</p>'}
<details${hasKey ? '' : ' open'}><summary>안 읽은 문자 직접 보기</summary>
${unreadPlain.map((thread) => threadBox(thread, '', `${nLink(thread)}${tForm('skip', thread, '주문이 없는 문자예요')}`, pastOf(thread))).join('\n')}
</details>
</div>` : ''}`;
  // 꼭 봐야 할 문자는 '봤어요'를 누를 때까지 남는다. 파일을 만든 뒤에도 남는다.
  // past는 그 손님의 새 문자가 온 뒤에도 남아 있는, 지난 문자에 대한 알림이다 (새 문자의 알림 text와 따로 보여 준다)
  const attention = view.attention.map(({ thread, text, past, old }) => threadBox(thread,
    `${text ? `<p class="notice">꼭 봐 주세요: ${esc(text)}</p>` : ''}
<p class="hint">${old ? '파일을 만들기 전에 온 문자예요. ' : ''}답했거나 더 볼 것이 없으면 '봤어요'를 눌러 주세요. 누를 때까지 여기에 남아 있어요.</p>`,
    `${tForm('seen', thread, '봤어요', '')}${nLink(thread)}`, past || '')).join('\n');
  const first = firstCount ? `<section id="first">
<h2>먼저 볼 것</h2>
${retryAll}
${failed}
${unread}
${attention}
</section>` : '';

  // 2. 오늘 보낼 주문: 확인할 주문을 먼저, 그다음 준비된 주문
  const fix = view.fix.length ? `<section id="fix">
<h2>확인할 주문 ${view.fix.length}건</h2>
<p class="hint">맞으면 표시 옆의 '맞아요' 단추를, 틀리면 '고치기'를 눌러 주세요. 오늘 보내지 않고 맡아 둘 주문은 '보류', 주문이 아니거나 취소된 것은 '빼기'예요. 빈칸은 그 자리의 칸에 적고 '빈칸 저장'을 눌러요.</p>
${view.fix.map((r) => orderCard(r, view, 'today')).join('\n')}
</section>` : '';
  const ready = `<section id="today">
<h2>${view.fix.length ? '준비된 주문' : '오늘 보낼 주문'} ${view.ready.length}건</h2>
${view.ready.length ? view.ready.map((r) => orderCard(r, view, 'today')).join('\n') : `<p class="empty">${view.fix.length ? '아직 없어요.' : '아직 보낼 주문이 없어요.'}</p>`}
</section>`;

  // 3. 맡아 둔 주문
  const held = view.held.length ? `<section id="held">
<h2>맡아 둔 주문 ${view.held.length}건</h2>
<p class="hint">출고일이 되면 오늘 보낼 주문으로 올라와요.</p>
${view.held.map((r) => orderCard(r, view, 'held')).join('\n')}
</section>` : '';

  // 4. 접어 둔 것들: 주문이 없다고 읽은 문자, 뺀 주문, 오늘 내보낸 주문
  const noOrder = view.noOrder.length ? `<details class="fold" id="noorder"><summary>주문이 없다고 읽은 문자 (손님 ${view.noOrder.length}명)</summary>
<p class="hint">주문이 빠지지 않았는지 훑어봐 주세요.</p>
${view.noOrder.map(({ thread, summary }) => threadBox(thread, summary ? `<p class="why">읽은 내용: ${esc(summary)}</p>` : '', `${nLink(thread)}${tForm('reread', thread, '다시 읽기')}`)).join('\n')}
</details>` : '';
  const dropped = view.dropped.length ? `<details class="fold" id="dropped"><summary>뺀 주문 ${view.dropped.length}건</summary>
${view.dropped.map((r) => orderCard(r, view, 'dropped')).join('\n')}
</details>` : '';
  const files = exports.filter((e) => e.count > 0 && e.day === view.today);
  // 지난 날에 만든 파일 가운데 아직 내용이 남아 있는 것 (자정을 넘겨서 열어도 어제 파일을 다시 받을 수 있게)
  const oldFiles = exports.filter((e) => e.count > 0 && e.day !== view.today);
  const older = oldFiles.length ? `<details class="fold" id="files"><summary>지난 파일 다시 받기 (${oldFiles.length}개)</summary>
${oldFiles.map((e) => `<p class="row"><a class="btn small" href="/orders/file/${e.close_no}">${esc(dayLabel(e.day))} ${esc(clock(e.created_at))}에 만든 파일 (${e.count}건)</a> <a href="/orders/done/${e.close_no}">내역 보기</a></p>`).join('\n')}
</details>` : '';
  const sent = view.sentToday.length || files.length ? `<details class="fold" id="sent"${files.length ? ' open' : ''}><summary>오늘 내보낸 주문 ${view.sentToday.length}건</summary>
${view.sentToday.length ? '<p class="hint">이미 파일로 내보낸 주문이라 여기서는 고칠 수 없어요. 틀린 것이 있으면 받은 엑셀 파일에서 고쳐 주세요.</p>' : ''}
${files.map((e) => `<p class="row"><a class="btn small" href="/orders/file/${e.close_no}">${esc(clock(e.created_at))}에 만든 파일 다시 받기 (${e.count}건)</a> <a href="/orders/done/${e.close_no}">내역 보기</a></p>`).join('\n')}
${view.sentToday.map((r) => orderCard(r, view, 'sent')).join('\n')}
</details>` : '';

  // 5. 마감: 대한통운 파일 만들기
  const b = view.blockers;
  const why = [
    b.failed ? `<li><a href="#first">읽지 못한 문자 ${b.failed}명</a></li>` : '',
    b.unread ? `<li><a href="#first">아직 안 읽은 새 문자 ${b.unread}명</a></li>` : '',
    b.blank ? `<li><a href="#fix">빈칸이 있는 주문 ${b.blank}건</a></li>` : '',
    b.maybe ? `<li><a href="#fix">같은 주문일 수 있는 주문 ${b.maybe}건</a></li>` : '',
    b.newmsg ? `<li><a href="#fix">손님의 새 문자를 확인해야 하는 주문 ${b.newmsg}건</a></li>` : '',
    b.red ? `<li><a href="#fix">확인할 표시가 남은 주문 ${b.red}건</a></li>` : '',
  ].join('');
  const hidden = `<input type="hidden" name="at" value="${esc(view.closeNo)}"><input type="hidden" name="seen" value="${esc(view.seen)}">`;
  let closeBody;
  if (!view.canClose) {
    closeBody = `<p>아래를 먼저 정리하면 파일을 만들 수 있어요.</p><ul class="blockers">${why}</ul>
<button class="btn wide big" type="button" disabled>대한통운 파일 만들기 (${total}건)</button>`;
  } else if (total) {
    closeBody = `${cleared ? `<p class="notice good">${clearedWord || '확인할 것이 모두 끝났어요. 위의 주문을 한 번 훑어보고 파일을 만들어 주세요.'}${clearedRow ? ` <a href="#r${clearedRow}">방금 본 주문 다시 보기</a>` : ''}</p>` : ''}
<form method="post" action="/orders/close" data-wait="만드는 중이에요…">${hidden}<button class="btn wide big" type="submit">대한통운 파일 만들기 (${total}건)</button></form>
<p class="hint">누르면 위의 주문 ${total}건이 엑셀 파일로 만들어져 이 기기에 내려받아져요. 대한통운에는 그 파일을 직접 올려 주세요. 지금까지 온 문자는 정리가 끝난 것으로 넘어가요.</p>`;
  } else if (view.unsettled) {
    closeBody = `<p>보낼 주문이 없어요. 지금까지 온 문자 ${view.unsettled}건을 정리가 끝난 것으로 넘길 수 있어요.</p>
<form method="post" action="/orders/close">${hidden}<input type="hidden" name="empty" value="1"><button class="btn wide plain" type="submit">보낼 주문 없이 문자만 정리하기</button></form>`;
  } else {
    closeBody = '<p class="empty">보낼 주문이 없어요.</p>';
  }

  // 파일을 막지는 않지만, 누르기 전에 한 번 더 보면 좋은 것들
  const nudges = [
    view.attention.length ? `<li><a href="#first">사장님이 봐야 할 문자 ${view.attention.length}건</a>이 맨 위에 있어요. 파일을 만들어도 '봤어요'를 누를 때까지 남아 있어요.</li>` : '',
    view.noOrder.length ? `<li><a href="#noorder">주문이 없다고 읽은 문자</a>가 손님 ${view.noOrder.length}명 있어요. 빠진 주문이 없는지 한 번 봐 주세요.</li>` : '',
  ].join('');

  return layout(`${shop.name} 주문 정리`, `${topBar(shop, 'orders')}
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
${cleared ? `<p class="notice good">${clearedWord || '확인할 것이 모두 끝났어요.'} <a href="#close">파일 만들기로 가기</a></p>` : ''}
${blocked ? `<p class="notice">파일을 만들지 않았어요. ${esc(blocked)}</p>` : ''}
<p class="sum">
<a href="${view.fix.length ? '#fix' : '#today'}">오늘 보낼 주문 <b>${total}</b>건</a>
${firstCount ? `<a class="warn" href="#first">먼저 볼 것 <b>${firstCount}</b></a>` : ''}
${view.fix.length ? `<a class="warn" href="#fix">그 가운데 확인할 주문 <b>${view.fix.length}</b>건</a>` : ''}
${view.held.length ? `<a href="#held">맡아 둔 주문 <b>${view.held.length}</b>건</a>` : ''}
<a href="#close">파일 만들기로</a>
</p>
<p class="row"><a class="btn small" href="/orders/new">카카오톡 주문 넣기</a><a class="btn small" href="/orders">새로 고침</a></p>
<main>
${first}
${fix}
${ready}
${held}
${noOrder}
${dropped}
${sent}
${older}
<section id="close" class="box">
<h2>대한통운 파일 만들기</h2>
${closeBody}
${nudges ? `<ul class="nudges">${nudges}</ul>` : ''}
</section>
</main>`);
}

/* ---------- 주문 고치기, 직접 넣기 ---------- */

// row가 있으면 고치기, 없으면 직접 넣기. thread는 그 손님의 문자(있을 때).
// finish는 아직 읽지 못했거나 안 읽은 문자를 보면서 넣을 때만 온다: { tag(화면이 보여 준 문자의 이름표), entered(이 문자를 보고 이미 넣은 줄들) }.
// 그때는 '저장하고 이 문자 끝내기'를 같이 보여 준다 (넣은 뒤에 문자 카드로 돌아가 '다 넣었어요'를 또 누르지 않게).
// finish가 오면(아직 정리하지 않은 문자를 보면서 넣을 때) 저장 단추가 둘이다: 저장하고 끝내기, 저장하고 하나 더 넣기.
// 이름이나 번호 칸에서 Enter를 치면 브라우저는 폼의 첫 저장 단추를 누른 것으로 친다. 그게 '끝내기'면 누르지도 않았는데 문자가 닫힌다.
// 그래서 보이지 않는 저장 단추를 맨 앞에 둔다. Enter는 저장만 하고 그 문자의 카드로 돌아간다 (문자를 닫는 것은 사람이 단추를 눌렀을 때만).
// 고치기 화면이 보여 준 줄의 칸들의 이름표. 고치기 폼은 모든 칸을 실어 보내서, 화면을 연 사이에 다른 기기에서 고친 칸(주소 같은 것)을
// 옛 값으로 덮어쓸 수 있었다. 서버는 이 이름표가 지금 줄과 다르면 고치지 않고 다시 보게 한다 (12-14 일곱 번째 검증에서 찾음)
export const rowPrint = (row) => tagOf([row.items, row.name, row.phone, row.address, row.shipDate, row.boxes].map((v) => clean(v)).join('\u0001'));

// sig는 이 화면이 보여 준 마감 전 문자의 이름표다. 넣는 줄에 '어느 문자까지 보고 넣었는지'를 적는 데 쓴다.
//   later  링크가 있던 화면을 만든 뒤에 AI가 이 손님의 문자에서 읽어 둔 줄들 (사장이 아직 못 본 줄)
export function orderFormPage({ row, thread, today, finish = null, sig = '', readAt = '', later = [] }) {
  const r = row || { items: '', name: '', phone: thread ? formatPhone(thread.phone) : '', address: '', boxes: 1, shipDate: '' };
  const title = row ? '주문 고치기' : (thread ? '주문 직접 넣기' : '문자가 아닌 주문 넣기');
  const action = row ? `/orders/${row.id}/edit` : '/orders/new';
  const backTo = row ? `/orders#r${row.id}` : '/orders';
  // 칸마다 붙은 표시를 칸 옆에 알려 준다
  const flags = row ? flagsOf(row) : [];
  const note = (field) => flags.filter((k) => FLAG[k][2] === field && FLAG[k][1] !== 'blue').map((k) => `<span class="mark ${FLAG[k][1]}">${esc(FLAG[k][0])}</span>`).join('');
  const whole = flags.filter((k) => FLAG[k][2] === '*').map((k) => `<span class="mark ${FLAG[k][1]}">${esc(FLAG[k][0])}</span>`).join('');
  return layout(title, `<div class="top"><h1>${title}</h1><a class="btn small" href="${backTo}">돌아가기</a></div>
${thread ? `<section class="box"><h2>${thread.shots ? '올린 캡처' : thread.pasted ? '붙여 넣은 글' : `손님 문자 (${esc(threadLabel(thread))})`}</h2>
${threadMessages(thread)}
${contactButtons(thread.phone)}
${finish && finish.entered.length ? `<p class="notice">이 ${thread.shots ? '캡처' : thread.pasted ? '글' : '문자'}에서 넣은 주문이 ${finish.entered.length}건 있어요: ${finish.entered.map((e) => esc(`${e.items} · ${e.name}`)).join(', ')}</p>` : ''}
${later.length ? `<p class="notice">그사이 AI가 이 ${thread.shots ? '캡처' : thread.pasted ? '글' : '문자'}를 읽어서 주문 ${later.length}건을 만들어 두었어요: ${later.map((e) => esc(`${e.items} · ${e.name}`)).join(', ')}. 같은 주문이면 넣지 않아도 돼요. 넣으면 같은 주문일 수 있다는 표시가 붙어요.</p>` : ''}
</section>` : ''}
${!row && !thread ? `<section class="box">
<h2>글 붙여 넣기</h2>
<p class="hint">카카오톡 같은 곳에서 받은 주문 글을 복사해서 아래에 붙여 넣으세요. AI가 읽어서 주문으로 정리해요. 정리된 주문은 파일을 만들기 전에 확인할 수 있어요. 한 번에 ${PASTE_MAX.toLocaleString('ko-KR')}자까지 넣을 수 있어요. 더 길면 나눠서 넣어 주세요.</p>
<form method="post" action="/orders/paste" class="form" data-wait="읽는 중이에요…">
<label>붙여 넣을 글<textarea name="text" rows="7" required></textarea></label>
<div class="row"><button class="btn" type="submit">읽어서 주문으로 만들기</button></div>
</form>
</section>
<section class="box">
<h2>캡처 사진 올리기</h2>
<p class="hint">카카오톡 대화 화면을 캡처한 사진을 올려도 돼요. AI가 사진을 읽어서 주문으로 정리해요. 한 번에 ${SHOTS_MAX}장까지 올릴 수 있어요. 길게 이어 찍은 캡처는 글자가 보이게 여러 장으로 나눠서 올라가요.</p>
<form method="post" action="/orders/shots" enctype="multipart/form-data" class="form" data-wait="올리고 읽는 중이에요…" data-shrink data-max="${SHOTS_MAX}">
<label>캡처 사진<input type="file" name="shots" accept="image/*" multiple required></label>
<p class="hint deskhint">캡처를 복사해서 이 화면에 붙여 넣거나(Ctrl+V), 사진 파일을 이 화면으로 끌어다 놓아도 돼요.</p>
<p class="hint" data-picked aria-live="polite"></p>
<div class="row"><button class="btn" type="submit">올려서 주문으로 만들기</button></div>
</form>
</section>
<h2>직접 적기</h2>
<p class="hint">전화로 받은 주문처럼 붙여 넣을 글이 없으면 아래 칸에 직접 적어 주세요.</p>` : ''}
<section class="box">
${whole ? `<div class="marks">${whole}</div>` : ''}
${row && showReason(row) ? `<p class="why">읽은 방법: ${esc(row.reason)}</p>` : ''}
<form method="post" action="${action}" class="form">
${finish ? '<button type="submit" hidden tabindex="-1" aria-hidden="true">저장</button>' : ''}
${!row && thread ? `<input type="hidden" name="key" value="${esc(thread.key)}"><input type="hidden" name="sig" value="${esc(sig)}"><input type="hidden" name="readat" value="${esc(readAt)}">` : ''}
${row ? `<input type="hidden" name="st" value="${esc(row.status)}"><input type="hidden" name="fp" value="${esc(rowPrint(row))}">` : ''}
<label>품목과 수량 ${note('items')}<textarea name="items" rows="2" maxlength="300" placeholder="예: 갈치 2, 대하 1">${esc(r.items)}</textarea></label>
<label>박스수량<input name="boxes" type="number" inputmode="numeric" min="1" max="99" value="${esc(r.boxes || 1)}"></label>
<p class="hint">엑셀의 박스수량 칸에 그대로 들어가요.</p>
<label>받는 분 이름 ${note('name')}<input name="name" autocomplete="off" maxlength="60" value="${esc(r.name)}"></label>
<label>받는 분 전화번호 ${note('phone')}<input name="phone" inputmode="tel" autocomplete="off" maxlength="30" value="${esc(r.phone)}"></label>
<label>받는 분 주소 ${note('address')}<textarea name="address" rows="3" maxlength="300">${esc(r.address)}</textarea></label>
<label>출고일 ${note('ship')}<input name="shipDate" type="date" value="${esc(r.shipDate)}"></label>
<p class="hint">출고일을 비워 두면 오늘 보내요. 뒤의 날짜를 넣으면 그날까지 맡아 둬요. 오늘은 ${esc(dayLabel(today))}이에요.</p>
${finish ? `<input type="hidden" name="tag" value="${esc(finish.tag)}">
<p class="hint">이 ${thread.shots ? '캡처' : thread.pasted ? '글' : '문자'}에 주문이 하나뿐이면 '저장하고 끝내기'를, 주문이 더 있으면 '저장하고 하나 더 넣기'를 눌러 주세요.</p>
<div class="row"><button class="btn" type="submit" name="finish" value="done">저장하고 끝내기</button><button class="btn plain" type="submit" name="finish" value="more">저장하고 하나 더 넣기</button><a class="btn plain" href="${backTo}">그만두기</a></div>`
    : `<div class="row"><button class="btn" type="submit">저장</button><a class="btn plain" href="${backTo}">그만두기</a></div>`}
</form>
${finish && finish.entered.length ? `<p class="hint">더 넣을 주문이 없으면 아래 단추로 이 ${thread.shots ? '캡처를' : thread.pasted ? '글을' : '문자를'} 끝내요. 위에 적던 내용은 저장되지 않아요.</p>
<div class="row">${threadForm('skip', thread.key, '다 넣었어요', '', finish.tag)}</div>` : ''}
</section>`);
}

/* ---------- 마감 결과 ---------- */

// exp는 마감 기록, lines는 내보낸 줄(기한이 지나 지워졌으면 null), name은 파일 이름
// fresh는 방금 마감하고 넘어온 화면인지 (그때만 파일을 바로 내려받게 한다)
export function donePage({ exp, lines, name, headers, fresh }) {
  const has = lines && lines.length;
  const table = has ? `<div class="scroll"><table class="sheet">
<thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${lines.map((l) => `<tr>${l.map((c, i) => `<td data-th="${esc(headers[i] || '')}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
</table></div>` : '';
  const body = has ? `<p><b>${exp.count}건</b>을 대한통운 파일로 만들었어요.</p>
<p><a class="btn wide big" href="/orders/file/${exp.close_no}"${fresh ? ' data-auto-download' : ''}>파일 받기 (${esc(name)})</a></p>
<p class="hint">파일이 내려받아지지 않았으면 위 단추를 눌러 주세요. 며칠 동안은 다시 받을 수 있어요.</p>
<p class="hint">대한통운에는 이 파일을 직접 올려 주세요. 만든 뒤에 틀린 것을 찾았으면 받은 엑셀 파일에서 그 칸을 고쳐서 올리면 돼요. 여기서는 이미 내보낸 주문을 고칠 수 없어요.</p>`
    : (lines ? '<p>보낼 주문 없이 문자만 정리했어요.</p>' : `<p>${exp.count}건을 내보낸 기록이에요. 보관 기간이 지나 내용은 지워졌어요.</p>`);
  return layout('파일을 만들었어요', `<div class="top"><h1>${has ? '파일을 만들었어요' : '정리했어요'}</h1><a class="btn small" href="/orders">주문 정리로</a></div>
<section class="box">
<p class="hint">${esc(dayLabel(exp.day))} ${esc(clock(exp.created_at))}</p>
${body}
</section>
${table ? `<section><h2>파일에 든 주문</h2>${table}</section>` : ''}
<p><a class="btn wide plain" href="/orders">주문 정리로 돌아가기</a></p>`);
}
