// 엑셀 파일(.xlsx)을 읽는다. 바깥 라이브러리 없이, 서버(Cloudflare Workers)와 시험(Node) 어디서나 돈다.
// 지난 대한통운 접수 파일에서 받는 분의 이름, 전화번호, 주소를 꺼내 단골 주소록을 채우는 데 쓴다.
//
// 엑셀 파일은 정해진 이름의 XML 글 몇 개를 zip 하나로 묶은 것이다(만드는 쪽은 xlsx.js).
// 여기서는 칸에 든 글과 숫자만 읽는다. 꾸밈, 수식, 그림은 보지 않는다.
// 남이 만든 파일을 읽는 곳이라, 깨졌거나 이상한 파일은 XlsxError 하나로 알리고 크기에 한도를 둔다.

export class XlsxError extends Error {}

const MAX_PART = 8 * 1024 * 1024; // 풀어낸 조각 하나의 크기 한도 (작게 눌러 둔 아주 큰 파일로 서버를 멈추게 하는 것을 막는다)
const MAX_SHEETS = 10;            // 읽는 시트 수
const MAX_ROWS = 20000;           // 시트 하나에서 읽는 줄 수
const MAX_COLS = 200;             // 한 줄에서 읽는 칸 수 (오픈마켓의 주문 파일은 칸이 70개를 넘기도 한다. 받는 분의 칸이 뒤쪽에 있어도 읽게. 12-14 다섯 번째 검증)

/* ---------- zip 풀기 ---------- */

const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

// zip 끝에 있는 차례표를 읽어 '조각 이름 → 자리'를 만든다
function entriesOf(b) {
  // 끝에서부터 차례표의 끝 표시(PK 05 06)를 찾는다
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) { end = i; break; }
  }
  if (end < 0) throw new XlsxError('zip이 아니에요');
  const count = u16(b, end + 10);
  let at = u32(b, end + 16);
  const out = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count && at + 46 <= b.length; n++) {
    if (u32(b, at) !== 0x02014b50) break;
    const nameLen = u16(b, at + 28);
    const name = dec.decode(b.subarray(at + 46, at + 46 + nameLen));
    out.set(name, { method: u16(b, at + 10), csize: u32(b, at + 20), usize: u32(b, at + 24), local: u32(b, at + 42) });
    at += 46 + nameLen + u16(b, at + 30) + u16(b, at + 32);
  }
  return out;
}

// 조각 하나를 글로 꺼낸다. 눌러 둔 조각(deflate)은 풀면서 크기를 세어 한도를 넘으면 멈춘다.
async function partOf(b, e) {
  if (!e) return '';
  if (e.usize > MAX_PART || e.csize > MAX_PART) throw new XlsxError('파일이 너무 커요');
  if (e.local + 30 > b.length || u32(b, e.local) !== 0x04034b50) throw new XlsxError('깨진 파일이에요');
  const start = e.local + 30 + u16(b, e.local + 26) + u16(b, e.local + 28);
  if (start + e.csize > b.length) throw new XlsxError('깨진 파일이에요');
  const data = b.subarray(start, start + e.csize);
  if (e.method === 0) return new TextDecoder().decode(data); // 누르지 않고 묶기만 한 조각
  if (e.method !== 8) throw new XlsxError('읽을 수 없는 방식으로 눌러 둔 파일이에요');
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PART) { try { await reader.cancel(); } catch (err) { /* 이미 닫혔다 */ } throw new XlsxError('파일이 너무 커요'); }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let pos = 0;
  for (const c of chunks) { all.set(c, pos); pos += c.byteLength; }
  return new TextDecoder().decode(all);
}

/* ---------- XML 글 읽기 ---------- */

// XML에 바꿔 적힌 글자(&amp; 같은 것)를 되돌린다
const unxml = (s) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, w) => {
  if (w === 'amp') return '&';
  if (w === 'lt') return '<';
  if (w === 'gt') return '>';
  if (w === 'quot') return '"';
  if (w === 'apos') return "'";
  const code = w[1] === 'x' ? parseInt(w.slice(2), 16) : parseInt(w.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

// 꼬리표의 속성 하나를 꺼낸다:  attr(' r="A1" t="s"', 't') → 's'
const attr = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs || '');
  return m ? m[1] : '';
};

// 꼬리표 name의 조각들을 앞에서부터 차례로 꺼낸다: [속성 글자, 안쪽 글자, 조각이 시작한 자리, 끝난 자리].
// 정규식으로 찾지 않고 자리를 찾아 간다. 닫는 꼬리표가 없는 꼬리표가 수만 번 되풀이된 깨진 파일을 정규식으로 읽으면
// 여는 꼬리표마다 끝까지 훑어서 읽는 시간이 크기의 제곱으로 는다 (12-14 검증에서 찾음). 닫는 꼬리표가 더 없으면 거기서 그만둔다.
function* tags(xml, name) {
  const open = `<${name}`, close = `</${name}>`;
  let at = 0;
  for (;;) {
    const s = xml.indexOf(open, at);
    if (s < 0) return;
    // 이름 바로 뒤가 빈칸이나 '>'나 '/'여야 그 꼬리표다 (<c 와 <col, <t 와 <tableParts 를 가린다)
    const next = xml.charCodeAt(s + open.length);
    if (!(next === 62 || next === 47 || next === 32 || next === 9 || next === 10 || next === 13)) { at = s + open.length; continue; }
    const gt = xml.indexOf('>', s);
    if (gt < 0) return;
    const attrs = xml.slice(s + open.length, gt);
    if (attrs.endsWith('/')) { yield [attrs.slice(0, -1), '', s, gt + 1]; at = gt + 1; continue; } // 안쪽이 없는 꼬리표
    const e = xml.indexOf(close, gt + 1);
    if (e < 0) return;
    yield [attrs, xml.slice(gt + 1, e), s, e + close.length];
    at = e + close.length;
  }
}

// 글 조각(<t>)들을 이어 붙인다. 한 칸의 글이 꾸밈 때문에 여러 조각으로 나뉘어 있을 수 있다. 읽는 소리 표기(rPh)는 뺀다.
function textOf(xml) {
  // 읽는 소리 표기의 조각을 들어낸다
  let plain = '', from = 0;
  for (const [, , start, end] of tags(xml, 'rPh')) { plain += xml.slice(from, start); from = end; }
  plain += xml.slice(from);
  let out = '';
  for (const [, inner] of tags(plain, 't')) out += unxml(inner);
  return out;
}

// 열 이름을 번호로: A → 0, Z → 25, AA → 26
function colIndex(ref) {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

// 시트 하나를 줄들의 배열로 바꾼다. 빈칸은 빈 글자로 채운다.
function rowsOf(xml, strings) {
  const rows = [];
  for (const [rowAttrs, rowInner] of tags(xml, 'row')) {
    // 줄 번호가 적혀 있으면 그 자리에, 없으면 다음 자리에 둔다
    const r = parseInt(attr(rowAttrs, 'r'), 10);
    const at = r > 0 ? r - 1 : rows.length;
    if (at >= MAX_ROWS) break;
    while (rows.length < at) rows.push([]);
    const cells = [];
    let next = 0;
    for (const [cellAttrs, inner] of tags(rowInner, 'c')) {
      const ref = attr(cellAttrs, 'r');
      const col = ref ? colIndex(ref) : next;
      next = col + 1;
      if (col < 0 || col >= MAX_COLS) continue;
      const kind = attr(cellAttrs, 't');
      const [first] = tags(inner, 'v'); // 칸의 값
      const v = first ? [null, first[1]] : null;
      let text = '';
      if (kind === 's') text = strings[parseInt(v ? v[1] : '', 10)] || ''; // 글자 모음의 번호
      else if (kind === 'inlineStr') text = textOf(inner);                // 칸에 바로 적힌 글
      else text = v ? unxml(v[1]) : '';                                    // 숫자, 수식의 결과
      while (cells.length < col) cells.push('');
      cells[col] = text;
    }
    rows[at] = cells;
  }
  return rows;
}

/* ---------- 파일 읽기 ---------- */

// 엑셀 파일의 바이트를 받아 시트마다 줄들의 배열로 돌려준다:  [ [ ['품목명', '받는분성명', …], … ], … ]
// 읽지 못하면 XlsxError를 던진다.
export async function readXlsx(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // 옛 엑셀(.xls)은 zip이 아니라서 읽지 못한다
  if (b.length < 30 || b[0] !== 0x50 || b[1] !== 0x4b) throw new XlsxError('엑셀 파일(.xlsx)이 아니에요');
  try {
    const entries = entriesOf(b);
    const names = [...entries.keys()].filter((n) => /^xl\/worksheets\/[^/]+\.xml$/i.test(n))
      .sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).slice(0, MAX_SHEETS);
    if (!names.length) throw new XlsxError('엑셀 파일(.xlsx)이 아니에요');
    // 글자 모음: 칸에는 번호만 적혀 있고 글은 여기에 모여 있다
    const strings = [];
    const sst = await partOf(b, entries.get('xl/sharedStrings.xml'));
    for (const [, inner] of tags(sst, 'si')) strings.push(textOf(inner));
    const sheets = [];
    for (const n of names) sheets.push(rowsOf(await partOf(b, entries.get(n)), strings));
    return sheets;
  } catch (e) {
    if (e instanceof XlsxError) throw e;
    throw new XlsxError('깨진 파일이에요'); // 풀다가 난 오류
  }
}
