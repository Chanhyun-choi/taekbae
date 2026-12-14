// AI에게 손님 한 명의 문자를 읽혀 주문을 뽑는 부분: 지시문, 답 양식, 요청 만들기, 답 꺼내기.
// AI를 실제로 부르는 일은 여기서 하지 않는다. 부르는 함수는 밖에서 받아 쓴다.
// 그래서 시험에서는 가짜 답을, 서버와 채점에서는 진짜 AI를 갈아 끼울 수 있다.
//
// 지시문과 답 양식은 지금 판(gh-pages의 src/app.js, 12.11-6)에서 가져와 새 판에 맞게 고쳤다.
// 달라진 점: 새 판의 서버에는 손님이 보낸 문자만 있다. 사장의 답장은 사장의 본폰에서 나가므로 여기에 없다.

import { clean, formatPhone, dayOf, weekdayOf, stampOf } from './util.js';

export const MAX_OLD_MSGS = 40;   // AI에게 참고로 보여 줄 예전 문자 개수
export const OLD_DAYS = 120;      // 이보다 오래된 예전 문자는 보여 주지 않는다

// AI에게 주는 지시문
export const SYSTEM_PROMPT = `너는 수산물 판매자의 택배 주문 정리를 돕는다. 손님 한 명이 가게의 주문 번호로 보낸 문자를 읽고, 택배로 보낼 주문을 뽑아 record_orders 도구로 기록한다. 네가 기록한 것은 사장이 확인한 뒤에 택배 접수 파일이 된다.

문자 읽는 법
- 문자마다 앞에 [이전] 또는 [신규]가 붙어 있다. [이전]은 이미 처리가 끝난 예전 문자, [신규]는 이번에 새로 온 문자다.
- [신규] 문자로 새로 들어온 주문만 기록한다. [이전] 문자에서 이미 끝난 주문은 다시 기록하지 않는다.
- [이전] 문자는 주소나 받는 사람을 찾는 참고용으로만 쓴다.
- 여기에는 손님이 보낸 문자만 있다. 가게의 답장과 전화 통화는 보이지 않는다. 손님이 보이지 않는 답이나 통화를 가리켜 말하면("네 그걸로 주세요", "아까 통화한 대로요") 무엇인지 지어내지 않는다. 알 수 없는 칸은 비워 두거나 그 칸의 확인 표시를 넣는다.
- '가게'가 보낸 문자가 섞여 있으면(사람이 대화를 붙여 넣은 경우) 그것도 읽는다. 가게가 품목과 금액을 정리해 준 문자, "주소는 같을까요" 같은 확인이 단서가 된다. 가게의 "오늘 출고하겠습니다" 같은 문자는 [신규] 주문을 보낸다는 확인이다. 그 문자가 있다고 주문을 빼지 않는다.
- 긴 문자는 통신사에서 쪼개져 오기도 해서 프로그램이 이어 붙여 준다. 한 통으로 읽는다.
- "[사진 1장]" 같은 표시는 그 문자에 사진이 붙어 있다는 뜻이다. 사진이 같이 주어지면 사진도 읽는다. 사진에서 읽은 칸에는 그 칸의 확인 표시를 넣는다. 사진이 주어지지 않았으면 사진 속 내용을 짐작하지 않는다.

주문 나누기
- 받는 주소 한 곳이 주문 하나다. 손님 한 명이 여러 주소로 보내 달라고 하면 주소마다 주문을 따로 만든다.
- 같은 주소로 가는 추가 주문("~도 주세요", "추가요")은 새 주문을 만들지 말고 품목을 합치고 flags에 merged를 넣는다.
- 같은 주소라도 출고일이 다르면(하나는 오늘, 하나는 금요일 도착) 주문을 따로 만든다.
- 손님이 [신규] 주문을 고치거나 취소하면 마지막에 말한 것을 따른다. 취소한 주문은 기록하지 않는다.
- 같은 주문 문자를 확인하려고 한 번 더 보낸 것이면 한 번만 기록한다. 수량을 더하지 않는다. 새 주문인지 다시 보낸 것인지 헷갈리면 기록하고 flags에 check를 넣는다.
- [신규] 문자가 문의, 인사, 감사, 입금 알림, 이미 끝난 주문에 대한 대답뿐이고 새 주문이 없으면 orders를 빈 배열로 둔다.
- 주문한 것은 분명한데 받는 주소가 문자 어디에도 없으면 주문을 빼지 않는다. address를 빈 문자열로 둔 채 기록한다.

칸 채우기
- recipient_name: 받는 사람 이름. 입금자 이름과 받는 사람이 다르면 받는 사람을 쓴다. 닉네임은 이름이 아니다.
- recipient_phone: 문자에 적힌 받는 사람 전화번호. 적혀 있지 않으면 빈 문자열로 둔다. 지어내지 않는다. 문자를 보낸 번호를 대신 넣지 않는다(프로그램이 넣는다).
- address: 손님이 적은 주소를 글자 그대로 옮긴다. 줄바꿈만 띄어쓰기로 바꾼다. 고치거나 보태지 않는다. 주소가 이상하거나 덜 적혔으면 flags에 addr_unclear를 넣는다.
- 손님이 주소는 지난번과 같다고 하면 [이전] 문자에서 가장 최근 주소와 받는 사람을 가져오고 flags에 addr_from_old를 넣는다. 찾지 못하면 빈 문자열로 두고 addr_unclear를 넣는다.
- items: 품목과 수량. 손님이 말한 대로 "품목 수량"으로 적고 여러 개면 쉼표로 잇는다. 예: "특대하 1, 절단꽃게 3". 손질 요청은 괄호로 붙인다. 예: "갈치 3(토막)". 품목 표기 목록이 주어지면 그 표기를 따른다. 문자에 품목이 없으면 빈 문자열로 두고 flags에 items_missing을 넣는다. 입금액만 보고 품목을 추측하지 않는다.
- box_count: 박스 수. 따로 말이 없으면 1.
- nickname: 방송 닉네임이 적혀 있으면 적는다. 없으면 빈 문자열.
- ship_date: 손님이 출고일이나 받을 날을 지정했으면 출고해야 하는 날짜를 YYYY-MM-DD로 적는다. 택배는 출고 다음 날 도착한다고 본다. "금요일에 받아야 한다"면 목요일이 출고일이다. "수요일에 먹게 해 달라"도 수요일 도착이라는 뜻이다. 손님이 "16일에 보내 주세요"처럼 출고일을 직접 말했으면 그 날짜가 출고일이다. 지정이 없으면 빈 문자열.
- "내일", "모레", "이번 주 금요일" 같은 말은 그 문자를 보낸 날(문자 앞에 적힌 날짜)을 기준으로 센다. 오늘 날짜가 기준이 아니다. 어젯밤에 온 "모레 도착하게"는 어제에서 이틀 뒤 도착이다. 그렇게 센 출고일이 이미 지난 날이어도 고치지 말고 그대로 적는다(프로그램이 표시를 붙여 사장이 본다).
- ship_note: 날짜 지정과 관련해 손님이 한 말을 짧게 옮긴다. 없으면 빈 문자열.
- reason: 사람이 확인할 때 도움이 되게, 어떻게 읽었는지 한 문장으로 적는다. 헷갈린 점이 있으면 그것을 적는다.
- 확신이 없는 칸이 있으면 어느 칸인지 flags에 적는다. 여러 칸이면 여러 개를 넣는다.
  품목이나 수량이 확실하지 않으면(무엇을 몇 개 주문했는지 문자만으로 정할 수 없으면) check_items,
  받는 사람 이름이 확실하지 않으면 check_name, 전화번호가 확실하지 않으면 check_phone,
  주소가 확실하지 않으면 addr_unclear, 출고일이 확실하지 않으면 check_date.
  어느 칸의 문제인지 가릴 수 없는 다른 문제일 때만 check를 넣는다. 칸이 비어 있는 것은 따로 표시하지 않아도 된다.
- 틀린 값을 표시 없이 적는 것이 가장 나쁘다. 확실하지 않으면 비워 두거나 표시한다.

사장이 꼭 봐야 할 것
- attention: 주문으로 기록되지 않지만 사장이 놓치면 안 되는 내용이 [신규] 문자에 있으면 한 문장으로 적는다. 이미 끝난 주문의 취소나 변경, 환불, 항의, 답이 필요한 질문이 그렇다. 글 없이 사진만 왔는데 사진이 주어지지 않은 문자도 그렇다(사진을 직접 봐야 한다고 적는다). 없으면 빈 문자열.`;

// AI가 답을 적어 내는 양식. 이 양식대로만 답하게 해서 프로그램이 읽기 쉽게 한다.
// strict를 켜면 답이 반드시 이 모양으로 온다. 그러려면 묶음마다 additionalProperties: false가 있어야 한다.
export const FLAG_ENUM = ['addr_from_old', 'addr_unclear', 'items_missing', 'merged', 'check_items', 'check_name', 'check_phone', 'check_date', 'check'];
export const TOOL = {
  name: 'record_orders',
  description: '손님의 문자에서 읽어낸 택배 주문을 기록한다. 새 주문이 없으면 orders를 빈 배열로 둔다.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      orders: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            recipient_name: { type: 'string', description: '받는 사람 이름' },
            recipient_phone: { type: 'string', description: '받는 사람 전화번호. 문자에 없으면 빈 문자열' },
            address: { type: 'string', description: '받는 주소. 적힌 그대로' },
            items: { type: 'string', description: '품목과 수량' },
            box_count: { type: 'integer', description: '박스 수' },
            nickname: { type: 'string', description: '방송 닉네임' },
            ship_date: { type: 'string', description: '지정된 출고일 YYYY-MM-DD. 없으면 빈 문자열' },
            ship_note: { type: 'string', description: '날짜 지정에 관해 손님이 한 말' },
            flags: { type: 'array', items: { type: 'string', enum: FLAG_ENUM } },
            reason: { type: 'string', description: '어떻게 읽었는지 한 문장' },
          },
          required: ['recipient_name', 'recipient_phone', 'address', 'items', 'box_count', 'nickname', 'ship_date', 'ship_note', 'flags', 'reason'],
          additionalProperties: false,
        },
      },
      summary: { type: 'string', description: '새 문자가 무슨 내용인지 한 문장' },
      attention: { type: 'string', description: '주문은 아니지만 사장이 꼭 봐야 할 내용. 없으면 빈 문자열' },
    },
    required: ['orders', 'summary', 'attention'],
    additionalProperties: false,
  },
};

// 요청 끝에 붙이는 안내. 양식(도구)을 쓰라고 한 번 더 말하고, 쓸 수 없을 때는 같은 모양의 JSON 글로 답하게 한다.
// (새 모델은 양식을 강제로 쓰게 하는 설정(tool_choice)을 받지 않는다. 그래서 글로 시키고, 글로 온 답도 읽는다)
const ANSWER_GUIDE = `

답하는 방법: record_orders 도구로 기록한다. 도구를 쓸 수 없으면 설명이나 인사 없이 아래 모양의 JSON 하나만 출력한다.
{"orders":[{"recipient_name":"","recipient_phone":"","address":"","items":"","box_count":1,"nickname":"","ship_date":"","ship_note":"","flags":[],"reason":""}],"summary":"","attention":""}
flags에 넣을 수 있는 값: ${FLAG_ENUM.join(', ')}. 새 주문이 없으면 orders는 빈 배열.`;

// 사장이 붙여 넣은 글을 읽힐 때 덧붙이는 안내
export const PASTE_NOTE = `아래 글은 손님이 주문 번호로 보낸 문자가 아니다. 사장이 카카오톡 같은 다른 대화에서 복사해 붙여 넣은 글이다.
- 한 손님의 대화일 수도 있고, 여러 손님의 주문이 이어져 있을 수도 있다. 받는 주소마다 주문을 따로 기록한다.
- 대화에 사장(가게)의 말, 보낸 사람 이름, 시각이 섞여 있을 수 있다. 사장의 말은 단서로만 쓰고 주문으로 기록하지 않는다.
- 보낸 번호를 알 수 없다. 받는 사람 전화번호가 글에 없으면 빈 문자열로 둔다.
- 글이 중간에 끊겼거나 누구의 주문인지 가릴 수 없으면 그 칸의 확인 표시를 넣는다.`;

// 사장이 올린 대화 화면 캡처를 읽힐 때 덧붙이는 안내 (지금 판의 캡처 안내에서 가져왔다)
export const SHOTS_NOTE = `아래는 손님이 주문 번호로 보낸 문자가 아니다. 사장이 카카오톡이나 다른 문자 대화의 화면을 캡처해 올린 사진이다. 사진마다 앞에 "캡처 1", "캡처 2" 같은 번호가 붙어 있다.
- 화면 맨 위에 보이는 이름이나 번호가 손님이다. 맨 위가 같은 캡처들은 한 손님과의 대화가 이어진 것이니 합쳐서 읽는다. 다르면 다른 손님이다. 겹쳐 찍힌 말풍선은 한 번만 센다.
- 길게 이어 찍은 캡처는 여러 장으로 나뉘어 차례로 들어 있다. 그런 장은 맨 위에 손님 이름이 없고 앞 장의 끝과 조금 겹친다. 앞 장에서 이어지는 같은 대화로 읽고, 겹친 부분은 한 번만 센다. 잘린 자리에 걸친 글은 온전히 보이는 장에서 읽는다.
- 왼쪽 말풍선은 손님이, 오른쪽 색 말풍선은 가게가 보낸 것이다. 가게의 말은 단서로만 쓰고 주문으로 기록하지 않는다.
- [이전], [신규] 표시가 없다. 화면의 날짜 구분선과 내용을 보고, 손님별로 가장 최근에 들어온 주문만 기록한다. 그보다 앞서 끝난 주문은 주소를 찾는 참고용으로만 쓴다.
- 받는 주소마다 주문을 따로 기록한다. nickname에는 화면 맨 위에 보이는 손님 이름을 적는다.
- 받는 사람 전화번호가 대화에 없을 때: 문자 화면이라 맨 위에 손님 번호가 보이면 그 번호를 적고 check_phone을 넣는다(앞의 *77은 뗀다). 이름만 보이는 화면이면 빈 문자열로 둔다.
- 캡처는 화면의 글자라 또렷하다. 사진에서 읽었다는 이유만으로 확인 표시를 넣지 않는다. 화면이 잘렸거나 흐려서 확실하지 않은 칸에만 그 칸의 확인 표시를 넣고, 안 보이는 부분은 지어내지 않는다.
- reason에는 몇 번 캡처에서 읽었는지 적는다.`;

// 손님 한 명의 문자들을 AI가 읽을 글로 바꾼다. 예전 문자는 최근 것 일부만 참고로 붙인다.
// thread.msgs의 문자마다 isNew(이번에 읽을 새 문자인지)가 붙어 있어야 한다.
export function threadToText(thread, now) {
  const oldLimit = now - OLD_DAYS * 86400000;
  const old = thread.msgs.filter((m) => !m.isNew && m.at >= oldLimit).slice(-MAX_OLD_MSGS);
  const fresh = thread.msgs.filter((m) => m.isNew);
  const line = (m) => {
    const who = m.type === 'paste' ? '붙여 넣은 글' : m.type === 'shot' ? '올린 캡처' : (m.dir === 'out' ? '가게' : '손님');
    const photo = m.media && m.media.length ? `[사진 ${m.media.length}장]` : '';
    // 긴 문자와 사진 문자에는 제목이 붙어 오기도 한다. 본문의 첫머리를 그대로 딴 제목이 아니면 같이 보여 준다.
    const squash = (v) => clean(v).replace(/\s/g, '');
    const subject = squash(m.subject) && !squash(m.body).startsWith(squash(m.subject)) ? `제목: ${clean(m.subject)}` : '';
    const body = [subject, m.body, photo].filter(Boolean).join('\n') || '(내용 없음)';
    return `[${m.isNew ? '신규' : '이전'}] ${stampOf(m.at)} ${who}:\n${body}`;
  };
  return [...old, ...fresh].map(line).join('\n\n');
}

// AI에게 보낼 요청 내용을 만든다. 모델 이름과 생각 깊이는 부르는 쪽에서 붙인다.
//   thread  { key, phone, msgs: [{ at, body, media, isNew, dir }] }
//   ctx     { now(밀리초), products(품목 표기 목록 글자), images([{ label, mediaType, data(base64) }]) }
export function buildPayload(thread, ctx) {
  const today = dayOf(ctx.now);
  const head = [
    `오늘 날짜: ${today}(${weekdayOf(today)})`,
    `손님 번호: ${thread.phone ? formatPhone(thread.phone) : '알 수 없음'}`,
  ];
  if (thread.shots) head.push(SHOTS_NOTE);
  else if (thread.pasted) head.push(PASTE_NOTE);
  const text = `${head.join('\n')}\n\n문자:\n${threadToText(thread, ctx.now)}`;
  const products = clean(ctx.products);
  // 사진이 있으면 글 뒤에 번호를 붙여 차례로 넣는다
  const images = ctx.images || [];
  const content = images.length
    ? [
      { type: 'text', text },
      ...images.flatMap((img, i) => [
        { type: 'text', text: thread.shots ? `캡처 ${i + 1}` : `사진 ${i + 1}${img.label ? ` (${img.label})` : ''}` },
        { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } },
      ]),
      { type: 'text', text: ANSWER_GUIDE.trim() },
    ]
    : text + ANSWER_GUIDE;
  return {
    max_tokens: 16000,
    // 지시문은 모든 요청에서 똑같다. 캐시 표시를 붙여 두면 연달아 읽을 때 이 부분의 값이 싸진다.
    system: [{
      type: 'text',
      text: SYSTEM_PROMPT + (products ? `\n\n품목 표기 목록 (items는 이 표기를 따른다)\n${products}` : ''),
      cache_control: { type: 'ephemeral' },
    }],
    tools: [TOOL],
    messages: [{ role: 'user', content }],
  };
}

// 읽기에 실패했을 때 던지는 오류. code로 이유를 가린다.
export class ReadError extends Error {
  constructor(code, message) { super(message); this.name = 'ReadError'; this.code = code; }
}

// 글 속에서 JSON 덩어리를 찾아 읽는다 (```로 감싼 것, 또는 첫 { 부터 마지막 } 까지)
export function jsonFromText(text) {
  if (!text) return null;
  const tries = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) tries.push(fenced[1]);
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1));
  for (const t of tries) { try { return JSON.parse(t); } catch (e) { /* 다음 후보로 */ } }
  return null;
}

// AI 답에서 주문 목록을 꺼낸다. 양식(도구)으로 온 답이 기본이고, 글로 온 답이면 그 안의 JSON을 읽는다.
// 둘 다 아니면 무엇이 왔는지 알 수 있게 오류에 적어 준다. 못 읽은 대화는 '읽지 못한 대화'로 남아 내보내기를 막는다.
export function extractResult(data) {
  // 안전 장치가 답을 거절한 경우. 내용이 없거나 믿을 수 없으니 읽지 못한 것으로 친다.
  if (data && data.stop_reason === 'refusal') throw new ReadError('refusal', 'AI가 이 문자를 읽지 않겠다고 했어요.');
  // 답이 길이 한도에서 잘린 경우. 뒤쪽 주문이 빠졌을 수 있으니 받은 데까지만 쓰지 않고 읽지 못한 것으로 친다.
  // (잘린 답을 그대로 쓰면 주문이 말없이 빠진다. 사장이 원문을 보고 직접 넣거나 글을 나눠 넣는다)
  // 답이 길이 한도가 아니라 모델이 한 번에 다룰 수 있는 양에 걸려 잘린 경우(model_context_window_exceeded)도 같다.
  if (data && (data.stop_reason === 'max_tokens' || data.stop_reason === 'model_context_window_exceeded')) throw new ReadError('long', '주문이 너무 많아서 AI가 끝까지 읽지 못했어요. 글을 나눠서 넣거나, 보면서 직접 넣어 주세요.');
  const blocks = Array.isArray(data && data.content) ? data.content : [];
  for (const b of blocks) if (b && b.type === 'tool_use' && b.input && Array.isArray(b.input.orders)) return tidy(b.input);
  const text = blocks.filter((b) => b && typeof b.text === 'string').map((b) => b.text).join('\n');
  const parsed = jsonFromText(text);
  if (parsed && Array.isArray(parsed.orders)) return tidy(parsed);
  const kinds = blocks.map((b) => (b && b.type) || '?').join(', ') || '없음';
  const head = text ? `, 답 앞부분: ${text.replace(/\s+/g, ' ').slice(0, 90)}` : '';
  throw new ReadError('parse', `AI 답을 읽지 못했어요. (끝난 이유: ${(data && data.stop_reason) || '모름'}, 받은 조각: ${kinds}${head})`);
}

// 사장이 꼭 봐야 할 내용(attention)의 길이 한도. 한 줄로 적으라고 시키지만 길게 적어 올 수 있다.
// 알림은 '봤어요'를 누를 때까지 이어 두는데(600자까지), 알림 하나가 그보다 길면 이어 둘 때 첫머리(무엇에 대한 알림인지)가 덜어진다.
// 그래서 받을 때 뒤쪽을 덜어 내고 '…'을 붙인다 (12-14 네 번째 검증에서 찾음). 원문은 문자에 그대로 있다.
export const ATTENTION_MAX = 280;
const clipTail = (text, max) => { const chars = Array.from(text); return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text; };

// 답의 빈 곳을 채워 뒤에서 다루기 쉽게 한다
// 알림은 한 줄로 줄인다. 이어 둔 알림은 줄바꿈으로 가르는데, 알림 안에 줄바꿈이 있으면 같은 알림이 두 칸에 두 번 보였다 (12-14 여섯 번째 검증에서 찾음).
function tidy(r) {
  return { orders: r.orders.filter((o) => o && typeof o === 'object'), summary: clean(r.summary), attention: clipTail(clean(r.attention).replace(/\s+/g, ' '), ATTENTION_MAX) };
}
