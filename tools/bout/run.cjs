// 지금 판과 새 판 겨루기 (끝 기준: 같은 문자 묶음에서 지금 판보다 사람 손이 덜 간다).
// 지어낸 하루치 문자(scenario.json)를 두 판에 똑같이 넣고, 같은 가짜 AI 답을 주고,
// PC 크롬에서 첫 엑셀까지 사람이 누른 횟수와 글을 적은 칸 수를 센다. 두 판의 엑셀이 같은지도 본다.
//
//   npm run bout            두 판 모두
//   npm run bout -- new     새 판만 (지금 판 사본을 받지 않는다)
//
// 필요한 것: npm install, Playwright, 크롬(/usr/bin/google-chrome. 다른 곳이면 CHROME 환경 값으로 알려 준다).
// 하는 일: 임시 폴더에 gh-pages 가지를 읽기만 해서 풀고(가지는 건드리지 않는다), 가짜 AI를 끼운 새 판 서버를 127.0.0.1에만 띄운다.
//          끝나면 서버를 끈다. 진짜 AI와 통신 업체에는 닿지 않는다. 자료는 모두 지어낸 손님이다.
// 세지 않는 것: 지금 판에서 폰의 문자를 백업 파일로 만들어 PC로 옮기는 손, 새 판의 준비(가게 만들기와 기기 로그인), 손님에게 연락하는 일.
const { spawn, execSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const scenario = require('./scenario.json');
const ONLY_NEW = process.argv[2] === 'new';
const PORT = 8788;
const BASE = `http://127.0.0.1:${PORT}`;

// 사람 손을 세는 도우미: 누른 횟수, 글을 적은 칸 수, 적은 글자 수, 파일을 고른 횟수
const counter = (page) => {
  const c = { clicks: 0, fields: 0, chars: 0, files: 0, log: [] };
  return {
    c,
    click: async (loc, what) => { c.clicks += 1; c.log.push(`누름  ${what}`); await (typeof loc === 'string' ? page.click(loc) : loc.click()); },
    fill: async (loc, text, what) => { c.fields += 1; c.chars += text.length; c.log.push(`적음  ${what}`); await (typeof loc === 'string' ? page.fill(loc, text) : loc.fill(text)); },
    file: (what) => { c.files += 1; c.log.push(`파일  ${what}`); },
  };
};
// 내려받은 엑셀의 줄들을 읽는다 (새 판의 엑셀 읽기 코드를 빌려 쓴다)
const sheetOf = async (file) => {
  const { readXlsx } = await import(pathToFileURL(path.join(ROOT, 'src/core/xlsxread.js')).href);
  const sheets = await readXlsx(fs.readFileSync(file));
  return sheets[0].map((r) => r.map((v) => String(v)));
};
// 다가오는 목요일의 한국 날짜 (entry.js의 가짜 AI와 같은 날)
const thursday = () => { const d = new Date(Date.now() + 9 * 3600000); do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== 4); return d.toISOString().slice(0, 10); };

(async () => {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { console.error('Playwright가 없어요. 화면 시험을 돌릴 수 있는 곳에서 돌려 주세요.'); process.exit(1); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taekbae-bout-'));
  const outDir = path.join(tmp, 'out');
  let server = null;
  // 띄운 서버를 끈다 (wrangler와 그 아래의 workerd까지 한 묶음으로)
  const stop = () => { if (server && server.pid) { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* 이미 꺼짐 */ } server = null; } };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stop(); process.exit(1); });

  try {
    // 지금 판: gh-pages 가지를 읽기만 해서 임시 폴더에 푼다
    const oldDir = path.join(tmp, 'old');
    if (!ONLY_NEW) {
      fs.mkdirSync(oldDir);
      execSync('git fetch -q --depth=1 origin gh-pages', { cwd: ROOT, stdio: 'inherit' });
      execSync(`git archive FETCH_HEAD | tar -x -C "${oldDir}"`, { cwd: ROOT, stdio: 'inherit', shell: '/bin/bash' });
    }

    // 새 판: 가짜 AI를 끼운 들머리로 이 컴퓨터에만 띄운다. 설정과 비밀 값은 임시 폴더에 만든다 (한 번 쓰고 버리는 값이다).
    const adminToken = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(path.join(tmp, '.dev.vars'), `ADMIN_TOKEN=${adminToken}\nSECRET_KEY=${crypto.randomBytes(32).toString('hex')}\n`);
    fs.writeFileSync(path.join(tmp, 'wrangler.jsonc'), JSON.stringify({
      name: 'taekbae-bout',
      main: path.join(__dirname, 'entry.js'),
      compatibility_date: '2026-12-01',
      assets: { directory: path.join(ROOT, 'public') },
      d1_databases: [{ binding: 'DB', database_name: 'taekbae-bout', database_id: '00000000-0000-0000-0000-000000000000' }],
      r2_buckets: [{ binding: 'MEDIA', bucket_name: 'taekbae-bout-media' }],
    }, null, 1));
    server = spawn(path.join(ROOT, 'node_modules/.bin/wrangler'), ['dev', '--config', path.join(tmp, 'wrangler.jsonc'), '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', path.join(tmp, 'state')],
      { cwd: tmp, detached: true, stdio: ['ignore', fs.openSync(path.join(tmp, 'server.log'), 'w'), fs.openSync(path.join(tmp, 'server.log'), 'a')], env: { ...process.env, CI: '1' } });
    let up = false;
    for (let i = 0; i < 90 && !up; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try { up = (await fetch(`${BASE}/admin`)).status === 200; } catch { /* 아직 안 떴다 */ }
    }
    if (!up) throw new Error(`새 판 서버가 뜨지 않았어요. 기록: ${path.join(tmp, 'server.log')}`);

    const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'], env: { ...process.env, LANG: 'C.UTF-8' } });
    const common = { browser, scenario, outDir, counter, sheetOf, thursday };
    const results = [];
    if (!ONLY_NEW) {
      const { measureOld } = require('./old.cjs');
      for (const mode of ['min', 'careful']) results.push(await measureOld({ ...common, oldDir, mode }));
    }
    const { measureNew } = require('./new.cjs');
    for (const [mode, seen] of [['strict', true], ['strict', false], ['loose', true], ['loose', false]]) results.push(await measureNew({ ...common, base: BASE, adminToken, mode, seen }));
    await browser.close();

    // 결과: 판마다 누른 횟수(파일 고르기 포함)와 적은 칸, 그리고 엑셀이 첫 결과와 같은지
    const first = JSON.stringify(results[0].sheet);
    console.log('\n누른 횟수(파일 고르기 포함) / 적은 칸 / 엑셀');
    for (const r of results) {
      const same = JSON.stringify(r.sheet) === first;
      console.log(`${String(r.count.clicks + r.count.files).padStart(3)}번 / ${r.count.fields}칸 / ${r.file} ${r.sheet.length - 1}건${same ? '' : ' (첫 결과와 다름)'}  ${r.name}`);
    }
    for (const r of results) {
      console.log(`\n${r.name}`);
      console.log(r.count.log.map((l, i) => `${String(i + 1).padStart(3)}. ${l}`).join('\n'));
      if (r.errors.length) console.log('화면 오류:', r.errors.join(' | '));
      if (r.bad.length) console.log('400번대 이상 응답:', r.bad.join(' | '));
    }
    const allSame = results.every((r) => JSON.stringify(r.sheet) === first);
    console.log(`\n엑셀: ${allSame ? '모두 줄과 순서까지 같음' : '서로 다른 것이 있음'}. 찍은 화면과 받은 파일: ${outDir}`);
    stop();
    process.exit(allSame && results.every((r) => !r.errors.length && !r.bad.length) ? 0 : 1);
  } catch (e) {
    console.error('멈춤:', e);
    stop();
    process.exit(1);
  }
})();
