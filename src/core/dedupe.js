// 겹친 주문 가리기: 같은 주문이 두 번 나가지 않게, 같은 주문일 수 있는 줄을 찾아낸다.
// 판정 규칙은 지금 판(sameCustomer, sameShip, likeItems)에서 가져왔다.
// 확실하지 않은 겹침은 말없이 지우지 않는다. 빨간 표시를 붙이고 사람이 가리게 한다.

import { clean, digitsOf } from './util.js';

// 주소를 견줄 때 쓰는 열쇠: 빈칸과 부호, 숫자 뒤의 동·호·번지·층 글자를 뺀다
// ("101동 202호"와 "101-202"를 같은 주소로 본다)
export const addrKey = (v) => clean(v).replace(/[\s,.·()\[\]\-_\/~]/g, '').replace(/(\d)(동|호|번지|층)/g, '$1');

// 품목에서 수량과 단위를 뺀 글자만 남긴다 ("갈치 2박스" → "갈치")
export const itemWords = (v) => clean(v)
  .replace(/\d+(\.\d+)?\s*(kg|키로|킬로|그램|g|개|박스|마리|미|통|팩|봉|세트|인분|판|호)?/gi, '')
  .replace(/[\s.,()\/+\-xX*·]/g, '');

// 두 품목이 비슷한지: 한쪽이 비었거나, 한쪽이 다른 쪽에 들어 있거나, 글자가 4분의 3 넘게 겹치면 비슷하다고 본다.
// 글자 순서가 달라도 같은 물건으로 본다.
export const likeItems = (a, b) => likeText(itemWords(a), itemWords(b));

// 두 글이 비슷한지: 한쪽이 비었거나, 한쪽이 다른 쪽에 들어 있거나, 짧은 쪽 글자의 4분의 3 넘게가 긴 쪽에 있으면 비슷하다고 본다.
function likeText(x, y) {
  if (!x || !y || x.includes(y) || y.includes(x)) return true;
  const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
  const pool = [...longer];
  let hit = 0;
  for (const ch of shorter) { const i = pool.indexOf(ch); if (i >= 0) { hit += 1; pool.splice(i, 1); } }
  return hit / [...shorter].length >= 0.75;
}

// 두 줄이 같은 손님의 것인지: 같은 번호에서 온 문자, 같은 받는 번호, 같은 주소 가운데 하나라도 맞으면 그렇다.
// 받아 둔 줄(x)은 지금 주소와 처음 읽힌 주소 둘 다와 견준다 (사람이 주소를 고쳤어도 알아보게).
export function sameCustomer(x, r) {
  const pd = digitsOf(r.phone), ad = addrKey(r.address);
  return (x.threadKey !== '' && x.threadKey === r.threadKey)
    || (pd.length >= 9 && digitsOf(x.phone) === pd)
    || (!!r.custKey && x.custKey === r.custKey)
    || (ad.length >= 8 && (addrKey(x.address) === ad || addrKey(String(x.orig || '').split('|')[1] || '') === ad));
}

// 출고일이 같은지: 날짜가 없거나 지났으면 '오늘'로 친다. 받아 둔 줄은 지금 날짜와 처음 읽힌 날짜 둘 다와 견준다.
export function sameShip(x, r, today) {
  const key = (v) => (!clean(v) || clean(v) <= today ? 'today' : clean(v));
  return key(r.shipDate) === key(x.shipDate) || (!!x.orig && key(r.shipDate) === key(String(x.orig).split('|')[2]));
}

// 새 줄 r이 이미 있는 줄 x와 같은 주문일 수 있는지.
// 손님이 같아도 출고일이 다르거나 품목이 분명히 다르면 다른 주문으로 본다.
export const maybeSame = (x, r, today) => sameCustomer(x, r) && sameShip(x, r, today) && likeItems(x.items, r.items);

// 새 줄 r이 어제나 오늘 내보낸 줄 x와 같은 주문일 수 있는지: 번호나 주소가 같고 품목이 비슷하다
export function maybeSent(x, r) {
  const pd = digitsOf(r.phone), ad = addrKey(r.address);
  return likeItems(x.items, r.items)
    && ((pd.length >= 9 && digitsOf(x.phone) === pd) || (ad.length >= 8 && addrKey(x.address) === ad));
}

// 새로 읽힌 줄 r이 사장이 뺀 줄 x를 다시 읽은 것일 수 있는지: 손님이 같고 품목과 주소가 비슷하다.
// (한 손님이 두 곳으로 보낸 주문 가운데 한 곳을 뺐을 때, 남은 곳의 줄까지 걸리지 않게 주소를 같이 본다)
// 뺀 줄은 지금 주소와 처음 읽힌 주소 둘 다와 견준다.
// 출고일은 보지 않는다. 뺀 주문이 날짜만 달리 다시 읽혀("내일 보내주세요") 표시 없이 되살아나면 안 된다 (12-14 검증에서 찾음).
export const maybeDropped = (x, r) => sameCustomer(x, r) && likeItems(x.items, r.items)
  && (likeText(addrKey(x.address), addrKey(r.address)) || likeText(addrKey(String(x.orig || '').split('|')[1] || ''), addrKey(r.address)));

// 한 번의 읽기에서 같이 나온 두 줄이 같은 주문을 두 번 읽은 것일 수 있는지: 받는 곳과 출고일이 같고 품목이 비슷하다.
// 겹치게 나눠 올린 긴 캡처에서 겹친 자리의 주문이 두 줄로 읽히거나, 손님이 같은 문자를 두 번 보냈을 때다 (12-14 세 번째 검증에서 찾음).
// 받는 주소가 다르면 견주지 않는다. 한 손님이 두 곳으로 같은 물건을 보내는 것은 흔하다.
// 둘 다 주소가 없으면 받는 사람 이름이 같을 때만 같은 곳으로 본다 (번호는 보낸 번호로 채운 것일 수 있어서 이름을 본다).
export function maybeTwice(x, r, today) {
  if (!sameShip(x, r, today) || !likeItems(x.items, r.items)) return false;
  const ax = addrKey(x.address), ar = addrKey(r.address);
  if (ax || ar) return ar.length >= 8 && ax === ar;
  const nx = clean(x.name).replace(/\s/g, ''), nr = clean(r.name).replace(/\s/g, '');
  const px = digitsOf(x.phone), pr = digitsOf(r.phone);
  return !!nx && nx === nr && (!px || !pr || px === pr);
}
