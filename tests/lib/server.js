// 서버 시험용 장치.
// 로컬 DB(D1)와 사진 보관소(R2)를 띄우고, 서버 코드의 fetch를 직접 불러 본다. 진짜 Cloudflare에는 닿지 않는다.
// 밖으로 나가는 요청(통신 업체 API)은 전부 가짜가 받는다. 키와 비밀 값은 시험을 돌릴 때마다 새로 지어낸다.
//
// wrangler(로컬 실행 도구)는 npm install을 해야 생긴다. 없으면 startServer가 null을 돌려주고 시험은 건너뛴다.

import { createHmac, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ORIGIN = 'https://taekbae.test';

// 시험의 시계를 '오늘 오후 1시 30분(한국 시각)'에서 시작하게 맞춘다.
// 진짜 시각 그대로 돌리면 자정 가까이에서는 문자가 어제와 오늘로 갈리고, 매시 0~9분에는 예약 실행이 지우기까지 같이 돌아서
// 돌리는 때에 따라 결과가 달라진다. 서버 코드와 시험은 모두 Date.now()로 시각을 읽으므로 여기 한 곳만 바꾸면 된다.
const realNow = Date.now.bind(Date);
const KST = 9 * 3600 * 1000;
const startedAt = realNow();
const base = Math.floor((startedAt + KST) / 86400000) * 86400000 - KST + (13 * 60 + 30) * 60000;
Date.now = () => base + (realNow() - startedAt);
const rand = (n = 12) => randomBytes(n).toString('hex');

// 통신 업체의 서명 방식을 서버 코드와 따로 한 번 더 적었다 (문서: 주소 뒤에 파라미터를 키 사전순으로 key와 value를 이어 붙이고 HMAC-SHA256, Base64).
// 서버의 계산과 이 계산이 맞아야 시험이 통과한다.
export function sign(url, params, secret) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return createHmac('sha256', secret).update(data).digest('base64');
}

// DB 질의 횟수를 세는 껍데기. 무료 요금제는 요청 하나에 50번까지라, 시험에서 세어 본다.
// (묶음 batch는 한 번으로 센다. Cloudflare 문서의 세는 방식과 같다)
function counting(db, counter) {
  const raw = new WeakMap();
  const wrap = (st) => {
    const w = {
      bind: (...a) => wrap(st.bind(...a)),
      run: (...a) => { counter.db += 1; return st.run(...a); },
      all: (...a) => { counter.db += 1; return st.all(...a); },
      first: (...a) => { counter.db += 1; return st.first(...a); },
    };
    raw.set(w, st);
    return w;
  };
  return {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: (list) => { counter.db += 1; return db.batch(list.map((w) => raw.get(w))); },
  };
}

export async function startServer() {
  let wrangler;
  try { wrangler = await import('wrangler'); } catch (e) { return null; }
  const proxy = await wrangler.getPlatformProxy({ configPath: fileURLToPath(new URL('../../wrangler.jsonc', import.meta.url)), persist: false });
  const worker = (await import('../../src/worker/index.js')).default;
  const db = await import('../../src/worker/db.js');
  db.forgetSchema();

  const counter = { db: 0, out: 0 };
  const waiting = []; // 답을 보낸 뒤에 이어서 하는 일 (사진 받기)
  const server = {
    counter,
    // 밖으로 나가는 요청을 받는 가짜. 시험마다 바꿔 끼운다.
    outHandler: async () => new Response('not found', { status: 404 }),
    outCalls: [],
    // 가짜 AI의 답. 기본은 '주문 없음'.
    ai: async () => ({ content: [{ type: 'tool_use', input: { orders: [], summary: '', attention: '' } }] }),
    aiCalls: [],
    adminToken: `admin-${rand(16)}`,
  };
  const env = {
    DB: counting(proxy.env.DB, counter),
    MEDIA: proxy.env.MEDIA,
    SECRET_KEY: randomBytes(32).toString('base64'),
    ADMIN_TOKEN: server.adminToken,
    // 가짜 AI. 시험마다 server.ai에 답하는 함수를 끼운다. 진짜 AI에는 닿지 않는다.
    AI_CALL: async (payload, thread) => { server.aiCalls.push({ key: thread.key, payload }); return server.ai(payload, thread); },
    OUT_FETCH: async (url, init = {}) => {
      counter.out += 1;
      server.outCalls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body || '' });
      return server.outHandler(String(url), init);
    },
  };
  server.env = env;
  server.rawDb = proxy.env.DB;
  const ctx = { waitUntil: (p) => { waiting.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} };

  // 요청 하나를 서버에 보낸다
  server.fetch = async (path, init = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { redirect: 'manual', ...init }), env, ctx);
    return res;
  };
  // 답을 보낸 뒤에 이어서 하는 일이 끝날 때까지 기다린다
  server.settle = async () => { while (waiting.length) await waiting.shift(); };
  server.stop = () => proxy.dispose();

  // 브라우저 흉내: 쿠키를 기억하고, 폼을 보낼 때 Origin을 붙인다
  server.browser = () => {
    const jar = new Map();
    const b = {
      jar,
      lastSetCookie: '',
      async request(path, init = {}) {
        const headers = new Headers(init.headers || {});
        if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
        const res = await server.fetch(path, { ...init, headers });
        for (const line of res.headers.getSetCookie()) {
          b.lastSetCookie = line;
          const [pair] = line.split(';');
          const i = pair.indexOf('=');
          const name = pair.slice(0, i), value = pair.slice(i + 1);
          if (value) jar.set(name, value); else jar.delete(name);
        }
        return res;
      },
      get: (path) => b.request(path),
      // origin: 폼을 보낸 화면의 출처. null이면 Origin 머리글을 붙이지 않는다.
      // site: 요즘 브라우저가 스스로 붙이는 Sec-Fetch-Site 값. 기본은 붙이지 않는다(옛 브라우저 흉내).
      post: (path, form = {}, origin = ORIGIN, site = '') => b.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(origin ? { Origin: origin } : {}), ...(site ? { 'Sec-Fetch-Site': site } : {}) },
        body: new URLSearchParams(form).toString(),
      }),
    };
    return b;
  };

  // 관리자로 들어간 브라우저
  server.admin = async () => {
    const b = server.browser();
    const res = await b.post('/admin/login', { token: server.adminToken });
    if (res.status !== 303) throw new Error(`관리자 로그인 실패: ${res.status}`);
    return b;
  };

  // 가게 하나를 관리자 화면으로 만들고, 통신 업체 연결 정보를 넣고, 시작 링크로 들어간 브라우저까지 돌려준다.
  // 진짜 쓰는 순서 그대로 화면을 거쳐서 만든다.
  server.makeShop = async (name = `가게${rand(3)}`, { login = true, provider = true } = {}) => {
    const admin = await server.admin();
    await admin.post('/admin/shops', { name });
    const row = await proxy.env.DB.prepare('SELECT id FROM shops WHERE name = ?').bind(name).first();
    const shop = { id: row.id, name, accountId: `acct-${rand(6)}`, apiKey: `key-${rand(16)}`, signing: `sign-${rand(16)}`, admin };
    shop.hookUrl = `${ORIGIN}/hook/${shop.id}`;
    if (provider) {
      // 주소 등록은 하지 않고(체크를 끄고) 값만 넣는다
      await admin.post(`/admin/shops/${shop.id}/provider`, { number: '070-0000-0001', account_id: shop.accountId, api_key: shop.apiKey, signing: shop.signing });
    }
    // 시작 링크를 만든다. 화면에 한 번 보이는 링크를 읽어 온다.
    shop.newLink = async () => {
      const page = await (await admin.post(`/admin/shops/${shop.id}/link`)).text();
      return page.match(/https:\/\/taekbae\.test(\/in\/[\w-]+)/)[1];
    };
    if (login) {
      shop.browser = server.browser();
      await shop.browser.post(await shop.newLink());
    }
    // 통신 업체가 보내는 웹훅을 흉내 낸다. 기본은 방금 온 짧은 문자 한 건.
    shop.hookParams = (over = {}) => ({
      MessageId: `msg-${rand(8)}`, AccountId: shop.accountId, From: '+821000000001', To: '+827000000001',
      Direction: 'inbound', Type: 'sms', Subject: '', Body: '전복 1박스 보내주세요', Status: 'received', NumMedia: '0',
      Timestamp: new Date(Date.now()).toISOString(), ...over,
    });
    // opts.signature로 서명을 바꿔 끼우거나(null이면 서명 없이), opts.secret으로 다른 비밀 값으로 서명한다
    shop.hook = async (over = {}, opts = {}) => {
      const params = shop.hookParams(over);
      const signature = 'signature' in opts ? opts.signature : sign(opts.url || shop.hookUrl, params, opts.secret || shop.signing);
      const res = await server.fetch(opts.path || `/hook/${shop.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(signature == null ? {} : { 'X-Signature': signature }) },
        body: new URLSearchParams(opts.sendParams || params).toString(),
      });
      await server.settle();
      return { res, params };
    };
    // 주문 화면에서 손님 문자 묶음의 단추(넘기기 skip, 다시 읽기 reread, 봤어요 seen)를 누른다.
    // 화면을 열어 그 단추에 실려 있는 값(손님 이름표와, 화면이 보여 준 문자의 이름표)을 그대로 보낸다.
    // 화면에 그 단추가 없으면 손님 이름표만 보낸다 (단추 없이 요청만 보낸 경우를 흉내 낸다).
    shop.pressThread = async (act, key, browser = shop.browser) => {
      const page = await (await browser.get('/orders')).text();
      const form = page.split('<form ').find((f) => f.startsWith(`method="post" action="/orders/thread/${act}"`) && f.includes(`name="key" value="${key}"`));
      const fields = form ? Object.fromEntries([...form.split('</form>')[0].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]])) : { key };
      return browser.post(`/orders/thread/${act}`, fields);
    };
    // 이 가게에 쌓인 문자 (DB를 직접 본다)
    shop.stored = async () => (await proxy.env.DB.prepare('SELECT * FROM messages WHERE shop_id = ? ORDER BY at, rowid').bind(shop.id).all()).results;
    return shop;
  };
  return server;
}
