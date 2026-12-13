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
// 못 찾으면 null.
export function findBookColumns(rows) {
  const norm = (v) => clean(v).replace(/\s/g, '');
  // 같은 종류의 칸이 여럿이면(보내는 분 전화, 받는 분 전화) '받는/수취/수령/고객'이 붙은 칸을 고른다
  const pick = (cells, test) => {
    const hits = cells.map((c, i) => [norm(c), i]).filter(([c]) => test(c));
    const pref = hits.find(([c]) => /받는|수취|수령|수하|고객/.test(c) && !/보내는|송하|발송/.test(c));
    const plain = hits.find(([c]) => !/보내는|송하|발송/.test(c));
    return (pref || plain || [null, -1])[1];
  };
  for (let h = 0; h < Math.min(rows.length, 15); h++) {
    const cells = rows[h] || [];
    const phone = pick(cells, (c) => /전화|연락처|휴대|핸드폰|HP|TEL/i.test(c));
    const addr = pick(cells, (c) => /주소/.test(c) && !/우편/.test(c));
    if (phone < 0 || addr < 0) continue;
    const name = pick(cells, (c) => /성명|이름|받는분$|받는사람|수취인|수령인|수하인|고객명/.test(c));
    return { head: h, phone, addr, name };
  }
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
//   date  이 파일의 날짜. 같은 주소가 여러 파일에 있으면 가장 최근 날짜를 남긴다.
// 돌려주는 값: { rows: 넣은 줄 수, skipped: 번호나 주소가 없어 건너뛴 줄 수 }. 칸을 못 찾았으면 null.
export function collectBook(found, rows, date) {
  const col = findBookColumns(rows);
  if (!col) return null;
  let used = 0, skipped = 0;
  for (const r of rows.slice(col.head + 1)) {
    if (!r || !r.some((c) => clean(c))) continue; // 빈 줄
    const digits = phoneDigitsFromCell(r[col.phone]);
    const address = clean(r[col.addr]).replace(/\s+/g, ' ');
    if (!isValidPhone(digits) || address.length < 6) { skipped += 1; continue; }
    used += 1;
    const entry = { name: col.name >= 0 ? clean(r[col.name]).slice(0, 60) : '', phone: formatPhone(digits), address: address.slice(0, 300), date };
    const list = found[digits] || (found[digits] = []);
    const same = list.find((e) => squash(e.address) === squash(address));
    if (!same) list.push(entry);
    else if (date > same.date) { same.date = date; if (entry.name) same.name = entry.name; }
  }
  return { rows: used, skipped };
}

// 모은 주소를 손님마다 최근 것부터 BOOK_KEEP개만 남긴다
export function trimBook(found) {
  for (const key of Object.keys(found)) found[key] = found[key].sort((a, b) => b.date.localeCompare(a.date)).slice(0, BOOK_KEEP);
  return found;
}

// 한 손님의 기억한 주소(mine)에 엑셀에서 모은 주소(incoming)를 합친다.
// 이미 기억한 주소는 그대로 두고 없는 주소만 더한 뒤, 최근 것부터 BOOK_KEEP개를 남긴다.
// 바뀐 것이 없으면 null (DB에 다시 적지 않는다).
export function mergeEntries(mine, incoming) {
  const merged = (mine || []).slice();
  for (const e of incoming || []) {
    if (!merged.some((m) => squash(m.address) === squash(e.address))) merged.push(e);
  }
  merged.sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')));
  const out = merged.slice(0, BOOK_KEEP);
  return JSON.stringify(out) === JSON.stringify(mine || []) ? null : out;
}
