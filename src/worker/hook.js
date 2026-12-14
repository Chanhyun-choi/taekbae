// 통신 업체가 보내는 웹훅 받기: 가게 번호로 온 문자가 여기로 들어온다.
//
// 지키는 것
//   서명이 맞는 요청만 받는다. 서명이 없거나 틀리면 거절한다.
//   같은 문자(같은 MessageId)는 한 번만 쌓는다. 업체는 전달에 실패하면 같은 문자를 다시 보낸다.
//   문자 본문은 한 글자도 손대지 않고 쌓는다. 걸러내지도 않는다.
//   서버 기록(로그)에는 손님 번호와 문자 내용을 남기지 않는다.

import { hmacB64, safeEqual, unseal } from './crypto.js';
import { storeMessage } from './db.js';
import { fetchMedia, listTime, directionOf } from './provider.js';

// 받아 주는 시각의 폭. 업체의 재시도는 5분 주기이고 처음 시각을 그대로 싣는다.
// 하루보다 오래된 요청은 받지 않는다(가로챈 옛 요청을 다시 보내는 공격을 막는다). 그런 문자는 업체 목록과 맞춰 볼 때 채워진다.
export const MAX_AGE_MS = 24 * 3600 * 1000;
export const MAX_AHEAD_MS = 5 * 60 * 1000;

// 서명할 글자를 만든다: 등록한 주소 뒤에, 파라미터를 키 사전순으로 key와 value를 이어 붙인다 (업체 문서의 방식)
export function signatureBase(url, params) {
  const keys = Object.keys(params).sort(); // 글자 코드 순서. 업체 예제(Python sorted)와 같다
  return url + keys.map((k) => k + params[k]).join('');
}

// 서명이 맞는지 본다
export async function verifySignature(url, params, signature, secret) {
  if (!signature || !secret) return false;
  return safeEqual(signature, await hmacB64(secret, signatureBase(url, params)));
}

// 쌓지 않고 넘긴 웹훅의 때와 까닭을 가게에 적어 둔다. 관리자 화면과 설정 화면에 보인다 (DB 틀 4번).
// 업체가 웹훅을 보내오는데 서버가 받지 못하는지, 아예 오지 않는지를 가리려는 것이다. 손님 번호와 문자 내용은 적지 않는다.
// 서명 없이도 이 주소를 부를 수 있으므로, 1분에 한 번까지만 적는다 (DB 쓰기를 아낀다).
async function noteMiss(env, shop, now, why) {
  if (shop.hook_miss_at && now - shop.hook_miss_at < 60 * 1000) return;
  await env.DB.prepare('UPDATE shops SET hook_miss_at = ?, hook_miss_note = ? WHERE id = ?').bind(now, String(why).slice(0, 300), shop.id).run();
}

// 칸 값을 까닭 글에 적을 수 있게 다듬는다 (짧은 영문, 숫자, 점과 밑줄만. 손님 자료가 들어갈 칸에는 쓰지 않는다)
const tidy = (v) => (v == null || v === '' ? '없음' : String(v).replace(/[^\w.-]/g, '').slice(0, 20) || '알 수 없는 글자');

// 요청의 모양: 글 종류와 칸 이름들. 서명이 맞지 않을 때 업체가 문서와 다른 모양으로 보내는지 보려는 것이다.
// 칸 이름만 적고 값은 적지 않는다. 글이 폼 모양이 아니면(JSON 같은 것) 칸 이름을 적지 않는다 (JSON 글 전체가 칸 이름으로 읽혀 내용이 새지 않게).
function shapeOf(request, text, params) {
  const kind = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase().replace(/[^\w./+-]/g, '').slice(0, 40) || '글 종류 없음';
  const names = Object.keys(params);
  const formLike = names.length && names.every((k) => /^[A-Za-z][A-Za-z0-9_]{0,30}$/.test(k));
  const listed = formLike ? `칸 ${names.slice(0, 20).join(', ')}${names.length > 20 ? ' …' : ''}` : (text ? '폼 모양이 아님' : '빈 글');
  return `${kind}, ${listed}`;
}

// 웹훅 요청 하나를 처리한다. shop은 주소의 가게 id로 찾은 가게다.
export async function handleHook(request, env, ctx, shop, now) {
  const text = await request.text();
  if (text.length > 100000) return new Response('too large', { status: 413 });
  const params = Object.fromEntries(new URLSearchParams(text));
  // 쌓지 않고 넘길 때 그 까닭을 가게에 적어 두고 답한다 (아래 noteMiss)
  const miss = async (why, res) => { await noteMiss(env, shop, now, why); return res; };

  // 1. 서명. 가게의 서명 비밀 값이 아직 없으면 아무것도 받지 않는다.
  const secret = shop.signing_enc ? await unseal(env.SECRET_KEY, shop.signing_enc) : '';
  const signature = request.headers.get('X-Signature') || '';
  const ok = await verifySignature(request.url, params, signature, secret);
  if (!ok) {
    const why = !secret ? '서명 비밀 값을 아직 넣지 않아 받지 않음'
      : !signature ? '서명(X-Signature) 없이 와서 받지 않음'
      : '서명이 맞지 않아 받지 않음. 넣어 둔 웹훅 서명 비밀 값이 통신 업체 화면의 값과 같은지 봐 주세요';
    return miss(`${why} (${shapeOf(request, text, params)})`, new Response('bad signature', { status: 401 }));
  }

  // 2. 다른 계정의 요청이 아닌지 (가게에 계정 ID가 적혀 있을 때)
  if (shop.account_id && params.AccountId && params.AccountId !== shop.account_id) {
    return miss('다른 계정의 문자라서 받지 않음. 넣어 둔 통신 업체 계정 ID가 맞는지 봐 주세요', new Response('wrong account', { status: 401 }));
  }

  // 3. 시각. 서명에 들어 있는 값이라 바꿔 보낼 수 없다. 문서의 모양(ISO 8601)이 기본이고 숫자로 와도 읽는다(업체 목록과 같은 방식).
  const at = listTime(params.Timestamp || '');
  if (!Number.isFinite(at)) return miss(`시각(Timestamp)을 알아보지 못해 받지 않음 (${shapeOf(request, text, params)})`, new Response('bad timestamp', { status: 400 }));
  if (now - at > MAX_AGE_MS || at - now > MAX_AHEAD_MS) {
    // 받지는 않지만 '잘 받았다'고 답한다. 거절하면 업체가 같은 요청을 계속 다시 보낸다.
    console.log(`웹훅: 시각이 받아 주는 폭을 벗어나 쌓지 않음 (가게 ${shop.id.slice(0, 6)})`);
    return miss('보낸 시각이 지금과 너무 달라 쌓지 않음 (10분 안에 업체 목록과 맞춰 볼 때 채워져요)', new Response(null, { status: 204 }));
  }

  // 4. 받은 문자가 아니면(발송 결과, 구독 알림 등) 받았다고만 답한다.
  // 받은 쪽을 가리는 말은 업체 목록과 맞춰 볼 때와 같이 본다(directionOf). 문서는 Direction inbound, Status received라고 적었지만,
  // 다른 말(incoming, MO 같은 것)이나 빈칸으로 오면 웹훅은 말없이 버리고 맞춰 보기만 채워서, 웹훅이 안 되는 것처럼 보였다 (12-14 9차 검증 뒤).
  // 받은 쪽인데 상태 칸에 received가 아닌 말(failed 같은 것)이 있으면 받은 문자로 보지 않는다.
  const st = String(params.Status || '').trim().toLowerCase();
  if (!params.MessageId || directionOf(params.Direction, params.Status) !== 'in' || (st && !/^received?$/.test(st))) {
    return miss(`받은 문자가 아니라서 넘김 (Direction ${tidy(params.Direction)}, Status ${tidy(params.Status)}${params.MessageId ? '' : ', 문자 id 없음'})`, new Response(null, { status: 204 }));
  }

  // '마지막으로 문자가 들어온 때'는 문자가 왔을 때만 적는다
  await env.DB.prepare('UPDATE shops SET last_hook_at = ? WHERE id = ?').bind(now, shop.id).run();

  // 5. 쌓는다
  const stored = await storeMessage(env, shop.id, {
    id: params.MessageId, from: params.From, to: params.To, type: params.Type, subject: params.Subject, body: params.Body,
    media: Array.from({ length: Math.min(parseInt(params.NumMedia, 10) || 0, 20) }, (_, i) => params[`MediaUrl${i}`] || ''),
    at, source: 'hook',
  }, now);

  // 6. 사진은 답을 먼저 보낸 뒤에 받는다 (업체를 기다리게 하지 않는다). 실패하면 예약 실행이 다시 받는다.
  if (stored && stored.media) ctx.waitUntil(fetchMedia(env, shop, now, { messageId: params.MessageId, limit: 10 }).catch(() => {}));
  return new Response(null, { status: 204 });
}
