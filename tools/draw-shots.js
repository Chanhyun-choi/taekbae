// 채점 묶음에 쓰는 지어낸 대화 화면 사진을 그린다 (tests/cases/shots/).
// 진짜 손님의 캡처는 저장소에 넣을 수 없어서, 메신저 대화처럼 보이는 화면을 브라우저로 그려 사진으로 찍는다.
// 사진 속 내용과 상황 파일(tests/cases/44-kakao-capture.json)의 정답은 서로 맞아야 한다. 한쪽을 바꾸면 다른 쪽도 바꾼다.
//
// 돌리는 법:  node tools/draw-shots.js
// Playwright와 크롬이 있어야 돈다(npm install로는 깔리지 않는다). 사진은 저장소에 들어 있으니 내용을 바꿀 때만 돌린다.

import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'cases', 'shots');

// 화면 하나: 맨 위에 대화 상대의 이름, 그 아래 말풍선들. [누가(c 손님, s 가게), 글, 시각]
const SHOTS = {
  '44-1.jpg': { name: '진주맘', day: '2026년 12월 14일 월요일', lines: [
    ['c', '사장님 안녕하세요 방송 보고 주문합니다', '오후 2:31'],
    ['c', '대하 2키로 부탁드려요', '오후 2:31'],
    ['s', '네 감사합니다 받으실 분 성함과 주소 불러 주세요', '오후 2:34'],
    ['c', '받는사람 구영자', '오후 2:36'],
  ] },
  '44-2.jpg': { name: '진주맘', day: '', lines: [
    ['c', '진주시 가나구 다라로 45 한솔빌라 202호', '오후 2:36'],
    ['c', '010-0000-0421 입니다', '오후 2:37'],
    ['s', '입금 확인했습니다. 감사합니다', '오후 2:52'],
    ['c', '네 감사합니다', '오후 2:53'],
  ] },
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const page = ({ name, day, lines }) => `<!doctype html><meta charset="utf-8"><body style="margin:0;font:16px/1.4 sans-serif;background:#bacee0;color:#111">
<div style="background:#a9bdce;padding:14px 16px;font-size:18px;font-weight:700">${esc(name)}</div>
${day ? `<p style="text-align:center;margin:12px 0"><span style="background:#9fb3c4;color:#fff;font-size:12px;border-radius:12px;padding:4px 12px">${esc(day)}</span></p>` : ''}
${lines.map(([who, text, time]) => {
    const mine = who === 's';
    const bubble = `<span style="display:inline-block;max-width:66%;padding:9px 12px;border-radius:14px;background:${mine ? '#fee500' : '#fff'};text-align:left">${esc(text)}</span>`;
    const clock = `<span style="font-size:11px;color:#556;margin:0 6px;vertical-align:bottom">${esc(time)}</span>`;
    return `<div style="margin:10px 12px;text-align:${mine ? 'right' : 'left'}">${mine ? clock + bubble : `<div style="font-size:13px;margin:0 0 4px 2px">${esc(name)}</div>${bubble}${clock}`}</div>`;
  }).join('\n')}
</body>`;

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
// 폰 화면 크기 (가로 390, 세로 844, 두 배로 찍어 780x1688점)
const tab = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })).newPage();
mkdirSync(OUT, { recursive: true });
for (const [file, shot] of Object.entries(SHOTS)) {
  await tab.setContent(page(shot));
  await tab.screenshot({ path: path.join(OUT, file), type: 'jpeg', quality: 80 });
  console.log('그림:', path.join('tests/cases/shots', file));
}
await browser.close();
