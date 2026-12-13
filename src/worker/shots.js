// 캡처 올리기: 사장이 카카오톡 같은 대화 화면을 캡처한 사진을 올리면, 사진을 R2에 두고 AI에게 사진째 읽힌다.
// 문자가 아닌 주문을 넣는 두 번째 길이다(첫 번째는 글 붙여넣기). 올린 캡처는 붙여 넣은 글처럼 문자로 쌓여 같은 길을 간다.
//
// 지킬 것
//   사진이 아닌 파일, 너무 큰 파일, 너무 많은 장수는 받지 않는다. 종류는 파일의 첫머리로 가린다(이름과 브라우저가 적은 종류는 믿지 않는다).
//   같은 날 같은 사진 묶음은 한 번만 들어간다 (단추를 두 번 누르거나 같은 캡처를 또 올려도 주문이 두 번 생기지 않게).
//   AI에는 그 캡처만 간다. 사진은 가게 id가 붙은 자리에서만 꺼낸다.

import { mediaKey } from './db.js';
import { bytesOf, TooLong } from './http.js';
import { ReadError } from '../core/read.js';
import { dayOf } from '../core/util.js';

export const MAX_SHOTS = 10;                      // 한 번에 올리는 사진 수
export const MAX_SHOT_BYTES = 3500 * 1024;        // 사진 한 장의 크기 (AI가 한 장으로 받는 크기 안쪽)
export const MAX_SHOTS_BYTES = 8 * 1024 * 1024;   // 한 번에 올리는 사진을 모두 더한 크기 (AI에게 한 번에 보내는 양)

// 파일의 첫머리를 보고 사진 종류를 가린다. AI가 읽을 수 있는 네 가지만 받는다. 아니면 빈 글자.
export function imageTypeOf(b) {
  const at = (i, ...vals) => vals.every((v, k) => b[i + k] === v);
  const word = (i, s) => [...s].every((ch, k) => b[i + k] === ch.charCodeAt(0));
  if (b.length < 12) return '';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (word(0, 'GIF87a') || word(0, 'GIF89a')) return 'image/gif';
  if (word(0, 'RIFF') && word(8, 'WEBP')) return 'image/webp';
  return '';
}

// 올린 폼에서 사진들을 꺼내 확인한다.
// 돌려주는 값: { files: [{ bytes, type }] } 또는 { error: 화면에 보일 알림의 이름 }
export async function shotsOf(request) {
  let form;
  try {
    // 폼의 나머지 부분(칸 이름, 구분선)을 생각해 조금 더 받는다
    const body = await bytesOf(request, MAX_SHOTS_BYTES + 256 * 1024);
    form = await new Response(body, { headers: { 'Content-Type': request.headers.get('Content-Type') || '' } }).formData();
  } catch (e) {
    return { error: e instanceof TooLong ? 'shotbig' : 'shotempty' };
  }
  const picked = form.getAll('shots').filter((f) => f && typeof f === 'object' && typeof f.arrayBuffer === 'function' && f.size > 0);
  if (!picked.length) return { error: 'shotempty' };
  if (picked.length > MAX_SHOTS) return { error: 'shotmany' };
  const files = [];
  let total = 0;
  for (const f of picked) {
    if (f.size > MAX_SHOT_BYTES) return { error: 'shotbig' };
    const bytes = new Uint8Array(await f.arrayBuffer());
    const type = imageTypeOf(bytes);
    if (!type) return { error: 'shotkind' };
    total += bytes.byteLength;
    files.push({ bytes, type });
  }
  if (total > MAX_SHOTS_BYTES) return { error: 'shotbig' };
  return { files };
}

// 올린 캡처 묶음의 이름표. 날짜와 사진 내용으로 만든다. 그래서 같은 날 같은 사진들을 또 올리면 같은 이름표가 나온다.
// (사진을 고른 순서가 달라도 같은 묶음으로 본다)
export async function shotIdOf(files, now) {
  const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const each = [];
  for (const f of files) each.push(hex(await crypto.subtle.digest('SHA-256', f.bytes)));
  const all = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${dayOf(now)}\n${each.sort().join('\n')}`)));
  const tag = all.slice(0, 24);
  return { id: `shot-${tag}`, key: `s${tag}` };
}

// 사진을 R2에 둔다. 자리는 가게 id와 캡처 묶음의 이름표로 정해져서, 같은 사진을 다시 올리면 덮어쓸 뿐이다.
export const putShots = (env, shopId, id, files) => Promise.all(
  files.map((f, i) => env.MEDIA.put(mediaKey(shopId, id, i), f.bytes, { httpMetadata: { contentType: f.type } })),
);

// 바이트를 AI에게 보낼 글자(base64)로 바꾼다. 한꺼번에 바꾸면 큰 사진에서 멈추므로 조금씩 나눠 바꾼다.
export function base64Of(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// AI에게 같이 보여 줄 사진을 꺼내는 함수를 만든다. 캡처 묶음에만 사진을 붙인다 (손님 문자의 사진은 아직 AI에게 보내지 않는다).
//   have  방금 올린 사진들 (문자 id → [{ bytes, type }]). 있으면 R2에서 다시 꺼내지 않는다.
export const shotImages = (env, shopId, have = new Map()) => async (thread) => {
  if (!thread.shots) return [];
  const out = [];
  for (const m of thread.msgs.filter((x) => x.isNew)) {
    const ready = have.get(m.id) || [];
    const media = (m.media || []).slice(0, MAX_SHOTS);
    for (let i = 0; i < media.length; i++) {
      let file = ready[i];
      if (!file) {
        const obj = await env.MEDIA.get(mediaKey(shopId, m.id, media[i].idx));
        // 사진이 없으면 읽지 못한 것으로 남긴다 (사진 없이 읽히면 '주문 없음'으로 넘어가 버린다)
        if (!obj) throw new ReadError('media', '올린 캡처 사진을 찾지 못했어요. 캡처를 다시 올려 주세요.');
        file = { bytes: new Uint8Array(await obj.arrayBuffer()), type: (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/jpeg' };
      }
      out.push({ mediaType: file.type, data: base64Of(file.bytes) });
    }
  }
  if (!out.length) throw new ReadError('media', '올린 캡처 사진을 찾지 못했어요. 캡처를 다시 올려 주세요.');
  return out;
};
