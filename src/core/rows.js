// AI가 읽은 주문을 표의 한 줄로 바꾸고, 줄마다 붙일 확인 표시를 계산한다.
// 규칙은 지금 판(rowFromAI, flagsOf)에서 가져왔다.

import { clean, digitsOf, formatPhone, isValidPhone, looksLikeAddress, weekdayOf, isRealDay, addDays } from './util.js';
import { seamKeys } from './stitch.js';

// 확인 표시의 이름과 색, 그리고 어느 칸의 표시인지.
// red는 꼭 볼 것, yellow는 주의, blue는 알림. 칸이 '*'이면 줄 전체에 대한 표시다.
export const FLAG = {
  name_missing: ['이름 없음', 'red', 'name'],
  phone_invalid: ['전화번호 확인 필요', 'red', 'phone'],
  addr_missing: ['주소 없음', 'red', 'address'],
  addr_short: ['주소 확인 필요', 'red', 'address'],
  items_missing: ['품목 없음', 'red', 'items'],
  addr_unclear: ['주소 확인 필요', 'red', 'address'],
  // AI가 확신이 없다고 한 칸. 어느 칸인지 이름에 적는다. 가릴 수 없을 때만 그냥 '확인 필요'.
  check_items: ['품목 확인 필요', 'red', 'items'],
  check_name: ['이름 확인 필요', 'red', 'name'],
  check_phone: ['전화번호 확인 필요', 'red', 'phone'],
  check_date: ['출고일 확인 필요', 'red', 'ship'],
  check: ['확인 필요', 'red', '*'],
  phone_from_sender: ['전화번호를 보낸 번호로 채움', 'yellow', 'phone'],
  addr_from_old: ['예전 주소 사용', 'yellow', 'address'],
  addr_from_memory: ['지난번 주소', 'yellow', 'address'],
  dup: ['중복 가능', 'yellow', '*'],
  maybe_same: ['이미 받아 둔 주문일 수 있음', 'red', '*'],
  maybe_sent: ['이미 내보낸 주문일 수 있음', 'red', '*'],
  // 사장이 뺀 주문과 비슷한 줄이 다시 읽혀 나왔다. 뺀 주문이 표시 없이 되살아나지 않게 한다.
  maybe_dropped: ['뺀 주문과 비슷함', 'red', '*'],
  stitch_unsure: ['문자 조각 순서 확인 필요', 'red', '*'],
  new_msg: ['이 손님의 새 문자 있음', 'yellow', '*'],
  // AI가 읽어 둔 주문인데, 그 뒤에 온 손님의 새 문자를 AI가 읽지 않고 사장이 직접 보고 넘겼다.
  // AI가 읽었다면 새로 읽혀 바뀌었을 줄이다. 취소나 변경일 수 있어서 사람이 확인하기 전에는 내보내지 않는다.
  new_unread: ['새 문자 확인 필요', 'red', '*'],
  ship_date: ['출고일 지정', 'blue', 'ship'],
  merged: ['추가 주문 합침', 'blue', 'items'],
  held_due: ['미리 받아 둔 주문', 'blue', '*'],
};

// 사람이 눌러서 지울 수 있는 표시들 (확인했다는 뜻). 나머지는 칸을 고치면 저절로 사라진다.
export const DISMISSABLE = ['addr_unclear', 'check', 'check_items', 'check_name', 'check_phone', 'check_date', 'phone_from_sender', 'addr_from_old', 'ship_date', 'merged', 'held_due', 'addr_from_memory', 'maybe_same', 'maybe_sent', 'maybe_dropped', 'stitch_unsure', 'new_msg', 'new_unread'];
// 프로그램만 붙일 수 있는 표시. AI 답에 들어 있어도 받지 않는다.
const PROGRAM_ONLY = ['maybe_same', 'maybe_sent', 'maybe_dropped', 'held_due', 'stitch_unsure', 'new_msg', 'new_unread', 'phone_from_sender', 'addr_from_memory', 'ship_date'];
// 칸의 모양을 보고 프로그램이 붙이지만, 사람이 '이대로 맞다'고 확인하면 거둘 수 있는 표시
export const CONFIRMABLE = ['addr_short', 'phone_invalid'];
// 남아 있으면 내보내기를 막는 표시 (같은 주문이 두 번 나가거나, 뒤섞인 글로 나가거나, 취소했을 수 있는 주문이 나가는 것을 막는다)
export const BLOCKING = ['maybe_same', 'maybe_sent', 'maybe_dropped', 'stitch_unsure', 'new_unread'];

// AI가 적은 출고일이 오늘부터 이만큼보다 멀면 '출고일 확인 필요'를 붙인다 (어림. "12월 16일"을 내년으로 읽으면 표시 없이 1년을 맡아 두게 된다)
export const FAR_SHIP_DAYS = 60;

// 처음 읽힌 그대로의 값을 한 줄 글자로 만든다.
// 사람이 칸을 고친 뒤에 같은 문자를 다시 읽어도, 이 값이 같으면 같은 주문으로 알아본다.
export const origOf = (r) => [digitsOf(r.phone), clean(r.address).replace(/\s/g, ''), clean(r.shipDate), clean(r.items).replace(/\s/g, '')].join('|');

// 빈 줄 하나
export function newRow(extra) {
  return Object.assign({
    id: 0, threadKey: '', custKey: '', source: 'manual',
    items: '', name: '', phone: '', address: '', boxes: 1,
    shipDate: '', shipNote: '', nickname: '', reason: '',
    marks: [], status: 'today', exported: false, exportedOn: '',
    dup: false,
    maybeOf: 0,      // '이미 받아 둔 주문일 수 있음'이 가리키는 줄의 번호 (화면의 '비슷한 주문 보기'. pairs에서 계산한다)
    droppedOf: 0,    // '뺀 주문과 비슷함'이 가리키는 뺀 줄의 번호 (pairs에서 계산한다)
    // 같은 주문일 수 있는 다른 줄들: [줄 번호, 종류]. 이 줄이 만들어질 때(또는 되살릴 때) 견줘서 적는다.
    //   종류 's'  같은 주문을 두 번 읽었거나 두 번 넣었을 수 있음. 상대가 빠지면 표시가 거둬진다(한쪽을 뺀 것이므로).
    //   종류 'd'  사장이 뺀 주문(취소했을 수 있는 주문)을 다시 읽은 것일 수 있음. 상대가 빠져 있으면 '뺀 주문과 비슷함'이 붙는다.
    // 짝을 하나만 적어 두면, 그 짝이 빠지거나 다시 읽혀 없어질 때 남은 줄끼리의 겹침을 잊는다 (12-14 네 번째 검증에서 찾음).
    pairs: [],
    rejected: [],    // 사람이 '다른 주문이에요'나 '새 주문이에요'로 확인한 상대 줄들. 다시 견줘도 짝으로 적지 않는다.
    reborn: false,   // 뺐다가 되살린 적이 있는 줄 (취소했을 수 있는 주문이다. 이 줄과 짝이 되는 줄은 종류 'd'로 적는다)
    orig: '',        // 처음 읽힌 그대로의 값
    readNo: 0,       // 몇 번째 읽기에서 나온 줄인지
    open: false,     // 이 줄을 만든 문자가 아직 마감 전인지 (마감 전이면 같은 문자를 다시 읽을 수 있다)
    touched: false,  // 사람이 손댄 줄인지 (고침, 보류, 뺌, 표시 지움). 손댄 줄은 다시 읽어도 바꾸지 않는다.
    ok: [],          // 칸의 모양이 이상해 보여도 사람이 '이대로 맞다'고 확인한 표시 (주소가 짧다, 전화번호 모양이 다르다)
    first: null,     // AI가 읽어 사람에게 처음 보인 값. 내보낼 때 견줘서 사람이 고친 칸을 센다.
  }, extra || {});
}

// AI가 읽은 주문 하나를 표의 한 줄로 바꾼다.
//   thread  { key, phone, msgs }   손님 한 명의 문자 묶음
//   o       AI가 적어 낸 주문 하나
//   today   오늘 날짜 YYYY-MM-DD (한국 날짜)
export function rowFromAI(thread, o, today) {
  const row = newRow({ threadKey: thread.key, custKey: isValidPhone(thread.phone) ? digitsOf(thread.phone) : '', source: 'ai' });
  // 품목과 이름에 줄바꿈이 섞여 오면 한 칸으로 줄인다 (엑셀 칸 안에서 줄이 갈리지 않게)
  row.items = clean(o.items).replace(/\s*\n\s*/g, ' ');
  row.name = clean(o.recipient_name).replace(/\s*\n\s*/g, ' ');
  row.address = clean(o.address).replace(/\s*\n\s*/g, ' ');
  // 박스 수는 1부터 99까지만 받는다 (사람이 고치는 칸과 같은 범위. AI가 엉뚱하게 큰 수를 적어도 그대로 나가지 않게)
  row.boxes = Math.min(99, Math.max(1, parseInt(o.box_count, 10) || 1));
  row.nickname = clean(o.nickname);
  row.shipNote = clean(o.ship_note);
  row.reason = clean(o.reason);
  // AI가 붙인 표시 가운데 사람이 눌러 지울 수 있는 것만 받는다. '칸이 비었다'는 표시는 프로그램이 칸을 보고 직접 계산한다.
  row.marks = [...new Set(Array.isArray(o.flags) ? o.flags : [])].filter((f) => DISMISSABLE.includes(f) && !PROGRAM_ONLY.includes(f));
  // 받는 사람 번호가 문자에 없으면 문자를 보낸 번호를 넣고 표시해 둔다
  const phone = clean(o.recipient_phone);
  if (phone) row.phone = formatPhone(phone);
  else if (isValidPhone(thread.phone)) { row.phone = formatPhone(thread.phone); row.marks.push('phone_from_sender'); }
  // 출고일이 지정된 주문: 날짜가 오늘보다 뒤면 그날까지 맡아 둔다 (코드 안에서는 이 상태를 hold라고 부른다)
  const sd = clean(o.ship_date);
  // 달력에 있는 날짜만 받는다. 2월 30일 같은 없는 날짜는 출고일로 쓰지 않고 사람이 보게 표시한다.
  if (isRealDay(sd)) {
    row.shipDate = sd;
    row.marks.push('ship_date');
    if (sd > today) row.status = 'hold';
    // 날짜 계산은 AI에게만 맡기지 않고 프로그램이 한 번 더 본다.
    // 출고일이 이미 지났으면 손님이 바란 날을 맞출 수 없고, 일요일이면 택배가 쉬는 날일 수 있다. 둘 다 사람이 보게 표시한다.
    // (일요일에도 택배를 보내는 가게라면 이 규칙을 끈다. 첫 사용자에게 듣고 정한다)
    // 이미 지난 날, 일요일, 그리고 두 달 넘게 먼 날(해를 잘못 읽었을 수 있다)은 사람이 한 번 본다
    if ((sd < today || weekdayOf(sd) === '일' || sd > addDays(today, FAR_SHIP_DAYS)) && !row.marks.includes('check_date')) row.marks.push('check_date');
  } else if ((sd || row.shipNote) && !row.marks.includes('check_date')) {
    row.marks.push('check_date'); // 손님이 날짜 얘기를 했는데 출고일을 정하지 못했다 (AI가 적은 날짜가 달력에 없는 날인 것도 같다)
  }
  // 쪼개져 온 문자를 이어 붙인 자리가 주소에 걸리면 주소에 확인 표시를 붙인다 (이음 자리에서 빈칸이 빠졌을 수 있다)
  const addr = row.address.replace(/\s/g, '');
  const fresh = (thread.msgs || []).filter((m) => m.isNew);
  if (addr && fresh.some((m) => seamKeys(m).some((k) => addr.includes(k))) && !row.marks.includes('addr_unclear')) row.marks.push('addr_unclear');
  // 조각 순서가 확실하지 않은 문자에서 나온 주문은 사람이 원문을 보고 확인해야 한다
  if (fresh.some((m) => m.unsure)) row.marks.push('stitch_unsure');
  row.orig = origOf(row);
  return row;
}

// 줄 하나에 붙일 확인 표시를 계산한다 (칸이 비었거나 모양이 틀린 것 + 줄에 붙어 있는 표시)
export function flagsOf(row) {
  const f = [];
  const ok = row.ok || [];
  if (!clean(row.name)) f.push('name_missing');
  // 전화번호가 비었으면 확인으로 넘어갈 수 없다. 모양만 다른 것은 사람이 맞다고 확인했으면 넘어간다.
  if (!isValidPhone(row.phone) && !(clean(row.phone) && ok.includes('phone_invalid'))) f.push('phone_invalid');
  if (!clean(row.address)) f.push('addr_missing');
  else if (!looksLikeAddress(row.address) && !ok.includes('addr_short')) f.push('addr_short');
  if (!clean(row.items)) f.push('items_missing');
  if (row.dup) f.push('dup');
  // 칸이 비었거나 모양이 틀렸다는 표시가 이미 있으면, 같은 칸의 'AI가 확신 없음' 표시는 겹치니 뺀다
  const covered = {
    addr_unclear: f.includes('addr_short') || f.includes('addr_missing'),
    check_items: f.includes('items_missing'),
    check_name: f.includes('name_missing'),
    check_phone: f.includes('phone_invalid'),
  };
  for (const m of row.marks) if (FLAG[m] && !f.includes(m) && !covered[m]) f.push(m);
  return f;
}

// 빨간 표시가 하나라도 있는 줄인지 (화면에서 '고칠 주문'으로 간다)
export const hasRed = (row) => flagsOf(row).some((k) => FLAG[k][1] === 'red');

// 어느 칸에 '틀릴 수 있다'는 표시가 붙어 있는지. 채점과 화면에서 쓴다.
// 알림용 표시(출고일 지정, 추가 주문 합침, 미리 받아 둔 주문)는 '틀릴 수 있다'는 뜻이 아니라 세지 않는다.
export const INFO_ONLY = ['ship_date', 'merged', 'held_due', 'new_msg', 'dup'];
export function flaggedFields(row) {
  const out = new Set();
  for (const k of flagsOf(row)) {
    if (INFO_ONLY.includes(k)) continue;
    out.add(FLAG[k][2]);
  }
  return out; // 'name', 'phone', 'address', 'items', 'ship', '*' 가운데 붙은 것들
}

// 내보낼 수 없는 빈칸이 있는지
export const hasBlank = (r) => !clean(r.items) || !clean(r.name) || !clean(r.phone) || !clean(r.address);

// 대한통운 접수 파일의 한 줄 (엑셀 만들기는 4단계에서 붙인다. 여기서는 칸의 값만 정한다)
export const EXPORT_HEADERS = ['품목명', '받는분성명', '받는분전화번호', '받는분주소(전체, 분할)', '박스수량'];
// 칸 안의 줄바꿈과 겹친 빈칸은 한 칸으로 줄인다 (엑셀 칸 안에서 줄이 갈리면 접수 사이트가 다르게 읽을 수 있다)
const oneLine = (v) => clean(v).replace(/\s+/g, ' ');
export const exportLine = (r) => [oneLine(r.items), oneLine(r.name), formatPhone(r.phone), oneLine(r.address), Number(r.boxes) || 1];
