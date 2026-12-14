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

// 두 주소가 비슷한지 (한쪽이 비었으면 비슷하다고 본다). 손으로 넣은 줄 가운데 AI가 읽은 줄의 짝을 고를 때 쓴다.
export const likeAddr = (a, b) => likeText(addrKey(a), addrKey(b));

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
// 붙여 넣은 글과 캡처는 묶음 하나에 여러 손님의 주문이 들어 있어서, 같은 묶음이라는 것만으로는 같은 손님으로 보지 않는다
// (묶음 이름표가 번호가 아니다. 12-14 네 번째 검증을 반영하다 찾음).
export function sameCustomer(x, r) {
  const pd = digitsOf(r.phone), ad = addrKey(r.address);
  return (/^\d+$/.test(x.threadKey) && x.threadKey === r.threadKey)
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

// maybeDropped는 빈 주소를 어느 주소와도 비슷하다고 본다. 새로 읽힌 줄을 뺀 줄과 견줄 때는 그 편이 안전하다(막는 쪽).
// 그런데 같은 '비슷함'으로 짝을 따라가 다른 줄의 자리를 잇거나(dupChain, overlapOfLive), 사람이 고친 줄에 새로 막는 표시를 붙이면(recheckDropped)
// 빈 주소 하나를 다리 삼아 다른 곳으로 가는 주문까지 같은 주문으로 엮였다. 취소한 주문이 다른 주문의 짝을 달고 나가거나,
// 남길 주문에 '뺀 주문과 비슷함'이 붙어 안내대로 빼면 빠졌다 (12-14 일곱 번째 검증에서 찾음). 그런 자리에는 아래의 엄한 견주기를 쓴다.
//   두 줄의 받는 곳이 둘 다 없거나, 둘 다 있고 비슷할 때만 비슷하다. 한쪽만 비었으면 비슷하지 않다.
//   firm이면 주소록이 채운 주소는 받는 곳으로 치지 않는다 (손님이 이번에 적은 곳이 아니다). 처음 읽힌 주소와 사람이 적은 주소만 본다.
export function addrsOf(r, firm = false) {
  const out = [String(r.orig || '').split('|')[1] || ''];
  if (!(firm && (r.marks || []).includes('addr_from_memory'))) out.push(r.address);
  return out.map((v) => addrKey(v)).filter(Boolean);
}
export function spotLike(a, b, firm = false) {
  const x = addrsOf(a, firm), y = addrsOf(b, firm);
  if (!x.length || !y.length) return !x.length && !y.length;
  return x.some((p) => y.some((q) => likeText(p, q)));
}
export const maybeDroppedStrict = (x, r, firm = false) => sameCustomer(x, r) && likeItems(x.items, r.items) && spotLike(x, r, firm);

// 같은 곳으로 보내는 주소인지 견줄 때 쓰는 열쇠: addrKey에 더해, 맨 앞 시·도 이름의 꼬리(특별시, 광역시, 시, 도)를 뗀다.
// ("서울특별시 가나구"와 "서울시 가나구"와 "서울 가나구"를 같은 곳으로 본다)
const CITY = /^(서울|부산|대구|인천|광주|대전|울산|세종|제주|경기|강원)(특별자치시|특별자치도|특별시|광역시|시|도)?/;
// 이름이 줄여 쓰이는 도 ("경상남도"와 "경남"). 서울만 맞춰 두어서, 다른 도의 줄임말로 갈린 같은 주문 두 줄을 못 잡았다 (12-14 다섯 번째 검증에서 찾음).
const PROVINCE = [[/^(충청북도|충북)/, '충북'], [/^(충청남도|충남)/, '충남'], [/^(전라북도|전북특별자치도|전북)/, '전북'],
  [/^(전라남도|전남)/, '전남'], [/^(경상북도|경북)/, '경북'], [/^(경상남도|경남)/, '경남']];
// 견주는 열쇠들. '제주시', '광주시'는 도 이름(제주도, 광주광역시)일 수도 있고 시 이름(제주도 제주시, 경기도 광주시)일 수도 있어서,
// '시'를 뗀 열쇠와 남긴 열쇠를 둘 다 본다. 전에는 '시'를 늘 떼어서 "제주특별자치도 제주시 연동"과 앞이 잘린 "제주시 연동"을,
// "경기도 광주시 오포읍"과 "광주시 오포읍"을 다른 곳으로 봤다 (12-14 여섯 번째 검증에서 찾음).
const province = (k) => PROVINCE.reduce((acc, [re, to]) => acc.replace(re, to), k);
const spotKeys = (v) => {
  const k = addrKey(v);
  const m = k.match(CITY);
  const keys = [province(k.replace(CITY, '$1'))];
  if (m && m[2] === '시') keys.push(province(k));
  return keys;
};

// 받는 곳이 같은 곳인지 가장 엄하게 본다: 둘 다 없거나, 둘 다 있고 글자가 같다 (시·도 이름의 꼴만 다른 것은 같게 본다).
// 앞이나 뒤가 잘린 주소, 비슷하기만 한 주소는 같은 곳으로 보지 않는다. 처음 읽힌 주소와 지금 주소를 둘 다 본다 (firm이면 주소록이 채운 주소는 뺀다).
// 뺀 줄이 '겹쳐서 뺀 것'이라고 보고 표시 없이 다른 줄의 자리를 잇게 할 때(applyRead의 dupChain) 쓴다. 그때는 틀리면 취소한 주문이 말없이 나가서
// 아주 엄하게 본다. 호수 없이 잘려 읽힌 301호 주소를 다리 삼아, 취소한 303호 주문이 301호 주문의 자리를 이어 표시 없이 나갔다 (12-14 아홉 번째 검증에서 찾음).
export function firmSpot(a, b, firm = false) {
  const x = addrsOf(a, firm), y = addrsOf(b, firm);
  if (!x.length || !y.length) return !x.length && !y.length;
  return x.some((p) => y.some((q) => spotKeys(p).some((kp) => spotKeys(q).includes(kp))));
}

// 두 주소가 같은 곳인지: 똑같거나, 한쪽이 다른 쪽의 앞이나 뒤가 잘린 것이다 (짧은 쪽이 8글자 넘을 때만. "12"는 어디에나 들어 있다).
// 겹쳐 찍힌 캡처의 두 장에서 같은 말풍선이 한쪽은 끝이, 한쪽은 앞이 잘려 읽히는 일이 있다 (12-14 네 번째 검증에서 찾음).
// "다라로 12 301호"와 "다라로 12 302호"처럼 끝자리만 다른 주소는 같은 곳으로 보지 않는다.
export function sameSpot(a, b) {
  const near = (ka, kb) => {
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
    return short.length >= 8 && (long.startsWith(short) || long.endsWith(short));
  };
  return spotKeys(a).some((ka) => spotKeys(b).some((kb) => near(ka, kb)));
}

// 한 번의 읽기에서 같이 나온 두 줄이 같은 주문을 두 번 읽은 것일 수 있는지: 받는 곳이 같고 품목이 비슷하다.
// 겹치게 나눠 올린 긴 캡처에서 겹친 자리의 주문이 두 줄로 읽히거나, 손님이 같은 문자를 두 번 보냈을 때다 (12-14 세 번째 검증에서 찾음).
// 받는 주소가 다르면 견주지 않는다. 한 손님이 두 곳으로 같은 물건을 보내는 것은 흔하다.
// 둘 다 주소가 없으면 받는 사람 이름이 같을 때만 같은 곳으로 본다 (번호는 보낸 번호로 채운 것일 수 있어서 이름을 본다).
// 출고일은 둘 다 적혀 있는데 서로 다를 때만 다른 주문으로 본다. 한쪽만 적혀 있으면 같은 말을 한쪽에서만 날짜로 읽은 것일 수 있다
// (12-14 네 번째 검증에서 찾음. 같은 곳에 오늘 하나, 며칠 뒤 하나를 따로 보내는 주문이면 사장이 '다른 주문이에요'를 한 번 누른다).
export function maybeTwice(x, r, today) {
  const dx = clean(x.shipDate) > today ? clean(x.shipDate) : '', dr = clean(r.shipDate) > today ? clean(r.shipDate) : '';
  if ((dx && dr && dx !== dr) || !likeItems(x.items, r.items)) return false;
  const ax = addrKey(x.address), ar = addrKey(r.address);
  if (ax || ar) return sameSpot(x.address, r.address);
  const nx = clean(x.name).replace(/\s/g, ''), nr = clean(r.name).replace(/\s/g, '');
  const px = digitsOf(x.phone), pr = digitsOf(r.phone);
  return !!nx && nx === nr && (!px || !pr || px === pr);
}
