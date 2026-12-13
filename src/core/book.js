// 지난 엑셀로 단골 주소록 채우기 (규칙). 지금 판의 importPastExcel에서 가져왔다.
// 전에 대한통운에 올린 엑셀의 줄에서 받는 분의 이름, 전화번호, 주소를 꺼내 번호별로 모은다.
// 여기에는 파일도 DB도 없다. 엑셀 읽기는 xlsxread.js, DB에 합치기는 서버(worker/bookimport.js)가 한다.

import { clean, formatPhone, isValidPhone } from './util.js';

const squash = (a) => clean(a).replace(/\s/g, '');
export const BOOK_KEEP = 3; // 손님 한 명에게 기억하는 주소 수 (shop.js의 rememberAddresses와 같은 값)

// 엑셀 칸의 전화번호를 숫자로 바꾼다. 숫자 칸으로 저장돼 앞의 0이 지워진 번호는 0을 되살린다.
export function phoneDigitsFromCell(v) {
  let d = clean(v).replace(/\D/g, '');
  if (d.startsWith('82') && d.length >= 11) d = '0' + d.slice(2); // +82 10 ... 로 적힌 번호
  if (d && !d.startsWith('0') && d.length >= 8 && d.length <= 10) d = '0' + d;
  return d;
}

// 엑셀 한 장(줄들의 배열)에서 받는 분의 이름, 전화번호, 주소가 어느 칸인지 찾는다.
// 제목 줄의 글자로 찾고, 제목 줄이 없으면 이 프로그램이 내보내는 순서(품목, 이름, 전화, 주소, 박스)로 본다.
// 못 찾으면 null. 누구의 칸인지 가릴 수 없을 때도 null이다 (틀린 사람의 주소를 기억하느니 못 읽었다고 알린다).
//
// 지킬 것 (12-14 검증에서 찾은 것)
//   보내는 분, 구매자, 주문자의 칸은 고르지 않는다. 받는 분 전화에 구매자 주소가 짝지어지면 틀린 주소가 노란 표시만 달고 나간다.
//   같은 종류의 칸이 여럿인데 제목만으로 못 가리면, 윗줄의 묶음 제목(보내는분 | 받는분)이나 왼쪽 칸의 제목으로 가린다.
//   주소와 상세주소가 따로 있으면 이어 붙인다 (동과 호수가 빠진 주소를 기억하지 않게).
const RECEIVER = /받는|받으시는|수취|수령|수하|고객|배송/;
const SENDER = /보내는|보내시는|송하|발송|구매자|주문자|주문인|입금자|결제자|판매자/;
const sideOf = (c) => (SENDER.test(c) ? 'send' : RECEIVER.test(c) ? 'recv' : '');
const KIND = {
  phone: (c) => /전화|연락처|휴대|핸드폰|모바일|HP|TEL/i.test(c),
  addr: (c) => /주소|배송지/.test(c) && !/우편|메일|mail|상세|메모|메시지|요청/i.test(c),
  detail: (c) => /상세/.test(c) && /주소|배송지/.test(c),
  name: (c) => /성명|이름|받는분$|받는사람|수취인|수령인|수하인|고객명/.test(c),
};
export function findBookColumns(rows) {
  const norm = (v) => clean(v).replace(/\s/g, '');
  let headerish = false; // 제목 줄처럼 생긴 줄이 있었는지 (있었는데 못 골랐으면 자리 순서로 넘겨짚지 않는다)
  for (let h = 0; h < Math.min(rows.length, 15); h++) {
    const cells = (rows[h] || []).map(norm);
    if (!cells.some(KIND.phone) || !cells.some((c) => KIND.addr(c) || KIND.detail(c))) continue;
    headerish = true;
    // 칸마다 누구의 칸인지: 제 글자에 적혀 있으면 그것, 아니면 둘레를 보고 짐작한 것(ctx)
    const own = cells.map(sideOf);
    // 윗줄이 묶음 제목이면(보내는분 | 받는분) 그 묶음을 오른쪽으로 이어서 본다. 없으면 같은 줄의 왼쪽 칸에서 이어 본다.
    const above = h > 0 ? (rows[h - 1] || []).map(norm) : [];
    const grouped = above.some((c) => sideOf(c));
    const ctx = [];
    let carry = '';
    for (let i = 0; i < cells.length; i++) {
      if (grouped) { if (above[i]) carry = sideOf(above[i]); } else if (own[i]) carry = own[i];
      ctx.push(own[i] || carry);
    }
    // 한 종류의 칸을 고른다: 받는 분이라고 적힌 칸이 먼저다. 없으면 누구 것인지 안 적힌 칸인데,
    // 그런 칸이 여럿이면 둘레를 보고 받는 분 쪽을 고르고, 보내는 쪽으로 보이는 칸은 뺀다.
    const pick = (test) => {
      const hits = cells.map((c, i) => i).filter((i) => test(cells[i]));
      const marked = hits.find((i) => own[i] === 'recv');
      if (marked !== undefined) return marked;
      const plain = hits.filter((i) => !own[i]);
      if (plain.length <= 1) return plain.length ? plain[0] : -1;
      const near = plain.find((i) => ctx[i] === 'recv');
      if (near !== undefined) return near;
      const unknown = plain.find((i) => !ctx[i]);
      return unknown !== undefined ? unknown : -1;
    };
    const phone = pick(KIND.phone);
    const addr = pick(KIND.addr);
    if (phone < 0 || addr < 0) continue;
    const out = { head: h, phone, addr, name: pick(KIND.name) };
    // 상세주소 칸: 고른 주소 칸의 오른쪽에 있고 보내는 쪽이 아닌 첫 칸
    const detail = cells.findIndex((c, i) => i > addr && KIND.detail(c) && own[i] !== 'send' && ctx[i] !== 'send');
    if (detail >= 0) out.detail = detail;
    return out;
  }
  if (headerish) return null;
  // 제목 줄을 못 찾았을 때: 셋째 칸이 전화번호처럼 생겼으면 이 프로그램의 순서로 본다
  const looksPhone = (v) => /^0?1\d{8,9}$|^0\d{8,10}$/.test(clean(v).replace(/\D/g, ''));
  if (rows.some((r) => r && looksPhone(r[2]) && clean(r[3]).length >= 6)) return { head: -1, phone: 2, addr: 3, name: 1 };
  return null;
}

// 파일 이름에 적힌 날짜(대한통운_20261201.xlsx)를 YYYY-MM-DD로 꺼낸다. 없거나 달력에 없는 날이면 빈 글자.
export function dateFromName(name) {
  const m = /(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})/.exec(clean(name));
  if (!m) return '';
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day ? day : '';
}

// 엑셀 한 장의 줄에서 손님 주소를 모아 found(번호 → 주소 목록)에 더한다.
//   date     이 파일의 날짜. 같은 주소가 여러 파일에 있으면 가장 최근 날짜를 남긴다.
//   undated  파일 이름에 날짜가 없어 올린 날을 날짜로 적은 파일인지. 그런 주소는 언제 것인지 모르므로
//            합칠 때 기억하던 주소를 밀어내지 않는다 (mergeEntries).
// 돌려주는 값: { rows: 넣은 줄 수, skipped: 번호나 주소가 없어 건너뛴 줄 수 }. 칸을 못 찾았으면 null.
export function collectBook(found, rows, date, undated = false) {
  const col = findBookColumns(rows);
  if (!col) return null;
  let used = 0, skipped = 0;
  for (const r of rows.slice(col.head + 1)) {
    if (!r || !r.some((c) => clean(c))) continue; // 빈 줄
    const digits = phoneDigitsFromCell(r[col.phone]);
    // 상세주소가 따로 있으면 주소 뒤에 이어 붙인다
    const address = `${clean(r[col.addr])} ${col.detail >= 0 ? clean(r[col.detail]) : ''}`.trim().replace(/\s+/g, ' ');
    if (!isValidPhone(digits) || address.length < 6) { skipped += 1; continue; }
    used += 1;
    const entry = { name: col.name >= 0 ? clean(r[col.name]).slice(0, 60) : '', phone: formatPhone(digits), address: address.slice(0, 300), date };
    if (undated) entry.undated = true;
    const list = found[digits] || (found[digits] = []);
    const same = list.find((e) => squash(e.address) === squash(address));
    if (!same) list.push(entry);
    // 같은 주소가 날짜를 아는 파일에도 있으면 그 날짜를 쓴다
    else if (same.undated && !undated) { same.date = date; delete same.undated; if (entry.name) same.name = entry.name; }
    else if (!undated && date > same.date) { same.date = date; if (entry.name) same.name = entry.name; }
  }
  return { rows: used, skipped };
}

// 모은 주소를 손님마다 최근 것부터 BOOK_KEEP개만 남긴다. 날짜를 모르는 주소는 날짜를 아는 주소 뒤에 둔다.
export function trimBook(found) {
  for (const key of Object.keys(found)) {
    found[key] = found[key].sort((a, b) => (a.undated ? 1 : 0) - (b.undated ? 1 : 0) || b.date.localeCompare(a.date)).slice(0, BOOK_KEEP);
  }
  return found;
}

// 한 손님의 기억한 주소(mine)에 엑셀에서 모은 주소(incoming)를 합친다.
// 이미 기억한 주소는 그대로 두고 없는 주소만 더한 뒤, 최근 것부터 BOOK_KEEP개를 남긴다.
// 날짜를 모르는 주소(이름에 날짜가 없는 파일에서 온 것)는 자리가 남을 때만 맨 뒤에 더한다.
// 올린 날을 날짜로 적었을 뿐 언제 보낸 주소인지 모르므로, 실제로 보낸 주소를 밀어내거나 앞에 서면 안 된다 (12-14 검증에서 찾음).
// 바뀐 것이 없으면 null (DB에 다시 적지 않는다).
export function mergeEntries(mine, incoming) {
  const has = (list, e) => list.some((m) => squash(m.address) === squash(e.address));
  const strip = ({ undated, ...rest }) => rest; // 날짜를 모른다는 표시는 주소록에 적지 않는다
  const merged = (mine || []).slice();
  for (const e of (incoming || []).filter((x) => !x.undated)) if (!has(merged, e)) merged.push(e);
  merged.sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')));
  const out = merged.slice(0, BOOK_KEEP);
  for (const e of (incoming || []).filter((x) => x.undated)) {
    if (out.length >= BOOK_KEEP) break;
    if (!has(out, e)) out.push(strip(e));
  }
  return JSON.stringify(out) === JSON.stringify(mine || []) ? null : out;
}
