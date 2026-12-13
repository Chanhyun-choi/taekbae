// 엑셀 파일(.xlsx)을 만든다. 바깥 라이브러리 없이, 서버(Cloudflare Workers)와 시험(Node) 어디서나 돈다.
//
// 엑셀 파일은 정해진 이름의 XML 글 몇 개를 zip 하나로 묶은 것이다.
// 여기서는 대한통운 접수 파일에 필요한 것만 만든다: 시트 한 장, 글자 칸과 숫자 칸, 열 너비.
// 양식은 지금 판(exportExcel)과 같다. 전화번호는 숫자가 아니라 글자로 넣어야 앞의 0이 지워지지 않는다.
//
// 글자는 엑셀이 저장할 때와 같은 방식(글자 모음 sharedStrings)으로 넣는다. 엑셀로 저장한 파일을 읽는 프로그램이면 읽을 수 있다.
// zip은 압축하지 않고 묶기만 한다(파일이 작아서 압축할 까닭이 없고, 어느 프로그램이나 읽는다).

/* ---------- XML 글 만들기 ---------- */

// XML에 넣을 수 없는 글자(제어 문자)를 빼고, 꺾쇠와 따옴표를 바꾼다.
// 손님 문자에 섞여 온 이상한 글자 하나 때문에 엑셀이 파일을 못 여는 일을 막는다.
export function xmlText(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// 열 번호(0부터)를 엑셀의 열 이름으로: 0 → A, 25 → Z, 26 → AA
export function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';

// 표 하나를 엑셀 파일의 조각들(이름 → XML 글)로 만든다.
//   sheetName  시트 이름
//   rows       줄들의 배열. 칸의 값이 숫자면 숫자 칸, 그 밖에는 글자 칸이 된다.
//   widths     열 너비(글자 수 어림). 없으면 엑셀 기본 너비.
export function xlsxParts({ sheetName = 'Sheet1', rows = [], widths = [] }) {
  // 글자는 한곳에 모아 두고 칸에는 번호만 적는다 (엑셀의 방식)
  const strings = [];
  const index = new Map();
  let uses = 0;
  const sst = (text) => {
    uses += 1;
    if (!index.has(text)) { index.set(text, strings.length); strings.push(text); }
    return index.get(text);
  };
  const sheetRows = rows.map((row, r) => {
    const cells = row.map((v, c) => {
      const ref = `${colName(c)}${r + 1}`;
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
      const text = String(v == null ? '' : v).slice(0, 32767); // 엑셀 한 칸에 들어가는 글자 수의 끝
      if (text === '') return '';                              // 빈칸은 적지 않는다
      return `<c r="${ref}" t="s"><v>${sst(text)}</v></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  const cols = widths.length
    ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Number(w) || 10}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const lastCol = colName(Math.max(1, ...rows.map((r) => r.length)) - 1);
  const dim = `A1:${lastCol}${Math.max(1, rows.length)}`;

  return {
    // 이 묶음 안에 어떤 종류의 조각이 들어 있는지
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
      + '</Types>',
    // 어디서부터 읽는지 (통합 문서의 자리)
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${NS_PKG}">`
      + `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>`
      + '</Relationships>',
    // 통합 문서: 시트 이름과 순서
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`
      + `<sheets><sheet name="${xmlText(sheetName).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets>`
      + '</workbook>',
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${NS_PKG}">`
      + `<Relationship Id="rId1" Type="${NS_REL}/worksheet" Target="worksheets/sheet1.xml"/>`
      + `<Relationship Id="rId2" Type="${NS_REL}/styles" Target="styles.xml"/>`
      + `<Relationship Id="rId3" Type="${NS_REL}/sharedStrings" Target="sharedStrings.xml"/>`
      + '</Relationships>',
    // 시트: 칸의 값
    'xl/worksheets/sheet1.xml': `${XML_HEAD}<worksheet xmlns="${NS_MAIN}">`
      + `<dimension ref="${dim}"/>${cols}<sheetData>${sheetRows}</sheetData>`
      + '</worksheet>',
    // 꾸밈: 기본 글꼴 하나뿐이다. 엑셀이 열 때 이 조각을 찾아서 넣어 둔다.
    'xl/styles.xml': `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">`
      + '<fonts count="1"><font><sz val="11"/><name val="맑은 고딕"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '</styleSheet>',
    // 글자 모음. 앞뒤 빈칸이 지워지지 않게 space="preserve"를 붙인다.
    'xl/sharedStrings.xml': `${XML_HEAD}<sst xmlns="${NS_MAIN}" count="${uses}" uniqueCount="${strings.length}">`
      + strings.map((s) => `<si><t xml:space="preserve">${xmlText(s)}</t></si>`).join('')
      + '</sst>',
  };
}

/* ---------- zip으로 묶기 ---------- */

// 파일이 깨지지 않았는지 확인하는 값(CRC-32)을 계산하는 표
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// 조각들(이름 → 글)을 압축 없이 zip 하나로 묶는다. 조각의 이름은 영문과 숫자만 쓴다.
//   when  파일에 적을 시각(밀리초). 같은 내용이면 같은 파일이 나오게 밖에서 받는다.
export function zipStore(parts, when = 0) {
  const enc = new TextEncoder();
  // zip에 적는 날짜와 시각 (한국 시각으로 적는다. 1980년보다 앞이면 1980-01-01)
  const d = new Date(when + 9 * 3600 * 1000);
  const year = Math.max(1980, d.getUTCFullYear());
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  const dosDate = ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();

  const files = Object.entries(parts).map(([name, text]) => {
    const data = typeof text === 'string' ? enc.encode(text) : text;
    return { name: enc.encode(name), data, crc: crc32(data), offset: 0 };
  });
  const size = files.reduce((n, f) => n + 30 + f.name.length + f.data.length + 46 + f.name.length, 22);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let p = 0;
  const u16 = (v) => { view.setUint16(p, v, true); p += 2; };
  const u32 = (v) => { view.setUint32(p, v >>> 0, true); p += 4; };
  const put = (bytes) => { out.set(bytes, p); p += bytes.length; };

  // 1. 파일마다 머리글과 내용
  for (const f of files) {
    f.offset = p;
    u32(0x04034b50); u16(20); u16(0); u16(0); // 서명, 필요한 판, 특별한 표시 없음, 압축 안 함
    u16(dosTime); u16(dosDate);
    u32(f.crc); u32(f.data.length); u32(f.data.length);
    u16(f.name.length); u16(0);
    put(f.name); put(f.data);
  }
  // 2. 차례표 (어느 파일이 어디에 있는지)
  const dirStart = p;
  for (const f of files) {
    u32(0x02014b50); u16(20); u16(20); u16(0); u16(0);
    u16(dosTime); u16(dosDate);
    u32(f.crc); u32(f.data.length); u32(f.data.length);
    u16(f.name.length); u16(0); u16(0); u16(0); u16(0); u32(0);
    u32(f.offset);
    put(f.name);
  }
  // 3. 맺음 (차례표의 자리와 크기)
  const dirSize = p - dirStart;
  u32(0x06054b50); u16(0); u16(0); u16(files.length); u16(files.length);
  u32(dirSize); u32(dirStart); u16(0);
  return out;
}

/* ---------- 대한통운 접수 파일 ---------- */

// 열 너비는 지금 판과 같다 (품목, 이름, 전화번호, 주소, 박스수량)
export const EXPORT_WIDTHS = [32, 12, 16, 60, 9];
export const EXPORT_SHEET = '택배접수';
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// 파일 이름: 대한통운_20261214.xlsx (같은 날 두 번째 마감부터는 _2, _3이 붙는다)
export const exportFileName = (day, nth = 1) => `대한통운_${String(day).replace(/-/g, '')}${nth > 1 ? `_${nth}` : ''}.xlsx`;

// 머리글과 줄들을 받아 대한통운 접수용 엑셀 파일(바이트)을 만든다
//   headers  머리글 한 줄
//   lines    주문 줄들. 한 줄은 [품목, 이름, 전화번호, 주소, 박스수량]
//   when     파일에 적을 시각(밀리초)
export function exportXlsx(headers, lines, when = 0) {
  return zipStore(xlsxParts({ sheetName: EXPORT_SHEET, rows: [headers, ...lines], widths: EXPORT_WIDTHS }), when);
}
