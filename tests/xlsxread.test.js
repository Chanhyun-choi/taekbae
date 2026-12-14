// 엑셀 읽기 시험. 지난 대한통운 파일에서 주소록을 채우는 데 쓰는 읽기다.
// 지킬 것: 우리가 내보낸 파일과 엑셀 프로그램이 저장한 모양(눌러 둔 조각, 여러 가지 칸 적는 법)을 모두 읽는다,
// 앞의 0이 지워진 전화번호를 되살릴 수 있게 숫자 칸을 그대로 준다, 깨졌거나 아주 큰 파일은 오류 하나로 알린다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readXlsx, XlsxError } from '../src/core/xlsxread.js';
import { exportXlsx, xlsxParts } from '../src/core/xlsx.js';
import { EXPORT_HEADERS } from '../src/core/rows.js';
import { zipDeflate } from './lib/zip.js';

const LINES = [
  ['갈치 2', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', 1],
  ['대하 1 & 꽃게 <3>', '이 "순자"', '010-0000-0302', '경기도 가나시 다라구 마바로 123번길 45  사아아파트 101동', 2],
];
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
// 시트 글 하나만 든 엑셀을 눌러서 만든다 (글자 모음은 필요할 때만)
const sheetFile = (sheetData, sst) => zipDeflate({
  'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet ${NS}><sheetData>${sheetData}</sheetData></worksheet>`,
  ...(sst ? { 'xl/sharedStrings.xml': `<?xml version="1.0"?><sst ${NS}>${sst}</sst>` } : {}),
});
const fails = (bytes) => assert.rejects(() => readXlsx(bytes), XlsxError);

test('우리가 내보낸 대한통운 파일을 그대로 읽는다', async () => {
  const sheets = await readXlsx(exportXlsx(EXPORT_HEADERS, LINES, Date.UTC(2026, 11, 1)));
  assert.equal(sheets.length, 1);
  assert.deepEqual(sheets[0][0], EXPORT_HEADERS);
  // 박스수량은 숫자 칸이라 글자 '1'로 읽힌다. 전화번호는 글자 칸이라 앞의 0이 남아 있다.
  assert.deepEqual(sheets[0][1], ['갈치 2', '김영희', '010-0000-0201', '서울시 가나구 다라로 12 301호', '1']);
  assert.deepEqual(sheets[0][2], ['대하 1 & 꽃게 <3>', '이 "순자"', '010-0000-0302', '경기도 가나시 다라구 마바로 123번길 45  사아아파트 101동', '2']);
});

test('엑셀 프로그램처럼 조각을 눌러 둔 파일도 읽는다', async () => {
  const sheets = await readXlsx(zipDeflate(xlsxParts({ sheetName: '택배접수', rows: [EXPORT_HEADERS, ...LINES] })));
  assert.deepEqual(sheets[0][0], EXPORT_HEADERS);
  assert.equal(sheets[0][2][3], LINES[1][3]);
});

test('칸을 적는 여러 방법을 읽는다: 글자 모음, 칸에 바로 적은 글, 숫자, 꾸밈으로 나뉜 글, 빈 줄과 빈칸', async () => {
  const sheets = await readXlsx(sheetFile(
    // 1줄: 글자 모음의 번호. 2줄: 빈 줄. 3줄: 바로 적은 글과 숫자로 저장된 전화번호. 5줄: 자리가 안 적힌 칸들.
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
    + '<row r="2"/>'
    + '<row r="3"><c r="A3" t="inlineStr"><is><t>바로 적은 글</t></is></c><c r="B3"><v>1000000301</v></c><c r="C3" t="str"><v>수식의 결과 &amp; 글</v></c><c r="D3"/></row>'
    + '<row r="5"><c><v>7</v></c><c t="s"><v>2</v></c></row>',
    '<si><t>첫 칸</t></si>'
    // 꾸밈 때문에 여러 조각으로 나뉜 글. 읽는 소리 표기(rPh)는 글이 아니다.
    + '<si><r><rPr><b/></rPr><t>굵은 </t></r><r><t xml:space="preserve">글 &#44032;&#x1F600;</t></r><rPh sb="0" eb="1"><t>소리</t></rPh></si>'
    + '<si><t/></si>',
  ));
  assert.deepEqual(sheets[0], [
    ['첫 칸', '', '굵은 글 가\u{1F600}'],
    [],
    ['바로 적은 글', '1000000301', '수식의 결과 & 글', ''],
    [],
    ['7', ''],
  ]);
});

test('시트가 여러 장이면 차례대로 모두 읽는다', async () => {
  const one = (text) => `<?xml version="1.0"?><worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`;
  const sheets = await readXlsx(zipDeflate({ 'xl/worksheets/sheet10.xml': one('열째'), 'xl/worksheets/sheet2.xml': one('둘째'), 'xl/worksheets/sheet1.xml': one('첫째') }));
  assert.deepEqual(sheets.map((s) => s[0][0]), ['첫째', '둘째', '열째']);
});

test('엑셀이 아닌 파일과 깨진 파일은 오류 하나로 알린다', async () => {
  await fails(new TextEncoder().encode('이름,전화,주소\n김영희,010-0000-0201,서울시 가나구'));                 // 글 파일
  await fails(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Uint8Array(600)]));   // 옛 엑셀(.xls)
  await fails(new Uint8Array(0));
  await fails(zipDeflate({ 'word/document.xml': '<w:document/>' }));                                        // zip이지만 엑셀이 아님
  const good = exportXlsx(EXPORT_HEADERS, LINES, 0);
  await fails(good.subarray(0, good.length - 40));                                                          // 끝이 잘린 파일
  // 눌러 둔 내용이 깨진 파일
  const broken = sheetFile('<row r="1"><c r="A1" t="inlineStr"><is><t>글</t></is></c></row>');
  broken.fill(0xff, 60, 90);
  await fails(broken);
});

test('작게 눌러 둔 아주 큰 파일은 풀다가 멈춘다', async () => {
  const huge = `<?xml version="1.0"?><worksheet ${NS}><sheetData>${' '.repeat(9 * 1024 * 1024)}</sheetData></worksheet>`;
  // 크기를 바르게 적은 파일: 풀기 전에 거른다
  const honest = zipDeflate({ 'xl/worksheets/sheet1.xml': huge });
  assert.ok(honest.length < 100 * 1024, '올리는 크기는 작다');
  await fails(honest);
  // 크기를 작게 속여 적은 파일: 풀면서 세어 거른다
  await fails(zipDeflate({ 'xl/worksheets/sheet1.xml': huge }, { lieSize: 100 }));
});

test('닫는 꼬리표가 없는 꼬리표가 되풀이된 깨진 파일도 읽는 시간이 크기에 비례한다 (12-14 검증)', async () => {
  // 정규식으로 찾던 때는 여는 꼬리표마다 끝까지 훑어서 크기가 4배면 시간이 16배쯤 걸렸다 (200KB에 3초, 조각 한도 8MB면 몇 시간)
  const cases = {
    si: (n) => sheetFile('<row r="1"><c r="A1"><v>1</v></c></row>', '<si>'.repeat(n)),
    row: (n) => sheetFile('<row>'.repeat(n)),
    c: (n) => sheetFile(`<row r="1">${'<c>'.repeat(n)}</row>`),
    v: (n) => sheetFile(`<row r="1"><c r="A1">${'<v>'.repeat(n)}</c></row>`),
    t: (n) => sheetFile('<row r="1"><c r="A1" t="s"><v>0</v></c></row>', `<si>${'<t>'.repeat(n)}</si>`),
    rPh: (n) => sheetFile('<row r="1"><c r="A1" t="s"><v>0</v></c></row>', `<si>${'<rPh>'.repeat(n)}</si>`),
  };
  for (const [name, make] of Object.entries(cases)) {
    const file = make(100000); // 풀면 300~500KB
    const t = performance.now();
    await readXlsx(file).catch(() => {});
    const ms = performance.now() - t;
    assert.ok(ms < 1500, `<${name}>를 10만 번 되풀이한 파일(올리는 크기 ${file.length}B)을 읽는 데 ${Math.round(ms)}ms 걸렸다`);
  }
  // 멀쩡한 칸 뒤에 깨진 꼬리표가 와도 앞의 칸은 읽는다
  const rows = (await readXlsx(sheetFile('<row r="1"><c r="A1" t="inlineStr"><is><t>갈치</t></is></c></row><row r="2"><c r="A2"><v>3')))[0];
  assert.deepEqual(rows, [['갈치']]);
});

test('이름이 비슷한 다른 꼬리표를 칸이나 글로 잘못 읽지 않는다', async () => {
  // <cols>와 <col>은 칸(<c>)이 아니고, <tableParts>는 글(<t>)이 아니다. 안쪽이 없는 줄과 칸(<row/>, <c/>)은 빈 것으로 읽는다.
  const data = '<row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve"> 갈치 </t><rPh><t>갈치</t></rPh></is></c><c r="B1"/><c r="C1"><v>7</v></c></row><row r="2"/><row r="3"><c r="A3" t="s"><v>0</v></c></row>';
  const file = zipDeflate({
    'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet ${NS}><cols><col min="1" max="1" width="9"/></cols><sheetData>${data}</sheetData><tableParts count="0"/></worksheet>`,
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst ${NS}><si><t>대하</t></si></sst>`,
  });
  assert.deepEqual((await readXlsx(file))[0], [[' 갈치 ', '', '7'], [], ['대하']]);
});

test('칸이 많은 주문 파일도 뒤쪽 칸까지 읽는다 (오픈마켓 파일은 칸이 70개를 넘기도 한다. 12-14 다섯 번째 검증)', async () => {
  // 1줄의 100번째 칸(CV1)에 받는 분 주소 제목, 2줄의 같은 자리에 주소
  const sheets = await readXlsx(sheetFile(
    '<row r="1"><c r="A1" t="inlineStr"><is><t>수취인명</t></is></c><c r="CV1" t="inlineStr"><is><t>수취인 주소</t></is></c></row>'
    + '<row r="2"><c r="A2" t="inlineStr"><is><t>김영희</t></is></c><c r="CV2" t="inlineStr"><is><t>서울시 가나구 다라로 12</t></is></c></row>',
  ));
  assert.equal(sheets[0][0][99], '수취인 주소');
  assert.equal(sheets[0][1][99], '서울시 가나구 다라로 12');
  assert.equal(sheets[0][0].length, 100);
});
