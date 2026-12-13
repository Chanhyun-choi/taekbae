// 지난 엑셀로 단골 주소록 채우기 (서버 쪽). 사장이 전에 대한통운에 올린 엑셀을 올리면
// 받는 분의 이름, 전화번호, 주소를 번호별로 주소록에 합친다. 넘긴 첫날부터 단골의 주소가 채워지게 하려는 것이다.
//
// 지킬 것
//   이미 기억한 주소는 지우지 않는다. 없는 주소만 더하고, 손님마다 최근 3개를 남긴다.
//   이름에 날짜가 없는 파일의 주소는 자리가 남을 때만 뒤에 더한다 (언제 것인지 몰라서, 실제로 보낸 주소를 밀어내지 않는다).
//   이미 읽어 둔 주문 줄은 건드리지 않는다. 채운 주소록은 다음에 읽는 주문부터 쓰인다.
//   주소록의 보관 기간(book_days)보다 오래된 파일은 넣지 않는다. 넣어도 곧 지워질 자료다.
//   주문 자료와 같은 문(mutate)으로 싣는다. 마감이 같은 손님의 주소를 적는 순간과 겹쳐도 한쪽이 지워지지 않는다.

import { bytesOf, TooLong } from './http.js';
import { mutate } from './store.js';
import { readXlsx, XlsxError } from '../core/xlsxread.js';
import { collectBook, trimBook, mergeEntries, dateFromName } from '../core/book.js';
import { addDays, clean, dayOf, localDigits, formatPhone, isValidPhone } from '../core/util.js';

export const MAX_BOOK_FILES = 20;                 // 한 번에 올리는 엑셀 수
export const MAX_BOOK_BYTES = 6 * 1024 * 1024;    // 한 번에 올리는 엑셀을 모두 더한 크기
export const MAX_BOOK_PEOPLE = 3000;              // 한 번에 주소록에 넣는 손님 수
const PER_STMT = 200;                             // 질의 하나에 싣는 손님 수 (질의에 넣는 값의 크기 한도 안쪽)

export const bookCountOf = async (env, shopId) =>
  ((await env.DB.prepare('SELECT COUNT(*) AS n FROM book WHERE shop_id = ?').bind(shopId).first()) || { n: 0 }).n;

// 올린 엑셀들을 읽어 주소록에 합친다. 화면에 보일 알림 글을 돌려준다.
export async function importBook(env, shop, request, now) {
  let form;
  try {
    const body = await bytesOf(request, MAX_BOOK_BYTES + 256 * 1024);
    form = await new Response(body, { headers: { 'Content-Type': request.headers.get('Content-Type') || '' } }).formData();
  } catch (e) {
    return e instanceof TooLong ? '파일이 너무 커요. 몇 개씩 나눠서 올려 주세요. 주소록은 바뀌지 않았어요.' : '엑셀 파일을 골라 주세요.';
  }
  const files = form.getAll('files').filter((f) => f && typeof f === 'object' && typeof f.arrayBuffer === 'function' && f.size > 0);
  if (!files.length) return '엑셀 파일을 골라 주세요.';
  if (files.length > MAX_BOOK_FILES) return `한 번에 ${MAX_BOOK_FILES}개까지 올릴 수 있어요. 나눠서 올려 주세요. 주소록은 바뀌지 않았어요.`;

  // 1. 파일마다 읽어서 번호별로 모은다
  const today = dayOf(now);
  const oldest = addDays(today, -shop.book_days);
  const found = {};
  const unreadable = [];
  let nFiles = 0, nSkipped = 0, nOld = 0;
  for (const file of files) {
    // 파일 이름에 날짜가 있으면 그 날짜로, 없으면 오늘로 친다. 앞날로 적힌 날짜는 오늘로 본다.
    // 날짜가 없는 파일의 주소는 언제 것인지 모른다. 기억하던 주소를 밀어내지 않게 표시해 둔다(undated).
    const named = dateFromName(file.name);
    let date = named || today;
    if (date > today) date = today;
    if (date < oldest) { nOld += 1; continue; }
    try {
      let used = false;
      for (const rows of await readXlsx(new Uint8Array(await file.arrayBuffer()))) {
        const got = collectBook(found, rows, date, !named);
        if (!got) continue;
        used = true;
        nSkipped += got.skipped;
      }
      if (used) nFiles += 1; else unreadable.push(file.name);
    } catch (e) {
      if (!(e instanceof XlsxError)) throw e;
      unreadable.push(file.name);
    }
  }
  trimBook(found);
  const all = Object.keys(found);
  const keys = all.slice(0, MAX_BOOK_PEOPLE);

  // 2. 주소록에 합친다. 이 손님들의 지금 주소록을 꺼내 견주고, 바뀐 손님만 싣는다.
  let fresh = 0, more = 0;
  if (keys.length) {
    const done = await mutate(env, shop.id, now, async (state, tx) => {
      fresh = 0; more = 0; // 다른 요청과 겹쳐 다시 할 때 처음부터 센다
      const have = new Map();
      const res = await env.DB.prepare('SELECT cust_key, entries FROM book WHERE shop_id = ? AND cust_key IN (SELECT value FROM json_each(?))')
        .bind(shop.id, JSON.stringify(keys)).all();
      for (const b of res.results) have.set(b.cust_key, JSON.parse(b.entries));
      const changed = [];
      for (const k of keys) {
        const merged = mergeEntries(have.get(k), found[k]);
        if (!merged) continue;
        if (have.has(k)) more += 1; else fresh += 1;
        changed.push({ k, entries: JSON.stringify(merged), last: merged[0].date });
      }
      for (let i = 0; i < changed.length; i += PER_STMT) {
        tx.also(env.DB.prepare(`INSERT INTO book (shop_id, cust_key, entries, last_date)
          SELECT ?, json_extract(j.value, '$.k'), json_extract(j.value, '$.entries'), json_extract(j.value, '$.last')
          FROM json_each(?) AS j WHERE true
          ON CONFLICT (shop_id, cust_key) DO UPDATE SET entries = excluded.entries, last_date = excluded.last_date`)
          .bind(shop.id, JSON.stringify(changed.slice(i, i + PER_STMT))));
      }
    });
    if (!done) return '가게를 찾지 못했어요.';
  }

  // 3. 사장에게 알릴 글
  const names = unreadable.slice(0, 5).map((n) => clean(n).slice(0, 40)).join(', ');
  const parts = [];
  if (keys.length) {
    parts.push(`엑셀 ${nFiles}개에서 손님 ${keys.length}명의 주소를 읽었어요. 새로 기억한 손님은 ${fresh}명, 주소를 더한 손님은 ${more}명이에요.`);
    if (!fresh && !more) parts.push('더할 주소가 없었어요. 이미 기억하고 있는 주소이거나, 손님마다 3개까지인 자리가 차 있어요.');
  } else {
    parts.push('주소를 하나도 찾지 못했어요. 주소록은 바뀌지 않았어요.');
  }
  if (all.length > keys.length) parts.push(`손님이 너무 많아 ${MAX_BOOK_PEOPLE}명까지만 넣었어요. 파일을 나눠서 다시 올려 주세요.`);
  if (nSkipped) parts.push(`전화번호나 주소가 없는 줄 ${nSkipped}개는 건너뛰었어요.`);
  if (nOld) parts.push(`${shop.book_days}일이 넘은 파일 ${nOld}개는 넣지 않았어요.`);
  if (unreadable.length) parts.push(`읽지 못한 파일 ${unreadable.length}개: ${names}${unreadable.length > 5 ? ' 등' : ''}. 엑셀 파일(.xlsx)이 아니거나, 받는 분의 전화번호와 주소 칸을 찾지 못했어요.`);
  return parts.join(' ');
}

// 주소록을 모두 지운다. 이미 주문 줄에 채워 둔 주소는 그대로 남는다.
export async function clearBook(env, shop, now) {
  const done = await mutate(env, shop.id, now, (state, tx) => {
    tx.also(env.DB.prepare('DELETE FROM book WHERE shop_id = ?').bind(shop.id));
  });
  return done ? '기억한 손님 주소를 모두 지웠어요.' : '가게를 찾지 못했어요.';
}

/* ---------- 손님 한 명 찾기, 지우기 ---------- */

// 손님이 "내 정보를 보여 달라, 지워 달라"고 했을 때 쓰는 길이다. 전화번호 하나로 주소록에서 찾는다.
// 찾는 곳은 둘이다.
//   그 번호로 주문한 손님의 기록 (주소록의 열쇠가 그 번호다)
//   다른 손님이 그 번호의 사람에게 보낸 주소 (선물처럼 받는 분이 따로인 주문. 기록 안의 받는 분 번호가 그 번호다)
// 문자와 주문 줄은 건드리지 않는다. 그것들은 파일을 만든 뒤 보관 기간이 지나면 예약 실행이 지운다.

const BAD_PHONE = '전화번호를 다시 확인해 주세요. 숫자로 적어 주세요. 주소록은 바뀌지 않았어요.';
// 기록에 적힌 글에서 전화번호 사이에 끼는 글자를 뺀 모습. DB에서 번호가 든 줄을 추릴 때 쓴다.
const SQUEEZED = "replace(replace(replace(replace(replace(entries, '-', ''), ' ', ''), '.', ''), '(', ''), ')', '')";

// 주소록에서 이 번호가 걸린 줄을 꺼낸다. 반드시 가게 id로 거른다.
// DB에서는 번호가 글자로 들어 있는 줄을 넉넉히 추리고(주소에 같은 숫자가 든 줄도 딸려 온다),
// 정말 그 번호의 것인지는 여기서 받는 분 번호를 숫자만 남겨 견준다.
//   own      이 번호로 주문한 손님의 기록인지
//   entries  그 줄에 기억한 주소 전부
//   mine     그 가운데 이 번호의 것 (own이면 전부)
async function hitsOf(env, shopId, digits) {
  // 맨 앞의 0을 뺀 숫자로 찾는다. 예전에 +82 모양(+821000000201)으로 기억된 번호도 걸리게 한다 (12-14 네 번째 검증에서 찾음).
  const res = await env.DB.prepare(`SELECT cust_key, entries FROM book WHERE shop_id = ? AND (cust_key = ? OR ${SQUEEZED} LIKE ?) ORDER BY cust_key`)
    .bind(shopId, digits, `%${digits.slice(1)}%`).all();
  const hits = [];
  for (const b of res.results) {
    const entries = JSON.parse(b.entries);
    const own = b.cust_key === digits;
    const mine = own ? entries : entries.filter((e) => localDigits(e.phone) === digits);
    if (mine.length) hits.push({ key: b.cust_key, own, entries, mine });
  }
  return hits;
}

// 찾기. 설정 화면에 넘길 것을 돌려준다: 알림 글(bookNotice)과, 찾았으면 보여 줄 주소들(bookFound).
//   bookFound.phone  찾은 번호 (지우기 단추가 이 번호를 다시 보낸다)
//   bookFound.list   주소 하나씩. via는 그 주소를 보낸 다른 손님의 번호다(이 번호로 주문한 기록이면 빈 글자).
export async function findInBook(env, shop, phone) {
  const digits = localDigits(phone);
  if (!isValidPhone(digits)) return { bookNotice: BAD_PHONE };
  const list = [];
  for (const h of await hitsOf(env, shop.id, digits)) {
    for (const e of h.mine) {
      list.push({ name: clean(e.name), phone: clean(e.phone), address: clean(e.address), date: e.undated ? '' : clean(e.date), via: h.own ? '' : formatPhone(h.key) });
    }
  }
  if (!list.length) return { bookNotice: `${formatPhone(digits)} 번호로 기억한 주소가 없어요.` };
  return { bookNotice: `${formatPhone(digits)} 번호로 기억한 주소 ${list.length}개를 찾았어요.`, bookFound: { phone: formatPhone(digits), list } };
}

// 지우기. 이 번호로 주문한 손님의 기록은 통째로, 다른 손님의 기록에서는 이 번호로 보낸 주소만 지운다.
// 주문 자료와 같은 문(mutate)을 지난다. 마감이 같은 손님의 주소를 적는 순간과 겹치면 처음부터 다시 한다.
// 이미 주문 줄에 채워 둔 주소는 그대로 남는다.
export async function dropFromBook(env, shop, phone, now) {
  const digits = localDigits(phone);
  if (!isValidPhone(digits)) return BAD_PHONE;
  let n = 0;
  const done = await mutate(env, shop.id, now, async (state, tx) => {
    n = 0; // 다른 요청과 겹쳐 다시 할 때는 처음부터 센다
    for (const h of await hitsOf(env, shop.id, digits)) {
      n += h.mine.length;
      const rest = h.entries.filter((e) => !h.mine.includes(e));
      if (rest.length) tx.also(env.DB.prepare('UPDATE book SET entries = ? WHERE shop_id = ? AND cust_key = ?').bind(JSON.stringify(rest), shop.id, h.key));
      else tx.also(env.DB.prepare('DELETE FROM book WHERE shop_id = ? AND cust_key = ?').bind(shop.id, h.key));
    }
  });
  if (!done) return '가게를 찾지 못했어요.';
  return n ? `${formatPhone(digits)} 번호로 기억한 주소 ${n}개를 지웠어요.` : `${formatPhone(digits)} 번호로 기억한 주소가 없어요. 주소록은 바뀌지 않았어요.`;
}
