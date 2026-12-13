// 시험에서 쓰는 zip 만들기: 조각들을 눌러서(deflate) 묶는다.
// 엑셀 프로그램이 저장한 파일은 조각을 눌러 두므로, 읽는 쪽(xlsxread.js)의 푸는 길을 시험하려면 이런 파일이 필요하다.
// (우리가 내보내는 파일은 누르지 않고 묶기만 한다. src/core/xlsx.js의 zipStore)

import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../src/core/xlsx.js';

//   parts     { 조각 이름: 글 또는 바이트 }
//   lieSize   차례표에 적을 '풀어낸 크기'. 크기를 속인 파일을 만들 때만 준다.
export function zipDeflate(parts, { lieSize } = {}) {
  const enc = new TextEncoder();
  const body = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const raw = typeof content === 'string' ? enc.encode(content) : content;
    const data = deflateRawSync(raw);
    const nameB = enc.encode(name);
    const usize = lieSize == null ? raw.length : lieSize;
    // 조각 앞의 머리글
    const local = new Uint8Array(30 + nameB.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 8, true);
    lv.setUint32(14, crc32(raw), true); lv.setUint32(18, data.length, true); lv.setUint32(22, usize, true);
    lv.setUint16(26, nameB.length, true); local.set(nameB, 30);
    // 끝에 모아 적는 차례표의 한 줄
    const cen = new Uint8Array(46 + nameB.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(10, 8, true);
    cv.setUint32(16, crc32(raw), true); cv.setUint32(20, data.length, true); cv.setUint32(24, usize, true);
    cv.setUint16(28, nameB.length, true); cv.setUint32(42, offset, true); cen.set(nameB, 46);
    body.push(local, data);
    central.push(cen);
    offset += local.length + data.length;
  }
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true);
  ev.setUint32(12, central.reduce((n, c) => n + c.length, 0), true); ev.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...body, ...central, end]));
}
