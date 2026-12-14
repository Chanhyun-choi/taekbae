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
// 세로가 가로의 몇 배를 넘으면 받지 않는지. 길게 이어 찍은 캡처(스크롤 캡처)는 AI가 긴 쪽을 1568점으로 줄여 보기 때문에
// 글자가 뭉개진다. 화면 코드(public/app.js)가 올리기 전에 여러 장으로 나누고(한 장이 가로의 2배), 못 나눈 채 온 것은 여기서 거른다.
// 보통 폰 화면은 2.2배쯤이고 가장 긴 접는 폰의 바깥 화면이 2.6배쯤이다.
export const MAX_SHOT_TALL = 3.2;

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

// 사진의 가로와 세로(점)를 파일의 첫머리에서 읽는다. 못 읽으면 null (그때는 길이를 따지지 않는다).
export function imageSizeOf(b, type) {
  const be16 = (i) => (b[i] << 8) | b[i + 1], le16 = (i) => b[i] | (b[i + 1] << 8);
  const be32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const ok = (w, h) => (w > 0 && h > 0 ? { w, h } : null);
  if (type === 'image/png') return b.length >= 24 ? ok(be32(16), be32(20)) : null;
  if (type === 'image/gif') return b.length >= 10 ? ok(le16(6), le16(8)) : null;
  if (type === 'image/webp') {
    if (b.length < 30) return null;
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === 'VP8X') return ok(le24(24) + 1, le24(27) + 1);
    if (kind === 'VP8 ') return ok(le16(26) & 0x3fff, le16(28) & 0x3fff);
    if (kind === 'VP8L') { const n = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return ok((n & 0x3fff) + 1, ((n >>> 14) & 0x3fff) + 1); }
    return null;
  }
  if (type === 'image/jpeg') {
    // 조각을 차례로 건너가며 크기가 적힌 조각(SOF)을 찾는다
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i += 1; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok(be16(i + 7), be16(i + 5));
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      if (m === 0xda) return null; // 그림 자료가 시작됐다
      i += 2 + be16(i + 2);
    }
  }
  return null;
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
    // 길게 이어 찍은 캡처는 받지 않는다 (글자가 뭉개져 AI도 사장도 읽을 수 없는 사진만 남는다)
    const size = imageSizeOf(bytes, type);
    if (size && size.h > size.w * MAX_SHOT_TALL) return { error: 'shottall' };
    total += bytes.byteLength;
    files.push({ bytes, type, hash: await shotHashOf(bytes) });
  }
  if (total > MAX_SHOTS_BYTES) return { error: 'shotbig' };
  return { files };
}

// 사진 내용의 지문. 캡처 묶음의 이름표를 만들 때 쓰고, 사진 줄에도 적어 둔다 (되살릴 때 어느 자리의 사진인지 가린다).
const hexOf = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const shotHashOf = async (bytes) => hexOf(await crypto.subtle.digest('SHA-256', bytes));

// 올린 캡처 묶음의 이름표. 날짜와 사진 내용으로 만든다. 그래서 같은 날 같은 사진들을 또 올리면 같은 이름표가 나온다.
// (사진을 고른 순서가 달라도 같은 묶음으로 본다)
export async function shotIdOf(files, now) {
  const each = [];
  for (const f of files) each.push(f.hash || await shotHashOf(f.bytes));
  const all = hexOf(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${dayOf(now)}\n${each.sort().join('\n')}`)));
  const tag = all.slice(0, 24);
  return { id: `shot-${tag}`, key: `s${tag}` };
}

// 사진을 R2에 둔다. 자리는 가게 id, 캡처 묶음의 이름표, 고른 순서다. 문자 줄이 들어간 요청만 부른다 (orders.js).
export const putShots = (env, shopId, id, files) => Promise.all(
  files.map((f, i) => env.MEDIA.put(mediaKey(shopId, id, i), f.bytes, { httpMetadata: { contentType: f.type } })),
);

// 이미 올라와 있는 캡처 묶음의 사진이 보관소에 없으면, 같은 사진을 다시 올렸을 때 그 사진으로 되살린다.
// (읽지 못한 까닭이 "사진을 찾지 못했어요. 다시 올려 주세요"인데, 다시 올리면 같은 캡처라고 받지 않던 것. 12-14 검증에서 찾음)
// 부르는 쪽(orders.js)은 읽지 못하고 있는 캡처에만 부른다.
// 없는 사진이 없으면 아무것도 하지 않고 null. 되살렸으면 사진들을 처음 올린 순서대로 돌려준다 (AI에게 그 순서로 보여 준다).
// 사진 줄에 적어 둔 지문을 보고, 비어 있는 자리에 그 자리의 사진만 둔다. 다시 올린 쪽의 고른 순서는 따르지 않는다.
// (전에는 묶음째 새 순서로 다시 뒀다. 먼저 올린 쪽이 아직 사진을 두는 중이면 두 순서가 섞여 한 장이 두 번 들어가고
//  다른 한 장이 빠질 수 있었다. 12-14 세 번째 검증에서 찾음)
export async function restoreShots(env, shopId, id, files) {
  const rows = (await env.DB.prepare('SELECT idx, url FROM media WHERE shop_id = ? AND message_id = ? ORDER BY idx').bind(shopId, id).all()).results;
  // 자리마다 그 자리의 사진을 찾는다. 하나라도 짝이 없으면 같은 묶음이 아니라서 건드리지 않는다.
  const byHash = new Map(files.map((f) => [f.hash, f]));
  const ordered = rows.map((r) => byHash.get(r.url));
  if (!rows.length || rows.length !== files.length || ordered.some((f) => !f)) return null;
  const heads = await Promise.all(rows.map((r) => env.MEDIA.head(mediaKey(shopId, id, r.idx))));
  if (heads.every(Boolean)) return null;
  await Promise.all(rows.map((r, i) => (heads[i] ? null : env.MEDIA.put(mediaKey(shopId, id, r.idx), ordered[i].bytes, { httpMetadata: { contentType: ordered[i].type } }))));
  return ordered;
}

// 다른 날 올린 같은 캡처(사진 지문이 모두 같은 묶음)가 아직 정리되지 않고 읽지 못하고 있으면 그 캡처의 { id, key }를 돌려준다. 없으면 null.
// 캡처의 이름표에는 올린 날이 들어 있어서, "다시 올려 주세요"라는 안내를 보고 다음 날 올리면 새 캡처로 들어가 버렸다.
// 그러면 옛 캡처는 계속 "다시 올려 주세요"로 마감을 막는다 (12-14 다섯 번째 검증). 그런 캡처를 찾아 되살리는 데 쓴다.
export async function failedShotOf(env, shopId, files) {
  const rows = (await env.DB.prepare(`SELECT m.id, m.from_no AS key, md.url FROM messages m
    JOIN reads r ON r.shop_id = m.shop_id AND r.thread_key = m.from_no
    JOIN media md ON md.shop_id = m.shop_id AND md.message_id = m.id
    WHERE m.shop_id = ? AND m.type = 'shot' AND m.settled = 0 AND r.failed != ''`).bind(shopId).all()).results;
  const want = files.map((f) => f.hash).sort().join('\n');
  const byId = new Map();
  for (const r of rows) {
    const g = byId.get(r.id) || { id: r.id, key: r.key, hashes: [] };
    g.hashes.push(r.url); // 캡처의 사진 줄에는 주소 자리에 사진 지문을 적어 둔다
    byId.set(r.id, g);
  }
  for (const g of byId.values()) if (g.hashes.sort().join('\n') === want) return { id: g.id, key: g.key };
  return null;
}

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
