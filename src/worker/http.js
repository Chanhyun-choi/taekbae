// 응답을 만드는 작은 도구들. 화면을 내보내는 모든 곳이 같이 쓴다.

import { messagePage } from './pages.js';

// 모든 화면에 붙이는 지킴 머리글
export const SECURITY = {
  // 우리 서버의 파일만 불러온다. 문자에 섞여 온 코드가 돌거나 밖으로 자료를 보내지 못한다.
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  // 시작 링크의 값이 다른 사이트로 새지 않게, 우리 화면끼리만 '어디서 왔는지'를 알린다.
  // ('no-referrer'로 하면 브라우저가 폼을 보낼 때 Origin을 null로 적어서, 옛 브라우저에서 모든 단추가 막힌다)
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',      // 손님 자료가 든 화면을 기기나 중간 서버가 저장해 두지 않게
};
export const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY, ...headers } });
export const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { Location: to, ...SECURITY, ...headers } });
export const notFound = () => html(messagePage('없는 주소예요', '주소를 다시 확인해 주세요.'), 404);

// 폼으로 온 값을 읽는다. 너무 긴 것은 받지 않고 '너무 길어요'로 답하게 한다(TooLong).
// (말없이 빈 폼으로 바꾸면, 긴 품목 목록을 저장하려던 가게의 설정이 통째로 비워진다)
export class TooLong extends Error {}
export async function formOf(request, max = 40000) {
  const text = await request.text();
  if (text.length > max) throw new TooLong('form too long');
  return Object.fromEntries(new URLSearchParams(text));
}

// 요청의 내용을 바이트로 끝까지 읽는다. max를 넘으면 그만 읽고 TooLong을 던진다 (사진 올리기처럼 큰 내용을 받을 때 쓴다).
export async function bytesOf(request, max) {
  if (Number(request.headers.get('Content-Length')) > max) throw new TooLong('body too long');
  const reader = request.body && request.body.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { try { await reader.cancel(); } catch (e) { /* 이미 닫혔다 */ } throw new TooLong('body too long'); }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
