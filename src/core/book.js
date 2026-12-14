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
  // '(+82) 2-…'처럼 괄호 안에 적었거나 '+' 없이 '82 2 …'로 적은 번호도 뗀다. 0을 뗀 우리 번호는 82로 시작하지 않는다(082 지역번호가 없다) (12-14 여섯 번째 검증)
  // 나라 번호 뒤에 0을 남겨 적은 번호('+82 (0)10-…', '82 010-…')는 0을 하나 더 붙이지 않는다
  if (d.startsWith('82') && (d.length >= 10 || /^[\s(]*\+\s*82/.test(clean(v)))) d = d.slice(2).startsWith('0') ? d.slice(2) : '0' + d.slice(2);
  // 숫자 칸으로 저장돼 앞의 0이 지워진 번호. 1588 같은 여덟 자리 대표번호에는 0을 붙이지 않는다 (12-14 여섯 번째 검증)
  if (d && !d.startsWith('0') && d.length >= 8 && d.length <= 10 && !(d.length === 8 && /^1[5-9]/.test(d))) d = '0' + d;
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
// 영어로 적힌 양식의 sender, shipper, buyer(보내는 쪽)와 recipient, receiver, consignee(받는 쪽)도 알아본다 (12-14 여섯 번째 검증)
// 배달원, 배송원, 배달대행, 라이더, 담당, 문의도 손님이 아닌 사람의 칸이다('배달원 연락처', '배송담당 연락처', '배송문의 연락처'. 12-14 일곱 번째 검증)
const OTHER = /보내는|보내시는|보내실|보낸|송하|송화|송신|발송|발신|구매|주문|입금자|결제자|판매|반품|반송|회수|교환|출고지|신청|의뢰|기사|택배사|배송사|운송사|물류|센터|상담|대표|업체|매장|상호|거래처|발주처|매입처|공급처|협력사|배달원|배송원|대행|라이더|담당|문의|SENDER|SHIPPER|BUYER|ORDER|SELLER|COURIER|DRIVER/i;
// '배달'은 받는 쪽 말로 보지 않는다. 보면 '배달원 연락처'가 받는 분의 칸이 되어 기사 번호 아래에 손님 주소가 기억됐다 (12-14 일곱 번째 검증)
// 다만 '배달지', '배달 주소', '배달 연락처', '배달 정보'는 받는 곳의 칸이다 (빼고 나서 배달 양식이 막혔다. 12-14 여덟 번째 검증)
const RECV = /받는|받으시는|받으실|받을|수취|수령|수하|수화|수신|도착|배송|배달지|배달주소|배달연락처|배달전화|배달정보|배달받|RECIPIENT|RECEIVER|CONSIGNEE/i;
// 칸 제목에서 누구의 칸인지 알려 주는 말을 찾는다. 다른 사람을 뜻하는 말이 붙은 칸('회원 연락처', '예약자 연락처', '담당자 연락처',
// '선물하시는분 연락처')은 '?'다. 누구 것인지 모르는 사람의 칸이라 받는 분의 칸으로 고르지 않는다 (12-14 여섯 번째 검증).
// 칸의 종류를 뜻하는 말을 빼고 남은 글자에 사람을 뜻하는 말(아래 OTHER_PERSON, 또는 '~자', '~인', '~원', '~님', '~분'으로 끝나는 낱말)이 있으면 그런 칸으로 본다.
// 전에는 남은 글자가 무엇이든 있으면 '?'로 봐서, '연락처 ※필수', '휴대폰(-없이)', 'Phone No.', '상세주소(아파트명, 동, 호수)'처럼
// 적는 법을 덧붙인 칸까지 '?'가 됐다. 그러면 받는 분의 전화 칸을 못 고르고 앞의 주문자 칸으로 넘어가거나(받는 분 주소가 주문자 번호 아래에 기억됨),
// 상세주소가 말없이 빠졌다 (12-14 일곱 번째 검증).
const FIELD_WORDS = /전화번호|전화|연락처|휴대폰|휴대전화|휴대|핸드폰|핸폰|폰번호|모바일|H\.?P|TEL|PHONE|MOBILE|CELL|NUMBER|번호|폰|주소지|주소|배송지|배달지|도착지|수령지|ADDR(ESS)?|도로명|지번|전체|기본|상세|나머지|성명|성함|이름|NAME|집|자택|명|님/gi;
// 다른 사람을 뜻하는 말 (글자가 붙어 적혀도 찾는다: '회원연락처', '선물하시는분연락처')
// '본인'도 사람이다. 선물하기 양식의 '본인 이름 | 본인 연락처'는 주문한 사람의 칸이다 (전에는 사람이 아닌 말로 봐서 맨 '연락처'와 같아졌다. 12-14 여덟 번째 검증)
const OTHER_PERSON = /본인|회원|담당|선물|예약|추천|소개|계약|가입|대리|보호|가족|자녀|아들|딸|부모|배우|친구|지인|직원|사원|매니저|원장|사장|MEMBER|GIFT|AGENT|STAFF/i;
// '~자', '~인'으로 끝나도 사람이 아닌 말 ('숫자', '입력', '일자', '확인')
const NOT_PERSON = /숫자|문자|글자|한자|입력|일자|상자|확인|승인|할인|구분|부분|성분/g;
// 남은 글자가 다른 사람을 뜻하는지
const personish = (text) => {
  const t = String(text).replace(NOT_PERSON, ' ');
  return OTHER_PERSON.test(t) || t.split(/[^가-힣]+/).some((w) => w.length >= 2 && /[자인원님분]$/.test(w));
};
// 상세주소 칸의 종류를 뜻하는 말 ('동호수', '동/호수', '호수')
const DETAIL_WORDS = /동호수|동|호수|호|층/g;
// 괄호 안의 글 ('연락처(숫자만)', '연락처(주문자)')
const PAREN = /[(（[【][^)）\]】]*[)）\]】]/g;
// '손님'은 '고객'과 같이 본다 (받는 분이라고 적힌 칸이 따로 있으면 주문한 사람, 없으면 받는 분)
// 가게 쪽 곳을 뜻하는 말('사업장 도로명주소', '창고 주소', '도로명주소(가게)')은 받는 쪽 말 뒤에 본다 ('받는분 회사 주소'는 받는 분의 칸이다)
// 본점, 가맹점, 산지, 농장, 쇼핑몰, 택배, 보관, 수거, 출발지도 가게 쪽 곳이다. 이 낱말이 붙은 칸을 누구 것인지 안 적힌 칸으로 봐서,
// '이름 | 연락처 | 본점 주소 | 주소'에서 가게 주소가 모든 손님 번호 아래에 기억됐다 (12-14 여덟 번째 검증).
// '회사'도 여기로 옮겼다. '받는분 회사 주소'는 받는 분의 칸이고, '회사 전화'만 적힌 칸은 가게 쪽이다.
// '택배'는 넣지 않는다('택배 주소'는 받는 분의 주소일 수 있다). '원산지'는 품목의 칸이라 '산지'로 보지 않는다.
const PLACE_OTHER = /가게|상점|사업장|창고|집하|픽업|본사|본점|지점|가맹점|점포|공장|영업소|대리점|사무소|회사|스토어|마켓|쇼핑몰|농장|(?<!원)산지|보관|수거|출발지|발송지|STORE|SHOP|MALL|MARKET|FARM|WAREHOUSE|PICKUP/i;
// 칸의 종류가 아닌 칸(제목만 있는 칸)에 적혀 있으면 그 오른쪽 칸을 가게의 칸으로 짐작하는 곳. 위보다 좁게 잡는다
// ('스토어', '마켓', '농장'은 상품 칸이나 판매처 이름 칸('스마트스토어')으로도 흔해서, 그 오른쪽의 받는 분 칸까지 가게 것으로 보게 된다)
const PLACE_CELL = /가게|상점|사업장|창고|집하|픽업|본사|본점|지점|가맹점|점포|공장|영업소|대리점|사무소|출발지|발송지|STORE|SHOP|WAREHOUSE|PICKUP/i;
// 받는 사람을 가리키는 말('받는분', '수령인')이 있으면 받는 쪽이고, 그다음 가게 쪽 곳('본점', '출발지'), 그다음 받는 곳의 말('배송', '도착')을 본다.
// ('배송 출발지 주소'는 가게 쪽이다. 전에는 '배송'을 먼저 봐서 받는 분의 칸이 됐다. 12-14 여덟 번째 검증)
const sideOf1 = (c) => (OTHER.test(c) ? 'send' : RECV_PERSON.test(c) ? 'recv' : PLACE_OTHER.test(c) ? 'send' : RECV.test(c) ? 'recv' : /고객|손님/.test(c) ? 'amb' : '');
// 괄호 밖의 글을 먼저 본다. '받는분 연락처 (주문자와 다르면 적어 주세요)'는 받는 분의 칸이다. 괄호 밖에 없으면 괄호 안을 본다('연락처(주문자)') (12-14 일곱 번째 검증)
// 괄호 안은 짧은 이름표('(주문자)', '(가게)')일 때만 본다. '연락처(받는 분과 다를 때)'처럼 조건을 적은 글은 누구의 칸인지 알려 주지 않는다
// (전에는 이 칸을 받는 분의 칸으로 봐서, 주문한 사람 번호 아래에 받는 분 주소가 기억됐다. 12-14 여덟 번째 검증)
const parenLabel = (c) => (String(c).match(PAREN) || []).map((p) => p.slice(1, -1)).filter((t) => t.length <= 6 && !/때|경우|다르|다를|같으|같을|면$/.test(t)).join(' ');
const sideOf = (c) => sideOf1(String(c).replace(PAREN, ' ')) || sideOf1(parenLabel(c));
// 주소 조각 칸('시도', '시군구', '동', '호수')은 칸 이름 자체가 종류라 '?'로 보지 않는다. 그런 칸이 있는 표는 아래에서 읽지 않는다.
const ownOf = (c, k) => {
  const side = sideOf(c);
  // 괄호 밖이 받는 '곳'의 말('배달 연락처', '배달 전화')이어도 괄호 안 이름표가 다른 사람(라이더, 기사님, 대행, 담당자)이면 그 사람의 칸이다.
  // 전에는 괄호 밖만 보고 받는 쪽 칸으로 골라, 평범한 '연락처'를 제치고 기사 번호 아래에 손님 주소가 기억됐다 (12-14 9차 검증).
  // 괄호 밖에 받는 '사람'('받는분', '수령인')이 적혀 있으면 괄호 밖을 따른다.
  const label = parenLabel(c);
  if (side === 'recv' && label && !RECV_PERSON.test(String(c).replace(PAREN, ' '))) {
    // 사람을 뜻하는 이름표일 때만 따른다 ('배송지(회사)'의 회사는 받는 분의 회사일 수 있다)
    if (SEND_PERSON.test(label)) return 'send';
    if (personish(label.replace(FIELD_WORDS, ' '))) return '?';
  }
  if (side || k === 'part') return side;
  let rest = c.replace(FIELD_WORDS, ' ');
  if (k === 'detail') rest = rest.replace(DETAIL_WORDS, ' ');
  return personish(rest) ? '?' : '';
};
// 칸의 종류가 아닌 칸이라도 이런 사람이 적힌 칸('판매자', '가게', '담당자', '배송기사')이 나오면, 그 오른쪽 칸은 받는 분의 것이라고 짐작하지 않는다 (12-14 여섯 번째 검증)
// 담당자, 추천인, 배달원처럼 손님이 아닌 사람의 칸 뒤에 있는 '연락처'를 받는 분의 다른 번호로 썼다 (12-14 일곱 번째 검증)
// 칸의 종류가 아닌 칸에 이런 말이 있어도 그 오른쪽 칸을 받는 분의 것이라고 짐작하지 않는다: 반송지, 출고지, 택배사 같은 곳과 '주문한 사람'.
// 전에는 '받는 분 | 주소 | 출고지 | 연락처'에서 받는 쪽 짐작이 출고지를 지나 이어져, 출고지(가게)의 연락처를 받는 분 번호로 골랐다 (12-14 9차 검증).
// '주문번호', '주문상품'처럼 사람이 아닌 '주문' 칸에서는 끊지 않는다 (흔한 칸이라 끊으면 많은 표를 읽지 못한다).
const CARRY_STOP = /거래처|발주처|매입처|공급처|협력사|출고지|출고처|반송|반품|회수지|교환지|택배사|배송사|운송사|물류|센터|(주문|구매|결제|입금)(한|하신|하는|하실|했던)?(사람|분|이)$/;
const SEND_PERSON = /판매자|판매처|판매인|셀러|SELLER|SHIPPER|SENDER|가게|상점|상호|업체|발송처|출고처|보내는|보낸|송하|송화|발송인|발신|주문자|구매자|입금자|예약자|회원|기사|배달원|배송원|대행|라이더|담당|추천인|소개인|대리인|보호자|직원|매니저|COURIER|DRIVER/i;
// 받는 '사람'을 가리키는 낱말. '배송지', '도착지'는 받는 곳일 뿐이라, 그런 칸이 있다고 '고객'을 주문한 사람으로 보지 않는다
// ('고객명 | 연락처 | 배송지' 표의 고객은 받는 분이다. 12-14 다섯 번째 검증)
const RECV_PERSON = /받는|받으시는|받으실|받을|수취|수령|수하|수화|수신|RECIPIENT|RECEIVER|CONSIGNEE/i;
// 손님이 아닌 곳(가게, 택배 회사)의 칸을 가리키는 낱말
const SHOP_WORD = /센터|상담|대표|업체|매장|상호|회사|기사|택배사|배송사|운송사|물류|판매/;

// 칸 제목이 무슨 칸인지. 하나만 고르고 앞의 것이 이긴다.
//   phone 전화   addr 주소   detail 주소 뒤에 붙일 나머지 주소   part 우리가 이어 붙일 줄 모르는 주소 조각   name 이름
const NOT_FIELD = /우편|메일|mail|메모|메시지|메세지|요청|비고|zip|postal|(배송지|배달지|도착지|수령지)(명|이름)/i;
const PHONE = /전화|연락처|휴대|핸드폰|핸폰|폰번호|모바일|H\.?P|TEL|PHONE|MOBILE/i;
// '배달지'도 받는 곳의 주소 칸이다 (12-14 여덟 번째 검증)
const ADDR = /주소|배송지|배달지|도착지|수령지|ADDR/i;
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
// 칸 제목의 꾸밈('*', '※', '(필수)', 괄호 안의 보기 글)을 떼고 종류를 본다.
// '받는분*', '받는 사람*', '수령인 (필수)'를 이름 칸으로 알아보지 못해, 받는 쪽 짐작이 오른쪽 칸으로 이어지지 않았다.
// 그러면 받는 분의 칸을 못 고르거나 앞의 주문한 사람 칸을 골랐다 (12-14 여덟 번째 검증)
const bareTitle = (c) => String(c).replace(PAREN, '').replace(/[*※★☆✱!！:：]/g, '').replace(/(필수|선택)$/, '');
function kindOf(c0) {
  const c = bareTitle(c0);
  if (!c || NOT_FIELD.test(c)) return '';
  if (PHONE.test(c)) return 'phone';
  if (PART.test(c)) return 'part';
  // '받는분상세', '수취자상세'처럼 끝이 '상세'인 칸도 상세주소다 ('상품상세'는 아니다)
  // 영어로 적힌 'Detail Address', 'Address Line 2'도 상세주소다 (12-14 일곱 번째 검증. 전에는 주소 칸으로 봐서 상세주소가 빠졌다)
  if (/^(상세|나머지|동호수|동\/호수)$/.test(c) || (ADDR.test(c) && /상세|나머지|DETAIL|LINE2/i.test(c)) || /(주소|ADDR(ESS)?)2$/i.test(c) || (/상세$/.test(c) && !PRODUCT.test(c))) return 'detail';
  // '배송지 수령인', '배송지 성명'은 이름 칸이다. '배송지'가 들어 있다고 주소 칸으로 보지 않는다 (12-14 다섯 번째 검증)
  if (NAME_WORD.test(c) && !/주소|ADDR|(배송|배달|도착|수령)지$/i.test(c) && !PRODUCT.test(c)) return 'name';
  if (ADDR.test(c)) return 'addr';
  // 영어로 사람만 적은 칸('Recipient', 'Receiver', 'Orderer')도 이름 칸이다 (12-14 여덟 번째 검증)
  if (/^(RECIPIENT|RECEIVER|CONSIGNEE|SENDER|SHIPPER|BUYER|ORDERER|ORDERED?BY|CUSTOMER)$/i.test(c)) return 'name';
  if (PERSON.test(c) && !PRODUCT.test(c)) return 'name';
  // '계약자명', '가입자 이름', '예금주명'처럼 사람을 뜻하는 말(~자, ~인, ~주) 뒤에 이름이 붙은 칸도 이름 칸이다.
  // 누구인지 모르는 사람의 칸이라 고르지는 않지만, 거기서 다른 사람의 칸이 시작되는 것을 안다 (12-14 여섯 번째 검증)
  if (/(자|인|주)(명|이름|성명|성함|NAME)$/i.test(c) && !PRODUCT.test(c)) return 'name';
  // '주문하신분', '구매하신 분', '선물하시는분', '받으실 분 성함'처럼 '~분'으로 사람을 적은 칸도 이름 칸이다.
  // 전에는 이름 칸으로 보지 않아, '주문하신분 | 연락처 | 받으실분 | 주소'에서 주문한 사람의 연락처를 받는 분 번호로 썼다 (12-14 일곱 번째 검증)
  if (/(신|시는|실|는|은|한|할|을)분(성함|이름|명)?$/.test(c) && !PRODUCT.test(c)) return 'name';
  return '';
}
// 칸 제목에 칸의 종류, 받는 쪽 말, 적는 법 말고 다른 말이 붙어 있는지 ('사무실 주소', '직장 연락처'는 붙어 있고 '받는분 주소(필수)'는 아니다).
// 같은 종류의 칸이 여럿이면 다른 말이 없는 칸을 받는 분의 칸으로 고른다. 모두 다른 말이 붙어 있으면 어느 것인지 몰라 고르지 않는다.
// (전에는 '이름 | 연락처 | 사무실 주소 | 주소'에서 앞의 칸을 골라, 사무실 주소가 모든 손님 번호 아래에 기억될 수 있었다. 12-14 여덟 번째 검증)
// '배달'도 받는 쪽 말이다. 다른 말로 세면 '배달지 | 배달 주소'에서 '배달 주소'가 다른 말이 붙은 칸이 되어 '배달지'(장소 이름)를 주소로 골랐다 (12-14 9차 검증)
const SIDE_WORDS = /받는분|받는사람|받으실분|받으시는분|받을분|받는이|수취인|수취자|수령인|수령자|수하인|수화인|수신인|수신자|받는|수취|수령|배송|배달|도착|고객|손님|RECIPIENT|RECEIVER|CONSIGNEE/gi;
const INSTRUCT = /필수|선택|입력|숫자|없이|빼고|제외|포함|기입|작성|예시|정확히|반드시|하이픈|신주소|구주소|LINE|NO|NUM/gi;
const extraOf = (c, k) => {
  let t = bareTitle(c).replace(FIELD_WORDS, ' ').replace(SIDE_WORDS, ' ').replace(INSTRUCT, ' ');
  if (k === 'detail') t = t.replace(DETAIL_WORDS, ' ');
  return /[가-힣A-Za-z]/.test(t);
};
// 칸의 값이 전화번호처럼 생겼는지
const looksPhone = (v) => /^0?1\d{8,9}$|^0\d{8,10}$/.test(clean(v).replace(/\D/g, ''));
// 주소 뒤의 제목 없는 칸의 값이 동호수 모양인지. 낱말마다 본다 (12-14 여덟 번째 검증).
//   동호수 낱말: '301호', '101동', 'B동', '101-1202', 'B-301', '지하1층', '5F'
//   건물 이름: '가나아파트', '마바오피스텔', '가나빌라'처럼 아파트, 빌라 같은 말로 끝나는 낱말
//   숫자만 적힌 낱말('1203')은 건물 이름이나 동호수 낱말과 같이 있을 때만 받는다 ('마바오피스텔 1203')
// 전에는 값 안 어디든 '동', '호'가 있으면 동호수로 봐서 '부산시 마바동 77', '호박고구마 5kg'이 주소 뒤에 붙었고,
// '101-1202', '가나빌라'처럼 흔한 상세주소는 동호수로 보지 않아 호수가 빠진 주소를 기억했다.
// 한 글자 동은 가나다 차례의 글자만('가동', 'B동'. '냉동'은 아니다), 'N-M'은 뒤가 세 자리 넘거나 '호'가 붙을 때만('101-1202', '3-2호'. 날짜 같은 '12-01'은 아니다) (12-14 9차 검증)
const UNIT_TOKEN = [/^\d{1,4}(동|호|층|호수|관|블럭|블록|단지|차)$/, /^([A-Za-z]|[가나다라마바사아자차카타파하])동$/, /^[A-Za-z]?\d{1,4}-\d{3,4}호?$/, /^[A-Za-z]?\d{1,4}-\d{1,4}호$/, /^[A-Za-z]-?\d{1,4}호?$/, /^(지하|B)\d{1,2}층?$/i, /^\d{1,2}F$/i];
const BUILDING = /(아파트|APT|오피스텔|빌라|맨션|빌딩|타워|하이츠|주택|연립|팰리스|캐슬|아이파크|자이|래미안|힐스테이트|푸르지오|더샵|하우스|원룸|기숙사|상가|프라자|플라자)$/i;
export function unitLike(v0) {
  const v = clean(v0);
  if (!v || v.length > 30 || looksPhone(v)) return false;
  // '101동1202호'처럼 붙여 쓴 것은 나눠서 본다
  const toks = v.replace(/(동|호|층|관)(?=[\dA-Za-z])/g, '$1 ').replace(/[,()]/g, ' ').split(/\s+/).filter(Boolean);
  let unit = 0; let building = 0; let num = 0;
  for (const t of toks) {
    if (UNIT_TOKEN.some((re) => re.test(t))) unit++;
    else if (BUILDING.test(t)) building++;
    else if (/^\d{1,4}$/.test(t)) num++;
    else return false;
  }
  return unit > 0 || building > 0;
}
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
    let own = cells.map((c, i) => (kinds[i] ? ownOf(c, kinds[i]) : ''));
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
    const boundary = cells.map((c, i) => kinds[i] === 'name' || /(배송지|배달지|도착지|수령지)(명|이름)/.test(c));
    const multiName = idx.filter((i) => boundary[i]).length >= 2;
    const settle = (x) => (x === 'amb' ? (strong ? 'send' : multiName ? '' : 'recv') : x);
    own = own.map(settle);
    aboveSide = aboveSide.map(settle);
    // 제 글자에 안 적힌 칸은 둘레를 보고 짐작한다(ctx): 묶음 제목이 있으면 그것, 없으면 왼쪽에서 가장 가까운 '누구 칸인지 적힌 칸'.
    // 누구 것인지 안 적힌 이름 칸(이름, 성명)이 나오면 거기서 새 사람의 칸이 시작되는 것으로 보고 이어 오던 것을 끊는다.
    const ctx = [];
    // stopped[i]: 출고지, 반송지 같은 칸(CARRY_STOP) 때문에 보내는 쪽으로 짐작된 칸. 그 짐작은 어림이라, 아래에서 누구 것인지 모르는 칸을
    // 받는 분 것으로 대신 고를 때 이런 칸이 같은 종류로 있으면 대신 고르지 않는다 (어느 쪽이 받는 분의 것인지 모른다. 12-14 9차 검증)
    const stopped = [];
    let carry = '';
    let byStop = false;
    for (const i of idx) {
      const before = carry;
      let viaStop = false;
      // 받는 '곳'만 적힌 칸('배송주소', '도착지')은 받는 분의 칸이지만, 그 오른쪽 칸까지 받는 분의 것이라고 알려 주지는 않는다 (12-14 다섯 번째 검증)
      const place = own[i] === 'recv' && kinds[i] !== 'name' && !RECV_PERSON.test(cells[i]);
      if (grouped) { if (above[i]) carry = aboveSide[i]; }
      // 누구인지 모르는 사람의 이름 칸('예약자 이름', '계약자명')이 나오면, 그 오른쪽의 안 적힌 칸도 그 사람의 것으로 본다 (12-14 여섯 번째 검증)
      else if (own[i] === '?') { if (boundary[i]) carry = '?'; }
      else if (own[i]) { if (!place) carry = own[i]; }
      else if (boundary[i]) carry = '';
      else if (!kinds[i] && (SEND_PERSON.test(cells[i]) || PLACE_CELL.test(cells[i]))) carry = 'send';
      else if (!kinds[i] && CARRY_STOP.test(cells[i])) { carry = 'send'; viaStop = true; }
      // 칸의 종류가 아닌 칸에 다른 사람을 뜻하는 말('계약자', '추천인', '작성자')이 적혀 있으면, 그 오른쪽 칸은 그 사람의 것일 수 있다 (12-14 일곱 번째 검증)
      else if (!kinds[i] && cells[i] && personish(cells[i])) carry = '?';
      // 출고지 같은 칸에서 시작된 짐작인지 적어 둔다. 다른 칸 때문에 짐작이 바뀌면 지운다.
      if (viaStop) byStop = true;
      else if (carry !== before) byStop = false;
      stopped.push(!own[i] && carry === 'send' && byStop);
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
      const clash = idx.some((i) => kinds[i] && own[i] && own[i] !== '?' && groupOf[i] >= 0 && aboveSide[groupOf[i]] && own[i] !== aboveSide[groupOf[i]])
        || idx.some((i) => kinds[i] && groupOf[i] < 0); // 첫 묶음 제목보다 앞에 있는 칸: 묶음 제목이 오른쪽으로 밀린 것이다
      const broken = [...new Set(groupOf.filter((x) => x >= 0))].some((gi) => {
        const cols = idx.filter((i) => groupOf[i] === gi && kinds[i]);
        const names = cols.filter((i) => kinds[i] === 'name');
        const addrs = cols.filter((i) => kinds[i] === 'addr');
        const details = cols.filter((i) => kinds[i] === 'detail');
        const phones = cols.filter((i) => kinds[i] === 'phone');
        const loose = (list) => list.length > 1 && list.some((i) => !own[i]);
        // 이름 칸이 없는 묶음에 누구 것인지 안 적힌 전화 칸이 둘 넘으면, 앞 사람의 전화 칸이 이 묶음에 든 것이다
        // (묶음 제목이 한 칸 밀린 '주문자 | 받는분' 아래 '주문자명 | 연락처 | 연락처 | 주소'. 이름 칸이 있는 묶음의 두 전화 칸은 한 사람의 전화와 휴대폰일 수 있다. 12-14 여섯 번째 검증)
        // 받는 쪽 묶음('배달 정보') 안에 손님이 아닌 사람이 적힌 칸('기사명', '담당 기사', '라이더')이 있으면, 그 묶음의 칸은 그 사람의 것일 수 있다.
        // 전에는 묶음만 보고 '배달 정보' 아래 기사의 연락처를 받는 분 번호로 골랐다 (12-14 9차 검증)
        if (aboveSide[gi] === 'recv' && idx.some((i) => groupOf[i] === gi && !kinds[i] && cells[i] && SEND_PERSON.test(cells[i]))) return true;
        return loose(names) || loose(addrs) || (names.length >= 1 && cols.some((i) => i < names[0] && !own[i]))
          || details.some((i) => !own[i] && (!addrs.length || i < addrs[0]))
          || (!names.length && phones.filter((i) => !own[i]).length >= 2);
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
    // 주소 칸이 여럿이면, 고른 전화 칸과의 사이에 다른 전화 칸이 끼어 있는 주소 칸은 다른 사람의 것일 수 있어 먼저 뺀다
    // ('이름 | 연락처 | 주소 | 연락처 | 도로명주소'에서 도로명주소를 먼저 고르면 첫 사람의 번호에 둘째 사람의 주소가 짝지어졌다. 12-14 여섯 번째 검증)
    let phoneAt = -1;
    // 사이에 낀 전화 칸과 고른 전화 칸 사이에 주소 칸이 또 있어야 다른 사람의 칸으로 본다 ('전화 | 휴대폰 | 지번주소 | 도로명주소'는 한 사람이다)
    const inside = (x, a, b) => x > Math.min(a, b) && x < Math.max(a, b);
    const apart = (i) => phoneAt >= 0 && idx.some((x) => x !== phoneAt && kinds[x] === 'phone' && inside(x, i, phoneAt) && idx.some((y) => kinds[y] === 'addr' && inside(y, x, phoneAt)));
    const first = (raw, k) => {
      const close = k === 'addr' ? raw.filter((i) => !apart(i)) : raw;
      const list = close.length ? close : raw;
      // 도로명주소라는 것 말고 다른 말이 붙은 칸('사업장 도로명주소', '창고 도로명주소')은 먼저 고르지 않는다 (12-14 일곱 번째 검증)
      const roadOnly = (c) => /도로명/.test(c) && !c.replace(PAREN, '').replace(/받는분|받는사람|받으실분|받으시는분|수령인|수령자|수취인|수취자|배송지|도로명|주소|ADDR(ESS)?|[\d[\]_.\-/:#]/gi, '');
      const road = k === 'addr' ? list.find((i) => roadOnly(cells[i])) : undefined;
      // '배송지'만 적힌 칸과 '배송지주소' 칸이 같이 있으면 '주소'라고 적힌 칸이 주소다 ('배송지' 칸에는 이름이 있을 수 있다)
      const named = k === 'addr' ? list.find((i) => /주소|ADDR/i.test(cells[i])) : undefined;
      return road !== undefined ? road : named !== undefined ? named : list[0];
    };
    // 같은 사람의 같은 종류 칸이 여럿일 수 있다(받는분 전화번호, 받는분 휴대전화). 고른 칸과 같은 단계의 칸들을 tier에 남긴다.
    const tier = {};
    const pick = (k) => {
      const hits = idx.filter((i) => kinds[i] === k && own[i] !== 'send' && own[i] !== '?');
      const marked = hits.filter((i) => own[i] === 'recv');
      const near = hits.filter((i) => ctx[i] === 'recv');
      const unknown = hits.filter((i) => !ctx[i]);
      // 묶음 제목이 있는 표에서 누구 것인지 모르는 칸은 어느 묶음에도 들지 않은 칸이다. 받는 분의 칸으로 고르지 않는다 (12-14 다섯 번째 검증)
      // 누구 것인지 모르는 칸이 이름 칸을 사이에 두고 갈라져 있으면(휴대폰 | 입금자 이름 | 주소 | 이름 | 휴대전화) 어느 것이 받는 분의 칸인지 모른다
      const oneSeg = new Set(unknown.map((i) => segOf[i])).size <= 1;
      // 같은 종류에 다른 사람의 칸('회원 연락처')이 있는 표도 사람이 둘 넘게 적힌 표다. 누구 것인지 안 적힌 칸을 받는 분의 것으로 대신 고르지 않는다
      // (12-14 일곱 번째 검증. 받는 분 전화 칸이 '?'로 빠지면 앞의 주문자 연락처 칸을 대신 골랐다)
      const stranger = idx.some((i) => kinds[i] === k && own[i] === '?');
      // 받는 분이라고 적힌 칸은 없고, 받는 분 이름 칸 오른쪽의 칸(둘레로 짐작)과 첫 이름 칸 왼쪽의 칸(누구 것인지 모름)이 같이 있으면
      // 어느 것이 받는 분의 것인지 모른다 ('휴대폰 | 수령인 | 배송지 | 품목 | 휴대폰'). 전에는 오른쪽 칸을 골라, 그것이 주문한 사람의
      // 번호면 그 번호 아래에 받는 분 주소가 기억됐다 (12-14 9차 검증)
      // 받는 분 이름 칸 바로 뒤의 칸('주문번호 | 연락처 | 받는분 | 연락처 | 주소')은 받는 분의 것으로 본다. 사이에 칸의 종류가 아닌 칸(품목, 비고)이 끼어 있을 때만 애매하다.
      const gapped = (i) => idx.some((x) => x > segOf[i] && x < i && !kinds[x] && cells[x]);
      if (!marked.length && near.length && near.every(gapped) && unknown.some((i) => segOf[i] < 0)) { tier[k] = []; return -1; }
      const stop = idx.some((i) => kinds[i] === k && stopped[i]);
      const list = marked.length ? marked : near.length ? near : (unknown.length && oneSeg && !twoParty && !grouped && !stranger && !stop ? unknown : []);
      tier[k] = list;
      // 다른 말이 붙지 않은 칸을 먼저 고른다. 후보가 여럿인데 모두 다른 말이 붙어 있으면 고르지 않는다 (위 extraOf)
      const plain = list.filter((i) => !extraOf(cells[i], k));
      if (list.length > 1 && !plain.length) return -1;
      return list.length ? first(plain.length ? plain : list, k) : -1;
    };
    const phone = pick('phone');
    phoneAt = phone;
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
    // 고른 주소 칸 가까이에 누구 것인지 모르는 상세주소 칸이 있으면, 상세주소를 빼고 읽지 않고 그 파일을 읽지 않는다 (호수가 빠진 주소를 기억하지 않게. 12-14 일곱 번째 검증)
    if (!chosen.length && idx.some((i) => kinds[i] === 'detail' && (own[i] === '?' || ctx[i] === '?') && Math.abs(i - addr) <= 2)) continue;
    // 주소 칸 바로 오른쪽 칸의 제목이 비어 있으면(제목 칸을 둘 합쳐 '주소'라고 적은 표, 두 줄 제목의 아랫줄에 '상세'라고 적은 표) 그 칸에 상세주소가 있을 수 있다.
    // 아랫줄 제목이 상세주소이거나, 값이 모두 '301호', '101동 202호'처럼 짧은 동호수 모양이면 상세주소로 붙인다. 다른 것이 적혀 있으면 읽지 않는다.
    // 전에는 그 칸을 보지 않아 호수 없는 주소를 기억했다 (12-14 여섯 번째 검증)
    const next = addr + 1;
    if (!chosen.length && !cells[next]) {
      // 제목 줄 바로 아랫줄이 둘째 제목 줄인지 (그 칸에 칸의 종류가 적혀 있다: '상세', '지번')
      // 아랫줄의 전화 칸에 번호가 적혀 있으면 그 줄은 제목 줄이 아니라 첫 손님 줄이다 ('상세주소 없음'이라고 적힌 값을 '상세' 제목으로 보지 않게. 12-14 여덟 번째 검증)
      const subRow = rows[h + 1] || [];
      const sub = looksPhone(subRow[phone]) ? '' : norm(subRow[next]);
      const subKind = sub ? (kindOf(sub) || (/^(도로명|지번|구주소|신주소)$/.test(sub) ? 'addr' : '')) : '';
      // 둘째 제목 줄의 글은 값으로 세지 않는다
      // '-', '없음'처럼 비었다는 뜻의 값은 빈 칸으로 본다
      const vals = rows.slice(h + (subKind ? 2 : 1), h + 201).map((r) => clean((r || [])[next])).filter((v) => v && !/^([-.~xX]+|없음)$/.test(v));
      // 숫자만 적힌 짧은 값('101', '1203')은 호수일 수도 수량일 수도 있다
      const bareNumber = (v) => /^\d{1,4}$/.test(v);
      if (subKind === 'detail') chosen = [next];
      // 둘째 제목 줄이 다른 주소 칸이면(주소 / 도로명 | 지번) 주소가 두 칸으로 적힌 표다. 어느 쪽을 이어 붙일지 모르니 읽지 않는다
      else if (subKind === 'addr') continue;
      else if (vals.length && vals.every(unitLike)) chosen = [next];
      // 동호수인 값과 아닌 값이 섞였거나 숫자만 적혀 있으면 이어 붙일지 모르니 읽지 않는다.
      // 동호수가 하나도 없으면(메모, 수량, 가격, 날짜) 주소와 상관없는 칸으로 보고 이어 붙이지 않고 읽는다 (12-14 일곱 번째 검증. 전에는 메모 칸 하나로 파일 전체를 읽지 않았다)
      else if (vals.some(unitLike) || vals.some(bareNumber)) continue;
    }
    const out = { head: h, phone, addr, name: pick('name') };
    // 고른 전화 칸이 빈 줄에서 대신 볼, 같은 사람의 다른 전화 칸 (빈 '수령인 전화번호' 옆의 '수령인 휴대전화')
    // ('비상연락처', '기타연락처'처럼 다른 말이 붙은 칸은 다른 사람의 번호일 수 있어 보지 않는다. 12-14 다섯 번째 검증)
    // 다만 받는 분이라고 적힌 '받는분기타연락처'(대한통운 양식)는 받는 분의 다른 번호다 (12-14 여섯 번째 검증의 설계 의견)
    // 고른 전화 칸과의 사이에 주소 칸이 있고 그 너머에도 주소 칸이 있는 전화 칸은 다음 사람의 칸이다 ('이름 | 연락처 | 주소 | 연락처 | 도로명주소'의 둘째 연락처. 12-14 여섯 번째 검증)
    const between = (x, a, b) => x > Math.min(a, b) && x < Math.max(a, b);
    const nextPerson = (i) => idx.some((x) => kinds[x] === 'addr' && between(x, phone, i)) && idx.some((x) => kinds[x] === 'addr' && (i > phone ? x > i : x < i));
    // 고른 전화 칸과의 사이에 칸의 종류가 아닌 제목('담당자', '품목', '추천인')이 있는 전화 칸은 다른 사람의 것일 수 있어 보지 않는다 (12-14 일곱 번째 검증)
    const strangerBetween = (i) => idx.some((x) => between(x, phone, i) && cells[x] && !kinds[x]);
    // 대신 볼 칸은 고른 칸과 함께 받는 분의 칸이라고 적힌 칸(받는분 전화번호와 받는분 휴대전화, 수취인연락처1과 2), 또는 받는 분 묶음 제목 아래의 칸뿐이다.
    // 누구 것인지 안 적힌 전화 칸 둘('HP | Phone')은 서로 다른 사람의 것일 수 있다. 첫 칸이 빈 줄에서 둘째 칸의 번호로 받는 분 주소를 기억하면
    // 가게나 주문한 사람의 번호 아래에 손님 주소가 남는다 (12-14 일곱 번째 검증)
    const sure = (i) => (own[i] === 'recv' && RECV_PERSON.test(cells[i])) || (grouped && ctx[i] === 'recv');
    // 한 사람만 적힌 표(이름 칸 하나, 주소 칸 하나, 다른 사람의 칸 없음)에서 이름 칸 뒤에 같이 있는 전화 칸 둘('이름 | 전화 | 휴대폰 | 주소')은 그 사람의 것이다.
    // 이름 칸보다 앞의 전화 칸('HP | Phone | 고객명 | 배송주소')은 누구 것인지 몰라 대신 보지 않는다.
    const single = idx.filter((i) => kinds[i] === 'name').length === 1 && idx.filter((i) => kinds[i] === 'addr').length === 1
      && !idx.some((i) => kinds[i] && (ctx[i] === 'send' || ctx[i] === '?')) && segOf[phone] >= 0;
    // 한 사람의 표에서도 대신 볼 칸과 고른 칸은 둘 다 이름 칸과 주소 칸 사이에 있어야 한다. 주소 칸 너머의 전화 칸('받는 사람 | 휴대전화 | 주소지 | 휴대폰')은
    // 가게나 주문한 사람의 번호일 수 있다 (영어 이름 칸과 꾸밈 붙은 이름 칸을 알아보게 되자 이런 표가 한 사람의 표로 읽혀, 받는 분 번호가 빈 줄에서
    // 가게 번호 아래에 손님 주소가 기억됐다. 12-14 여덟 번째 검증 반영 뒤의 흔들기에서 찾음)
    const nameCol = pick('name');
    const amid = (i) => nameCol >= 0 && between(i, nameCol, addr);
    const mate = (i) => (sure(phone) && sure(i)) || (single && segOf[i] === segOf[phone] && amid(i) && amid(phone));
    const others = tier.phone.filter((i) => i !== phone && mate(i) && !nextPerson(i) && !strangerBetween(i) && (plainPhone(cells[i]) || (RECV_PERSON.test(cells[i]) && /^[^비긴]*기타/.test(cells[i]))));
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
    // 상세주소 칸의 '-', '없음', '상세주소 없음'은 비었다는 뜻이라 붙이지 않는다
    const detail0 = col.detail >= 0 ? clean(r[col.detail]) : '';
    // 전화번호 모양의 값도 붙이지 않는다 (상세주소로 고른 칸에 다른 사람의 번호가 적혀 있으면 주소 꼬리에 번호가 붙는다. 12-14 여덟 번째 검증)
    const detail = /^([-.~xX]+|없음|상세\s*주소\s*없음)$/.test(detail0) || looksPhone(detail0) ? '' : detail0;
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
