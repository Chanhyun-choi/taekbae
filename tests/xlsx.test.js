// 엑셀 만들기 시험: 만든 파일을 다시 풀어 칸을 하나씩 견준다.
// 지금 판과 같은 양식인지(머리글, 시트 이름, 전화번호는 글자, 박스수량은 숫자), 이상한 글자가 섞여도 파일이 깨지지 않는지 본다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { xlsxParts, zipStore, crc32, xmlText, colName, exportXlsx, exportFileName, EXPORT_SHEET } from '../src/core/xlsx.js';
import { EXPORT_HEADERS, exportLine, newRow } from '../src/core/rows.js';

// 시험용 zip 풀기. 만드는 코드와 따로 적었다. 차례표를 따라가며 조각을 꺼내고, 크기와 확인 값(CRC)이 맞는지 본다.
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, '맺음 서명');
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  assert.equal(p + view.getUint32(end + 12, true), end, '차례표가 맺음 바로 앞에서 끝난다');
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(p, true), 0x02014b50, '차례표 서명');
    assert.equal(view.getUint16(p + 10, true), 0, '압축 안 함');
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const offset = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    // 차례표가 가리키는 자리의 머리글이 같은 내용을 말하는지
    assert.equal(view.getUint32(offset, true), 0x04034b50, `${name}: 파일 서명`);
    assert.equal(view.getUint32(offset + 14, true), crc, `${name}: 확인 값`);
    assert.equal(view.getUint32(offset + 18, true), size, `${name}: 크기`);
    assert.equal(view.getUint16(offset + 26, true), nameLen, `${name}: 이름 길이`);
    const start = offset + 30 + nameLen + view.getUint16(offset + 28, true);
    const data = bytes.subarray(start, start + size);
    assert.equal(crc32(data), crc, `${name}: 내용의 확인 값이 맞는다`);
    out[name] = dec.decode(data);
    p += 46 + nameLen + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  assert.equal(p, end, '차례표를 끝까지 읽었다');
  return out;
}

// 시험용 엑셀 읽기: 시트의 칸을 [[값…]…]으로 되돌린다. 글자 칸은 글자 모음에서 찾아온다.
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function readSheet(parts) {
  const strings = [...parts['xl/sharedStrings.xml'].matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map((m) => unxml(m[1]));
  const rows = [];
  for (const row of parts['xl/worksheets/sheet1.xml'].matchAll(/<row r="(\d+)">([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const c of row[2].matchAll(/<c r="([A-Z]+)(\d+)"( t="s")?><v>([^<]*)<\/v><\/c>/g)) {
      assert.equal(c[2], row[1], '칸의 줄 번호가 줄과 같다');
      const col = c[1].charCodeAt(0) - 65;
      cells[col] = c[3] ? { text: strings[Number(c[4])] } : { number: Number(c[4]) };
    }
    rows[Number(row[1]) - 1] = cells;
  }
  return rows;
}

test('확인 값(CRC-32)이 표준과 같다', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('열 이름', () => {
  assert.deepEqual([0, 1, 25, 26, 27, 701, 702].map(colName), ['A', 'B', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
});

test('XML에 넣을 수 없는 글자를 빼고, 꺾쇠와 따옴표를 바꾼다', () => {
  assert.equal(xmlText('가<b>&"나\'다'), '가&lt;b&gt;&amp;&quot;나\'다');
  assert.equal(xmlText('가\u0000나\u0008다\u000B라\u001F마￿바'), '가나다라마바');
  assert.equal(xmlText('줄\n바꿈\t탭'), '줄\n바꿈\t탭', '줄바꿈과 탭은 넣을 수 있는 글자다');
  assert.equal(xmlText(null), '');
});

test('대한통운 파일: 머리글, 시트 이름, 칸의 값과 종류가 지금 판과 같다', () => {
  const rows = [
    newRow({ items: '갈치 3(토막)', name: '김영희', phone: '01000000001', address: '서울시 가나구 다라로 12  301호', boxes: 2 }),
    newRow({ items: '전복 1', name: '박철수', phone: '010-0000-0002', address: '부산시 마바구\n사아로 7', boxes: 1 }),
  ];
  const bytes = exportXlsx(EXPORT_HEADERS, rows.map(exportLine), Date.parse('2026-12-14T17:00:00+09:00'));
  const parts = unzip(bytes);
  assert.deepEqual(Object.keys(parts).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
  assert.match(parts['xl/workbook.xml'], new RegExp(`<sheet name="${EXPORT_SHEET}" `));
  assert.equal(EXPORT_SHEET, '택배접수');
  const sheet = readSheet(parts);
  assert.deepEqual(sheet[0].map((c) => c.text), ['품목명', '받는분성명', '받는분전화번호', '받는분주소(전체, 분할)', '박스수량']);
  // 전화번호는 글자 칸이어야 앞의 0이 남는다. 주소의 줄바꿈과 겹친 빈칸은 한 칸이 된다. 박스수량은 숫자 칸이다.
  assert.deepEqual(sheet[1], [{ text: '갈치 3(토막)' }, { text: '김영희' }, { text: '010-0000-0001' }, { text: '서울시 가나구 다라로 12 301호' }, { number: 2 }]);
  assert.deepEqual(sheet[2], [{ text: '전복 1' }, { text: '박철수' }, { text: '010-0000-0002' }, { text: '부산시 마바구 사아로 7' }, { number: 1 }]);
  assert.equal(sheet.length, 3);
  // 열 너비도 지금 판과 같다
  assert.match(parts['xl/worksheets/sheet1.xml'], /<col min="1" max="1" width="32" customWidth="1"\/>.*<col min="4" max="4" width="60" customWidth="1"\/><col min="5" max="5" width="9" customWidth="1"\/>/);
  assert.match(parts['xl/worksheets/sheet1.xml'], /<dimension ref="A1:E3"\/>/);
});

test('손님 글에 이상한 글자가 섞여도 파일이 깨지지 않고, 글자가 그대로 돌아온다', () => {
  const odd = ['=1+1', '<갈치> & "전복"', '  앞뒤 빈칸  ', '이모지 🐟 한 마리', '제어\u0001글자', '0101234'];
  const parts = unzip(zipStore(xlsxParts({ sheetName: '택배접수', rows: [odd, ['같은 글', '같은 글', '', 3.5, 0]] })));
  const sheet = readSheet(parts);
  assert.deepEqual(sheet[0].map((c) => c.text), ['=1+1', '<갈치> & "전복"', '  앞뒤 빈칸  ', '이모지 🐟 한 마리', '제어글자', '0101234']);
  // 수식처럼 생긴 글도 글자 칸으로 들어간다 (엑셀이 계산하지 않는다)
  assert.match(parts['xl/worksheets/sheet1.xml'], /<c r="A1" t="s">/);
  // 같은 글은 글자 모음에 한 번만 들어가고, 빈칸은 칸을 만들지 않는다
  assert.deepEqual(sheet[1], [{ text: '같은 글' }, { text: '같은 글' }, , { number: 3.5 }, { number: 0 }]);
  assert.match(parts['xl/sharedStrings.xml'], /count="8" uniqueCount="7"/);
  // 글 어디에도 날것의 제어 글자가 없다
  for (const text of Object.values(parts)) assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text), false);
});

test('주문이 한 건도 없어도 머리글만 든 파일이 된다', () => {
  const sheet = readSheet(unzip(exportXlsx(EXPORT_HEADERS, [])));
  assert.equal(sheet.length, 1);
  assert.equal(sheet[0].length, 5);
});

test('같은 내용과 같은 시각이면 같은 파일이 나온다', () => {
  const a = exportXlsx(EXPORT_HEADERS, [['전복 1', '김영희', '010-0000-0001', '서울시 가나구 다라로 12', 1]], 1000);
  const b = exportXlsx(EXPORT_HEADERS, [['전복 1', '김영희', '010-0000-0001', '서울시 가나구 다라로 12', 1]], 1000);
  assert.deepEqual(a, b);
});

test('파일 이름', () => {
  assert.equal(exportFileName('2026-12-14'), '대한통운_20261214.xlsx');
  assert.equal(exportFileName('2026-12-14', 1), '대한통운_20261214.xlsx');
  assert.equal(exportFileName('2026-12-14', 2), '대한통운_20261214_2.xlsx');
});
