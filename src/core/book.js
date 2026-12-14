// 지난 엑셀로 단골 주소록 채우기 (규칙). 지금 판의 importPastExcel에서 가져왔다.
// 전에 대한통운에 올린 엑셀의 줄에서 받는 분의 이름, 전화번호, 주소를 꺼내 번호별로 모은다.
// 여기에는 파일도 DB도 없다. 엑셀 읽기는 xlsxread.js, DB에 합치기는 서버(worker/bookimport.js)가 한다.

import { clean, formatPhone, isValidPhone } from './util.js';

const squash = (a) => clean(a).replace(/\s/g, '');
export const BOOK_KEEP = 3; // 손님 한 명에게 기억하는 주소 수 (shop.js의 rememberAddresses와 같은 값)

// 엑셀 칸의 전화번호를 숫자로 바꾼다. 숫자 칸으로 저장돼 앞의 0이 지워진 번호는 0을 되살린다.
export function phoneDigitsFromCell(v) {
  let d = clean(v).replace(/\D/g, '');
  // +82 10 ... 로 적힌 번호. '+'가 적혀 있으면 길이와 상관없이 나라 번호를 뗀다 ('+82 2-…'는 서울 집 전화 02-…다. 12-14 다섯 번째 검증)
  if (d.startsWith('82') && (d.length >= 11 || /^\s*\+\s*82/.test(clean(v)))) d = '0' + d.slice(2);
  if (d && !d.startsWith('0') && d.length >= 8 && d.length <= 10) d = '0' + d;
  return d;
}

// 엑셀 한 장(줄들의 배열)에서 받는 분의 이름, 전화번호, 주소가 어느 칸인지 찾는다.
// 제목 줄의 글자로 찾고, 제목 줄이 없으면 이 프로그램이 내보내는 순서(품목, 이름, 전화, 주소, 박스)로 본다.
// 못 찾으면 null. 누구의 칸인지 가릴 수 없을 때도 null이다 (틀린 사람의 주소를 기억하느니 못 읽었다고 알린다).
// 주소록에서 채운 주소는 노란 표시만 달고 파일로 나가므로, 애매하면 읽지 않는 쪽으로 기울인다.
//
// 지킬 것 (12-14의 검증 두 번에서 찾은 것)
//   보내는 분, 구매자, 주문자의 칸은 고르지 않는다. 받는 분 전화에 구매자 주소가 짝지어지면 틀린 주소가 노란 표시만 달고 나간다.
//   같은 종류의 칸이 여럿인데 제목만으로 못 가리면, 윗줄의 묶음 제목(보내는분 | 받는분)이나 왼쪽 칸의 제목으로 가린다.
//   받는 분이라고 적힌 칸과 누구 것인지 안 적힌 칸이 같이 있는 표(이름 | 전화 | 주소 | 받는분 | 받는분전화)에서
//   안 적힌 칸은 다른 사람의 것이다. 받는 분의 칸을 못 찾았다고 그 칸으로 대신하지 않는다.
//   주소와 상세주소가 따로 있으면 이어 붙인다 (동과 호수가 빠진 주소를 기억하지 않게).
//   주소가 우리가 이어 붙일 줄 모르는 모양으로 나뉘어 있으면(시도 | 시군구 | 도로명, 주소1 | 주소2 | 주소3) 읽지 않는다.
//   칸 하나는 한 종류로만 본다. '배송지 연락처'는 전화 칸이지 주소 칸이 아니고, '수취인연락처'는 이름 칸이 아니다.
//   (12-14 네 번째 검증) 윗줄의 큰 제목('12/1 발송분 | 총 3건')을 묶음 제목으로 보지 않는다. 묶음 제목은 칸마다 누구인지만 적힌 줄이다.
//   '수령자', '수취자', '보낸분', '신청인', '받을분'처럼 누구인지 적힌 이름 칸도 알아본다. '배송기사 연락처'는 받는 분의 칸이 아니다.
//   누구 것인지 안 적힌 사람이 둘 적힌 표(이름 | 연락처 | 이름 | 연락처 | 주소)는 읽지 않는다.
//   묶음 제목이 칸과 어긋나 한 사람의 칸이 두 묶음에 걸치면 읽지 않는다.

// 누구의 칸인지: 보내는 쪽(가게, 주문한 사람, 반품 받는 곳)이면 'send', 받는 쪽이면 'recv', '고객'처럼 어느 쪽인지 표마다 다른 말이면 'amb'
// '주문'은 주문한 사람의 칸이다('주문 연락처'). '기사', '택배사'는 손님이 아닌 사람의 칸이다('배송기사 연락처').
// '배송사', '운송사'는 택배 회사의 칸이다('배송사 연락처'. 12-14 다섯 번째 검증).
// '고객센터', '상담', '대표번호', '업체', '매장'은 가게의 칸이다('고객센터 전화'의 '고객'은 받는 분이 아니다. 12-14 다섯 번째 검증).
const OTHER = /보내는|보내시는|보내실|보낸|송하|송화|발송|발신|구매|주문|입금자|결제자|판매|반품|회수|교환|출고지|신청|의뢰|기사|택배사|배송사|운송사|물류|센터|상담|대표|업체|매장|상호|회사/;
const RECV = /받는|받으시는|받으실|받을|수취|수령|수하|수화|수신|도착|배송/;
const sideOf = (c) => (OTHER.test(c) ? 'send' : RECV.test(c) ? 'recv' : /고객/.test(c) ? 'amb' : '');
// 받는 '사람'을 가리키는 낱말. '배송지', '도착지'는 받는 곳일 뿐이라, 그런 칸이 있다고 '고객'을 주문한 사람으로 보지 않는다
// ('고객명 | 연락처 | 배송지' 표의 고객은 받는 분이다. 12-14 다섯 번째 검증)
const RECV_PERSON = /받는|받으시는|받으실|받을|수취|수령|수하|수화|수신/;
// 손님이 아닌 곳(가게, 택배 회사)의 칸을 가리키는 낱말
const SHOP_WORD = /센터|상담|대표|업체|매장|상호|회사|기사|택배사|배송사|운송사|물류|판매/;

// 칸 제목이 무슨 칸인지. 하나만 고르고 앞의 것이 이긴다.
//   phone 전화   addr 주소   detail 주소 뒤에 붙일 나머지 주소   part 우리가 이어 붙일 줄 모르는 주소 조각   name 이름
const NOT_FIELD = /우편|메일|mail|메모|메시지|메세지|요청|비고|zip|postal|(배송지|도착지|수령지)(명|이름)/i;
const PHONE = /전화|연락처|휴대|핸드폰|핸폰|폰번호|모바일|H\.?P|TEL|PHONE|MOBILE/i;
const ADDR = /주소|배송지|도착지|수령지|ADDR/i;
// 아파트의 동과 호수가 따로 적힌 칸(주소 | 동 | 호수)도 이어 붙일 줄 모르는 조각이다. 값이 '101'처럼 숫자만 올 수 있다 (12-14 다섯 번째 검증)
const PART = /^(시도|시\/도|광역시도|시군구|시\/군\/구|구군|읍면동|동|호|호수|층)$|(주소|ADDR(ESS)?)[3-9]$/i;
const PRODUCT = /상품|품목|제품|물품|옵션|product|item/i;
const PERSON = /성명|성함|이름|name|(받는분|받는사람|받는이|받으실분|받으시는분|받을분|받을사람|수취인|수취자|수령인|수령자|수하인|수화인|수신인|수신자|고객|주문자|주문인|구매자|보내는분|보내는사람|보내시는분|보내실분|보낸분|보낸사람|송하인|송화인|발송인|발송자|발신인|발신자|신청인|신청자|의뢰인|입금자)(명|님)?$/i;
const NAME_WORD = /(성명|성함|이름|수령인|수령자|수취인|수취자|받는분|받는사람|받는이|받으실분|받으시는분)(명|님)?$/;
// 전화 칸 제목에 '받는 사람'과 '전화'를 뜻하는 말 말고 다른 말이 없는지 ('휴대폰', '받는분 전화2'는 그렇고 '비상연락처'는 아니다)
const plainPhone = (c) => !c
  .replace(/받는분|받는사람|받는이|받으실분|받으시는분|받을분|받을사람|수취인|수취자|수령인|수령자|수하인|수화인|수신인|수신자|받는|수취|수령|배송지|배송|도착지|고객/g, '')
  .replace(/전화번호|전화|연락처|휴대폰|휴대전화|휴대|핸드폰|핸폰|폰번호|모바일|H\.?P|TEL|PHONE|MOBILE|번호|폰/gi, '')
  .replace(/[\d()[\]_.\-/:#]/g, '');
function kindOf(c) {
  if (!c || NOT_FIELD.test(c)) return '';
  if (PHONE.test(c)) return 'phone';
  if (PART.test(c)) return 'part';
  // '받는분상세', '수취자상세'처럼 끝이 '상세'인 칸도 상세주소다 ('상품상세'는 아니다)
  if (/^(상세|나머지|동호수|동\/호수)$/.test(c) || (ADDR.test(c) && /상세|나머지/.test(c)) || /(주소|ADDR(ESS)?)2$/i.test(c) || (/상세$/.test(c) && !PRODUCT.test(c))) return 'detail';
  // '배송지 수령인', '배송지 성명'은 이름 칸이다. '배송지'가 들어 있다고 주소 칸으로 보지 않는다 (12-14 다섯 번째 검증)
  if (NAME_WORD.test(c) && !/주소|ADDR|(배송|도착|수령)지$/i.test(c) && !PRODUCT.test(c)) return 'name';
  if (ADDR.test(c)) return 'addr';
  if (PERSON.test(c) && !PRODUCT.test(c)) return 'name';
  return '';
}
// 칸의 값이 전화번호처럼 생겼는지
const looksPhone = (v) => /^0?1\d{8,9}$|^0\d{8,10}$/.test(clean(v).replace(/\D/g, ''));
// 전화번호만 적힌 칸인지 (제목 줄에는 이런 칸이 없다. '연락처(예: 010-0000-0000)' 같은 제목은 전화번호만 적힌 칸이 아니다)
const isPhoneCell = (v) => looksPhone(v) && !clean(v).replace(/[\d\s+().-]/g, '');

export function findBookColumns(rows) {
  const norm = (v) => clean(v).replace(/\s/g, '');
  const filled = (r) => (r || []).some((c) => clean(c));
  let headerish = false; // 제목 줄처럼 생긴 줄이 있었는지 (있었는데 못 골랐으면 자리 순서로 넘겨짚지 않는다)
  for (let h = 0; h < Math.min(rows.length, 15); h++) {
    const cells = (rows[h] || []).map(norm);
    const kinds = cells.map(kindOf);
    // 제목 줄: 전화 칸과 주소 칸이 서로 다른 칸에 있고, 전화번호가 적힌 칸은 없는 줄.
    // (안내 글 한 칸에 '전화번호, 주소'가 같이 적힌 줄이나, 주소에 '전화 주세요'라고 적힌 주문 줄을 제목 줄로 보지 않는다)
    if (!kinds.includes('phone') || !(kinds.includes('addr') || kinds.includes('detail')) || cells.some(isPhoneCell)) continue;
    headerish = true;
    const idx = cells.map((c, i) => i);
    // 칸마다 누구의 칸인지: 제 글자에 적혀 있으면 그것(own). 우리가 아는 종류의 칸만 본다('배송메모'는 누구 칸인지 알려 주지 않는다).
    let own = cells.map((c, i) => (kinds[i] ? sideOf(c) : ''));
    // 윗줄이 묶음 제목이면(보내는분 | 받는분) 그 묶음을 오른쪽으로 이어서 본다. 사이에 빈 줄 하나는 건너뛴다.
    // 묶음 제목은 짧은 낱말이고 한 줄에 둘 넘게 있다. 긴 안내 글이나 한 칸짜리 큰 제목('배송 목록')은 묶음 제목으로 보지 않는다.
    const up = h > 0 && filled(rows[h - 1]) ? h - 1 : (h > 1 && filled(rows[h - 2]) ? h - 2 : -1);
    const above = up >= 0 ? (rows[up] || []).map(norm) : [];
    // 묶음 제목 줄: 찬 칸이 모두 짧고 숫자가 없으며, 누구인지 적힌 칸이 둘 넘는 줄이다 (보내는분 | 받는분 | 품목).
    // ('12/1 발송분 | 총 3건', '택배 발송 목록 | 가나수산' 같은 큰 제목을 묶음 제목으로 보면, 받는분 오른쪽의 연락처가 누구 것인지 놓친다. 12-14 네 번째 검증)
    const groupCells = above.filter(Boolean);
    const grouped = groupCells.filter(sideOf).length >= 2 && groupCells.every((c) => c.length <= 12 && !/\d/.test(c));
    let aboveSide = grouped ? above.map(sideOf) : [];
    // '고객'은 받는 분이라고 따로 적힌 칸이 있는 표에서는 주문한 사람이고, 없는 표에서는 받는 분이다
    // 받는 곳의 전화 칸('배송지 연락처')과 누구 것인지 안 적힌 전화 칸('핸드폰', '고객 연락처')이 같이 있어도 그렇다.
    // 고객의 번호와 받는 곳의 번호가 따로 적힌 표의 고객은 주문한 사람이다 (12-14 다섯 번째 검증)
    const twoPhones = idx.some((i) => kinds[i] === 'phone' && own[i] === 'recv') && idx.some((i) => kinds[i] === 'phone' && (!own[i] || own[i] === 'amb'));
    const strong = cells.some((c, i) => kinds[i] && own[i] === 'recv' && RECV_PERSON.test(c)) || aboveSide.includes('recv') || twoPhones;
    // 받는 사람이라고 적힌 칸은 없는데 이름 칸이 둘 넘으면(고객명 | 성명) 고객이 누구인지 모른다 (12-14 다섯 번째 검증)
    // '배송지명', '배송지이름'은 이름으로 고르지 않지만(집, 회사 같은 곳 이름일 수 있다) 다른 사람의 칸이 시작되는 자리로는 본다 (12-14 다섯 번째 검증)
    const boundary = cells.map((c, i) => kinds[i] === 'name' || /(배송지|도착지|수령지)(명|이름)/.test(c));
    const multiName = idx.filter((i) => boundary[i]).length >= 2;
    const settle = (x) => (x === 'amb' ? (strong ? 'send' : multiName ? '' : 'recv') : x);
    own = own.map(settle);
    aboveSide = aboveSide.map(settle);
    // 제 글자에 안 적힌 칸은 둘레를 보고 짐작한다(ctx): 묶음 제목이 있으면 그것, 없으면 왼쪽에서 가장 가까운 '누구 칸인지 적힌 칸'.
    // 누구 것인지 안 적힌 이름 칸(이름, 성명)이 나오면 거기서 새 사람의 칸이 시작되는 것으로 보고 이어 오던 것을 끊는다.
    const ctx = [];
    let carry = '';
    for (const i of idx) {
      // 받는 '곳'만 적힌 칸('배송주소', '도착지')은 받는 분의 칸이지만, 그 오른쪽 칸까지 받는 분의 것이라고 알려 주지는 않는다 (12-14 다섯 번째 검증)
      const place = own[i] === 'recv' && kinds[i] !== 'name' && !RECV_PERSON.test(cells[i]);
      if (grouped) { if (above[i]) carry = aboveSide[i]; } else if (own[i]) { if (!place) carry = own[i]; } else if (boundary[i]) carry = '';
      ctx.push(own[i] || carry);
    }
    // 묶음 제목 없이 사람이 둘 넘게 적힌 표는 사람마다 이름 칸이 먼저 온다고 보고 칸을 가른다(이름 | 연락처 | 주소 | 이름 | 연락처).
    // 첫 이름 칸보다 앞에 누구 것인지 안 적힌 전화나 주소 칸이 있으면(전화 | 받으실분성명 | 주소 | 핸드폰 | 주문자 성명) 이름이 먼저 오는 표가 아니다.
    // 그런 표는 칸이 어디서 갈리는지 모르니 이 줄로는 읽지 않는다 (12-14 다섯 번째 검증)
    if (!grouped && idx.filter((i) => kinds[i] === 'name').length >= 2) {
      const firstName = idx.find((i) => kinds[i] === 'name');
      if (idx.some((i) => i < firstName && kinds[i] && !own[i])) continue;
    }
    // 묶음 제목이 칸과 어긋난 표: 누구 것인지 안 적힌 이름 칸(새 사람의 칸이 시작되는 자리)과 그 오른쪽 칸이 서로 다른 묶음에 들면,
    // 묶음 제목이 한 칸 밀려 적힌 것이다. 어느 사람의 칸인지 가릴 수 없어 이 줄로는 읽지 않는다 (12-14 네 번째 검증).
    if (grouped && idx.some((i) => {
      if (kinds[i] !== 'name' || own[i]) return false;
      const j = idx.find((x) => x > i && kinds[x]);
      return j !== undefined && !own[j] && ctx[j] !== ctx[i];
    })) continue;
    // 묶음 제목이 있는 표는 묶음마다 앞뒤가 맞는지 본다. 하나라도 어긋나면 묶음 제목이 칸과 어긋나 적힌 것이라 이 줄로는 읽지 않는다
    // (12-14 다섯 번째 검증. 묶음 제목이 왼쪽으로 밀렸거나 묶음 가운데 칸에 적힌 표에서 가게나 주문한 사람의 칸이 받는 분 묶음에 들었다).
    //   칸 제목에 적힌 사람(받는분이름, 구매자이름)과 그 칸이 든 묶음의 사람이 다르다
    //   한 묶음에 이름 칸이나 주소 칸이 둘 넘고 그 가운데 누구 것인지 안 적힌 칸이 있다 (두 사람의 칸이 한 묶음에 들었다)
    //   한 묶음에서 이름 칸보다 앞에 누구 것인지 안 적힌 칸이 있다 (앞 사람의 마지막 칸이 이 묶음에 들었다)
    //   한 묶음에서 누구 것인지 안 적힌 상세주소 칸이 주소 칸보다 앞에 있거나, 주소 칸 없이 상세주소 칸만 있다
    // 칸 제목에 누구 것인지 적혀 있고 묶음과 같으면(받으실분전화번호 | 받으실분 | 받으실분주소) 순서가 달라도 그 사람의 칸이다.
    if (grouped) {
      const groupOf = [];
      let g = -1;
      for (const i of idx) { if (above[i]) g = i; groupOf.push(g); }
      const clash = idx.some((i) => kinds[i] && own[i] && groupOf[i] >= 0 && aboveSide[groupOf[i]] && own[i] !== aboveSide[groupOf[i]])
        || idx.some((i) => kinds[i] && groupOf[i] < 0); // 첫 묶음 제목보다 앞에 있는 칸: 묶음 제목이 오른쪽으로 밀린 것이다
      const broken = [...new Set(groupOf.filter((x) => x >= 0))].some((gi) => {
        const cols = idx.filter((i) => groupOf[i] === gi && kinds[i]);
        const names = cols.filter((i) => kinds[i] === 'name');
        const addrs = cols.filter((i) => kinds[i] === 'addr');
        const details = cols.filter((i) => kinds[i] === 'detail');
        const loose = (list) => list.length > 1 && list.some((i) => !own[i]);
        return loose(names) || loose(addrs) || (names.length >= 1 && cols.some((i) => i < names[0] && !own[i]))
          || details.some((i) => !own[i] && (!addrs.length || i < addrs[0]));
      });
      if (clash || broken) continue;
    }
    // 누구 것인지 안 적힌 이름 칸이 둘 넘으면 사람이 둘 넘게 적힌 표인데 누가 받는 분인지 모른다 (이름 | 연락처 | 이름 | 연락처 | 주소).
    // 그런 표에서는 누구 것인지 모르는 칸을 받는 분의 것으로 고르지 않는다.
    const strangers = idx.filter((i) => kinds[i] === 'name' && !ctx[i]).length >= 2;
    // 받는 분이라고 적힌(또는 그렇게 짐작되는) 칸과 누구 것인지 모르는 칸이 같은 종류로 같이 있으면, 두 사람이 적힌 표다.
    // 그런 표에서 누구 것인지 모르는 칸은 받는 분의 것이 아니다.
    // 보내는 쪽이라고 적힌 칸과 받는 쪽이라고 적힌 칸이 다 있는 표도 두 사람이 적힌 표다 (12-14 다섯 번째 검증).
    // (HP | 입금자명 | 주소 | 전화번호 | 받는사람명 | 주소: 맨 앞의 HP는 입금자의 번호일 수 있다)
    // 사람을 가리키는 낱말로 적힌 칸만 센다. '배송지'(받는 곳)와 '고객센터 전화'(가게)는 사람의 칸이 아니다.
    const sendPerson = idx.some((i) => kinds[i] && own[i] === 'send' && !SHOP_WORD.test(cells[i]));
    const twoParty = strangers || (sendPerson && strong) || ['name', 'phone'].some((k) => {
      const hits = idx.filter((i) => kinds[i] === k);
      return hits.some((i) => ctx[i] === 'recv') && hits.some((i) => !ctx[i]);
    });
    // 이름 칸마다 새 사람의 칸이 시작되는 것으로 보고 칸을 사람별로 나눈다 (첫 이름 칸 앞의 칸은 -1)
    const segOf = [];
    let seg = -1;
    for (const i of idx) { if (boundary[i]) seg = i; segOf.push(seg); }
    // 한 종류의 칸을 고른다: 받는 분이라고 적힌 칸, 둘레로 보아 받는 분 쪽인 칸, 누구 것인지 가릴 것이 없는 칸의 순서다.
    // 보내는 쪽으로 보이는 칸은 고르지 않는다. 주소 칸이 여럿이면(도로명주소, 지번주소) 도로명주소를 먼저 고른다.
    const first = (list, k) => {
      const road = k === 'addr' ? list.find((i) => /도로명/.test(cells[i])) : undefined;
      // '배송지'만 적힌 칸과 '배송지주소' 칸이 같이 있으면 '주소'라고 적힌 칸이 주소다 ('배송지' 칸에는 이름이 있을 수 있다)
      const named = k === 'addr' ? list.find((i) => /주소|ADDR/i.test(cells[i])) : undefined;
      return road !== undefined ? road : named !== undefined ? named : list[0];
    };
    // 같은 사람의 같은 종류 칸이 여럿일 수 있다(받는분 전화번호, 받는분 휴대전화). 고른 칸과 같은 단계의 칸들을 tier에 남긴다.
    const tier = {};
    const pick = (k) => {
      const hits = idx.filter((i) => kinds[i] === k && own[i] !== 'send');
      const marked = hits.filter((i) => own[i] === 'recv');
      const near = hits.filter((i) => ctx[i] === 'recv');
      const unknown = hits.filter((i) => !ctx[i]);
      // 묶음 제목이 있는 표에서 누구 것인지 모르는 칸은 어느 묶음에도 들지 않은 칸이다. 받는 분의 칸으로 고르지 않는다 (12-14 다섯 번째 검증)
      // 누구 것인지 모르는 칸이 이름 칸을 사이에 두고 갈라져 있으면(휴대폰 | 입금자 이름 | 주소 | 이름 | 휴대전화) 어느 것이 받는 분의 칸인지 모른다
      const oneSeg = new Set(unknown.map((i) => segOf[i])).size <= 1;
      const list = marked.length ? marked : near.length ? near : (unknown.length && oneSeg && !twoParty && !grouped ? unknown : []);
      tier[k] = list;
      return list.length ? first(list, k) : -1;
    };
    const phone = pick('phone');
    const addr = pick('addr');
    if (phone < 0 || addr < 0) continue;
    // 받는 분 쪽일 수 있는 주소 조각들 (보내는 쪽의 것과, 두 사람이 적힌 표에서 누구 것인지 모르는 것은 뺀다)
    const mine = (k) => idx.filter((i) => kinds[i] === k && ctx[i] !== 'send' && ctx[i] !== '?' && !(twoParty && !ctx[i]) && !(grouped && k === 'detail' && ctx[i] !== 'recv'));
    // 이어 붙일 줄 모르는 조각이 있으면 읽지 않는다 (앞부분이 빠진 주소를 기억하게 된다)
    if (mine('part').length) continue;
    // 상세주소 칸: 받는 분이라고 적힌 칸, 아니면 고른 주소 칸에서 두 칸 안에 있는 칸. 하나로 정해지지 않으면 읽지 않는다.
    const details = mine('detail');
    let chosen = details.filter((i) => own[i] === 'recv');
    if (!chosen.length) chosen = details.filter((i) => Math.abs(i - addr) <= 2);
    if (details.length && chosen.length !== 1) continue;
    const out = { head: h, phone, addr, name: pick('name') };
    // 고른 전화 칸이 빈 줄에서 대신 볼, 같은 사람의 다른 전화 칸 (빈 '수령인 전화번호' 옆의 '수령인 휴대전화')
    // ('비상연락처', '기타연락처'처럼 다른 말이 붙은 칸은 다른 사람의 번호일 수 있어 보지 않는다. 12-14 다섯 번째 검증)
    const others = tier.phone.filter((i) => i !== phone && plainPhone(cells[i]));
    if (others.length) out.phones = others;
    if (chosen.length) out.detail = chosen[0];
    return out;
  }
  if (headerish) return null;
  // 제목 줄을 못 찾았을 때: 첫 줄(칸이 둘 넘게 찬 첫 줄)의 셋째 칸이 전화번호면 이 프로그램의 순서로 본다.
  // 첫 줄이 그렇지 않으면 우리가 못 알아본 제목 줄이 있는 표다. 자리 순서로 넘겨짚지 않는다 (넷째 칸이 주소가 아닐 수 있다).
  const start = rows.findIndex((r) => (r || []).filter((c) => clean(c)).length >= 2);
  if (start < 0) return null;
  // 우리 양식은 다섯 칸(품목, 이름, 전화, 주소, 박스 수)이다. 여섯째 칸부터 찬 줄이 있거나 다섯째 칸이 박스 수가 아니면 다른 표다
  // (주문일 | 주문자 | 주문자 연락처 | 배송지 주소 | 수령인 | 수령인 연락처를 우리 양식으로 보면 주문한 사람 번호에 받는 분 주소가 짝지어진다. 12-14 다섯 번째 검증)
  const ours = rows.slice(start).filter(filled).every((r) => r.slice(5).every((c) => !clean(c)) && (!clean(r[4]) || /^\d{1,2}$/.test(clean(r[4]))));
  return ours && looksPhone(rows[start][2]) && clean(rows[start][3]).length >= 6 ? { head: start - 1, phone: 2, addr: 3, name: 1 } : null;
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
    // 고른 전화 칸이 비었거나 번호가 아니면 같은 사람의 다른 전화 칸을 본다
    let digits = phoneDigitsFromCell(r[col.phone]);
    for (const i of col.phones || []) if (!isValidPhone(digits)) digits = phoneDigitsFromCell(r[i]);
    // 상세주소가 따로 있으면 주소 뒤에 이어 붙인다. 주소 칸이 이미 상세주소로 끝나면(주소(전체) 칸) 두 번 붙이지 않는다.
    const base = clean(r[col.addr]);
    const detail = col.detail >= 0 ? clean(r[col.detail]) : '';
    // (끝의 낱말 하나가 상세주소와 같을 때만 같은 것으로 본다. '다라로 101'의 끝 '1'을 상세주소 '1'로 보지 않게 두 글자 넘을 때만)
    const one = (v) => v.replace(/\s+/g, ' ');
    // 숫자만 적힌 상세주소('101')는 건물 번호와 같을 수 있어 같은 것으로 보지 않는다. 두 번 붙는 쪽이 빠지는 쪽보다 낫다 (12-14 다섯 번째 검증)
    const twice = detail.length >= 2 && /\D/.test(detail.replace(/[\s-]/g, '')) && (one(base) === one(detail) || one(base).endsWith(` ${one(detail)}`));
    const address = (detail && !twice ? `${base} ${detail}` : base).trim().replace(/\s+/g, ' ');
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

// 주소 목록의 순서: 날짜를 아는 주소가 먼저(최근 것부터)이고, 날짜를 모르는 주소는 그 뒤에 넣은 순서대로 둔다.
const byRecency = (a, b) => (a.undated ? 1 : 0) - (b.undated ? 1 : 0) || (a.undated ? 0 : String(b.date || '').localeCompare(String(a.date || '')));

// 모은 주소를 손님마다 최근 것부터 BOOK_KEEP개만 남긴다. 날짜를 모르는 주소는 날짜를 아는 주소 뒤에 둔다.
export function trimBook(found) {
  for (const key of Object.keys(found)) found[key] = found[key].sort(byRecency).slice(0, BOOK_KEEP);
  return found;
}

// 한 손님의 기억한 주소(mine)에 엑셀에서 모은 주소(incoming)를 합친다.
// 이미 기억한 주소는 그대로 두고 없는 주소만 더한 뒤, 최근 것부터 BOOK_KEEP개를 남긴다.
// 날짜를 모르는 주소(이름에 날짜가 없는 파일에서 온 것)는 자리가 남을 때만 맨 뒤에 더한다.
// 올린 날을 날짜로 적었을 뿐 언제 보낸 주소인지 모르므로, 실제로 보낸 주소를 밀어내거나 앞에 서면 안 된다 (12-14 검증에서 찾음).
// 그 표시(undated)는 주소록에도 남긴다. 지우면 다음에 올린 날짜 있는 파일의 주소가 그 뒤로 밀리거나 들어가지 못한다
// (올리는 순서에 따라 결과가 달라진다. 12-14 세 번째 검증에서 찾음). 그 주소로 주문이 나가면 날짜를 아는 주소가 된다(shop.js).
// 바뀐 것이 없으면 null (DB에 다시 적지 않는다).
export function mergeEntries(mine, incoming) {
  const merged = (mine || []).map((e) => ({ ...e }));
  for (const e of incoming || []) {
    const same = merged.find((m) => squash(m.address) === squash(e.address));
    if (!same) merged.push(e);
    // 날짜를 모르던 주소가 날짜 있는 파일에도 있으면 그 날짜를 안다.
    // 기억하던 주소가 더 최근 파일에 다시 나오면 그 날짜로 바꾼다. 안 바꾸면 최근에 보낸 주소가 옛 날짜로 남아 먼저 밀려난다
    // (옛 파일부터 하나씩 올렸을 때. 올리는 순서에 따라 결과가 달라진다. 12-14 네 번째 검증에서 찾음).
    else if (!e.undated && (same.undated || String(e.date || '') > String(same.date || ''))) {
      same.date = e.date;
      delete same.undated;
      if (clean(e.name)) same.name = e.name;
    }
  }
  const out = merged.sort(byRecency).slice(0, BOOK_KEEP);
  return JSON.stringify(out) === JSON.stringify(mine || []) ? null : out;
}
