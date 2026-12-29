'use strict';
/* ============================================================
   택배 주문 변환 도구
   하는 일: 문자 백업 파일을 읽는다 → 손님별 대화로 묶는다 →
           AI가 주문을 읽는다 → 사람이 확인하고 고친다 →
           대한통운 접수용 엑셀로 내보낸다.
   ============================================================ */

/* ---------- 1. 기본값 ---------- */

// 브라우저 저장소에 쓰는 이름표들 (이 컴퓨터의 브라우저에만 저장된다)
const STORE = {
  key: 'tb_api_key',        // Claude API 키
  model: 'tb_model',        // 읽는 모델 이름
  products: 'tb_products',  // 품목 표기 목록
  cutoff: 'tb_cutoff',      // 지난번에 어디까지 읽었는지 (시각)
  held: 'tb_held',          // 다른 날짜에 보내려고 미리 받아 둔 주문들
  sent: 'tb_sent',          // 엑셀로 내보낸 주문의 이름표 (보관해 둔 기록 파일을 다시 가져와도 또 넣지 않게)
  close: 'tb_close',        // 이 기기에서 따로 정한 택배 마감 규칙 (관리 설정과 다를 때만 적는다)
  admin: 'tb_admin',        // 마지막으로 받은 관리 설정의 마감 규칙과 공휴일 (관리 설정을 못 받았을 때 쓴다)
  book: 'tb_book',          // 손님별로 기억해 둔 최근 주소 (엑셀을 내보낼 때 쌓인다)
};
const APP_VERSION = '12.29-2'; // 화면 맨 아래에 보이는 버전. 고칠 때마다 올린다.
const DEFAULT_MODEL = 'claude-sonnet-5-5'; // 관리 설정 파일을 못 읽었을 때 쓰는 기본 모델
const MODEL_NAMES = { 'claude-sonnet-5-5': '소넷 (더 꼼꼼함)', 'claude-haiku-5-5': '하이쿠 (빠르고 저렴함)' };
const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21'; // Claude API 버전. 문서에 나온 최신 버전이다.
// 대한통운에 올리는 엑셀의 머리글. 사촌동생이 쓰던 엑셀과 같은 순서다.
const EXPORT_HEADERS = ['품목명', '받는분성명', '받는분전화번호', '받는분주소(전체, 분할)', '박스수량'];
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const MAX_OLD_MSGS = 40;   // AI에게 참고로 보여줄 예전 문자 개수
const OLD_DAYS = 120;      // 이보다 오래된 예전 문자는 보여주지 않는다
const PARALLEL = 4;        // AI에게 한꺼번에 보내는 대화 수
const SHOT_MAX_SIDE = 1568; // 캡처 사진의 긴 쪽을 이 크기로 줄여서 보낸다 (글자는 읽히고 용량은 줄어든다)
const SHOTS_PER_CALL = 10;  // 한 번에 AI에게 보내는 캡처 사진 수
const TIMEOUT_MS = 150000;  // AI가 이 시간(2분 30초) 안에 답이 없으면 멈춘다

// 화면이 기억하는 것들
const state = {
  fileName: '',
  messages: [],     // 파일에서 읽은 문자 전체
  threads: [],      // 손님 번호별로 묶은 대화
  rows: [],         // 확인 화면의 주문 줄
  skipped: [],      // AI가 주문이 아니라고 본 대화
  failed: [],       // 읽다가 실패한 대화
  cutoff: null,     // 이 시각 뒤에 온 문자를 새 주문으로 본다
  fileNewest: null, // 파일 안에서 가장 최근 문자의 시각
  tab: 'fix',       // 지금 보고 있는 탭: fix(고칠 주문) / ready(다 채운 주문) / drop(버림)
  day: 'today',     // 날짜 줄에서 고른 날: today(오늘 보낼 주문) / none(날짜 미정) / '2026-12-14' 같은 출고일
  readDay: '',      // '이번에 읽는 주문을 보낼 날'을 사람이 직접 골랐으면 그 날. 비어 있으면 마감 규칙대로 저절로 잡는다
  readDayOn: '',    // 그 날을 고른 날짜. 자정을 넘기면 고른 것을 버리고 저절로 잡는 쪽으로 돌아간다
  readDaySig: '',   // 그 칸을 마지막으로 그렸을 때의 내용 (바뀌었을 때만 다시 그린다)
  target: 'today',  // 지금 읽고 있는 주문이 들어갈 날: today 또는 날짜. 읽기를 시작할 때 정한다
  todayOpen: true,  // 읽기를 시작할 때 오늘 택배에 아직 실을 수 있었는지
  bulkDay: '',      // '한꺼번에 옮기기' 칸을 열어 둔 날짜. 비어 있으면 닫혀 있다
  bulkMade: '',     // 그 칸의 날짜 목록을 만든 날 (자정을 넘기면 목록이 틀려지니 닫는다)
  bulk: null,       // 방금 한꺼번에 옮긴 것: 어디서 어디로 옮겼는지와, 되돌릴 원래 값들
  heldSeen: new Set(), // 이 창이 마지막으로 본 저장소에 들어 있던 주문의 이름표 (다른 창이 넣거나 지운 것을 가리는 데 쓴다)
  todayKey: '',     // 화면이 알고 있는 오늘 날짜. 열어 둔 채 날짜가 바뀌었는지 보는 데 쓴다
  saveWarned: false, // 저장 공간이 가득 찼다는 알림을 이미 띄웠는지
  saveFailed: false, // 받아 둔 주문을 마지막으로 저장할 때 실패했는지 (그동안은 읽은 시각을 넘기지 않는다)
  metaWarned: false, // 읽은 시각이나 내보낸 기록을 못 적었다는 알림을 이미 띄웠는지
  unsavedDropped: false, // 새 파일을 올리면서 내보내지 않은 오늘 주문을 화면에서 비운 적이 있는지 (그동안은 읽은 시각을 넘기지 않는다)
  foreignWrite: false, // 예전 판 창이 저장소를 덮어쓴 것을 방금 봤는지
  oldTabWarnedAt: 0, // 예전 판 창을 닫아 달라고 마지막으로 알린 시각
  lastRaised: [],    // 방금 출고일이 돼서 올라온 줄들
  sawForeign: false, // 예전 판 창이 저장소에 쓴 신호를 받은 적이 있는지 (읽는 중이나 예시 화면이라 바로 못 맞춘 경우에도 적어 둔다)
  foreignCleared: false, // 방금 본 것이 '덮어쓴 것'이 아니라 '저장소가 비워진 것'인지
  foreignFlagged: 0, // 예전 판 창에서 내보냈을 수 있다고 빨간 표시를 붙인 건수
  oldFlagged: new Set(), // 그 빨간 표시를 이미 붙여 본 주문의 이름표 (한 번 지운 표시를 또 붙이지 않게)
  stash: null,       // 예시 화면에 들어갈 때 따로 챙겨 둔 진짜 주문들
  snapWarned: false, // 대화 내용을 빼고 저장했다는 알림을 이미 띄웠는지
  readKeys: new Set(), // 지금 올린 백업에서 끝까지 읽었거나 직접 처리했다고 넘긴 대화. 안 읽은 대화가 남았는지 가리는 데 쓴다
  stay: new Set(),  // 지금 탭에 보이고 있는 줄들. 칸을 채워도 탭을 바꾸기 전까지는 그 자리에 둔다
  stayTab: '',      // 위 목록이 어느 탭의 것인지
  selectedId: null, // 원문 대화를 보고 있는 줄
  shots: [],        // 직접 넣기 창에 올려 둔 캡처 사진들
  reading: false,   // AI가 읽는 중인지
  touched: false,   // 이 화면에서 뭔가 누르거나 적은 적이 있는지 (새 버전을 받아도 되는지 가리는 데 쓴다)
  demo: false,      // 예시 화면인지
  runNo: 0,         // 몇 번째 읽기인지 (나중에 읽은 줄을 위에 보여주는 데 쓴다)
  lastReadKey: '',  // 마지막으로 읽은 백업 파일과 기준 시각 (같은 것을 실수로 다시 읽지 않게)
  rereadUntil: 0,   // '한 번 더 누르면 다시 읽기'가 켜져 있는 시각
  timeoutMs: TIMEOUT_MS,
  nextId: 1,
};

/* ---------- 1-1. 관리 설정 ---------- */

// 관리자가 정한 값. 저장소의 config.json에서 읽어 온다. 여기 값이 있으면 기기에서 바꿀 수 없다.
const config = { model: '', products: null, close: null, holidays: [] };

// 관리 설정에서 택배 마감 규칙을 꺼낸다. 예: "deadline": "16:00", "closed": ["토", "일", "공휴일"], "holidays": ["2027-01-01"]
function takeCloseConfig(j) {
  const closed = (Array.isArray(j.closed) ? j.closed : []).map((x) => String(x).trim());
  config.close = { time: String(j.deadline || '').trim(), sat: closed.some((x) => x.startsWith('토')), sun: closed.some((x) => x.startsWith('일')), hol: closed.some((x) => x.startsWith('공휴')) };
  config.holidays = (Array.isArray(j.holidays) ? j.holidays : []).map((x) => String(x).trim());
}

async function loadConfig() {
  try {
    // 주소 뒤에 시각을 붙여서 예전에 받아 둔 파일이 아니라 지금 파일을 받는다
    const res = await fetch(`config.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('관리 설정을 받지 못함');
    const j = await res.json();
    takeCloseConfig(j || {});
    store.setJSON(STORE.admin, { deadline: (j || {}).deadline, closed: (j || {}).closed, holidays: (j || {}).holidays }); // 다음에 못 받을 때를 위해 적어 둔다
    if (j && typeof j.model === 'string' && j.model.trim()) config.model = j.model.trim();
    if (j && Array.isArray(j.products)) config.products = j.products.map(String).join('\n');
    else if (j && typeof j.products === 'string') config.products = j.products;
  } catch (e) {
    // 파일로 직접 열었거나 인터넷이 안 되면 관리 설정 없이 기기 설정으로 돌아간다.
    // 마감 규칙은 마지막으로 받아 둔 것을 쓴다. 규칙이 빠지면 밤에 읽은 주문이 말없이 오늘로 들어가기 때문이다.
    const kept = store.getJSON(STORE.admin, null);
    if (kept && !config.close) takeCloseConfig(kept);
  }
}
let configReady = Promise.resolve();

// 하던 일이 있는지: 뭔가 누르거나 적었거나, 파일·캡처를 올렸거나, 읽는 중이거나, 창이 열려 있으면 그렇다.
// 저장해 둔 다른 날짜 주문만 떠 있는 것은 하던 일로 치지 않는다(다시 열어도 그대로 나오기 때문).
const hasWork = () => !!(state.touched || state.fileName || state.shots.length || state.reading || state.demo
  || state.rows.some((r) => r.source !== 'held') || document.querySelector('dialog[open]'));

// 새 버전이 올라왔는데 브라우저가 예전에 받아 둔 화면을 보여주고 있으면, 알아서 새 화면을 받아 온다.
// 저장소의 version.json에 적힌 버전과 지금 화면의 버전을 견준다.
async function checkVersion() {
  try {
    if (!/^https?:$/.test(location.protocol)) return; // 파일로 직접 연 경우는 견줄 곳이 없으니 건너뛴다
    // 하던 일이 있으면 건드리지 않는다. 새로 받으면 읽어 둔 내용이 사라지기 때문이다.
    if (hasWork()) return;
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const latest = clean((await res.json()).version);
    if (!latest || latest === APP_VERSION) return;
    // 이 버전으로 이미 한 번 새로 받았는데도 그대로면 더 하지 않는다. 끝없이 새로 고치는 것을 막는다.
    let tried = '';
    try { tried = sessionStorage.getItem('tb_reloaded_for') || ''; } catch (e) { /* 저장을 못 쓰는 환경 */ }
    if (tried === latest) return;
    // 받아 오는 사이에 일을 시작했으면 그만둔다
    if (hasWork()) return;
    try { sessionStorage.setItem('tb_reloaded_for', latest); } catch (e) { return; }
    // 주소 뒤에 버전을 붙여 열면 브라우저가 예전 화면 대신 새 화면을 받는다
    location.replace(`${location.pathname}?v=${encodeURIComponent(latest)}`);
  } catch (e) {
    // 인터넷이 안 되면 지금 화면 그대로 쓴다
  }
}

// 지금 쓸 모델과 품목 표기 목록: 관리 설정이 먼저고, 없으면 이 기기에 저장된 값
const currentModel = () => config.model || store.get(STORE.model, DEFAULT_MODEL) || DEFAULT_MODEL;
const currentProducts = () => clean(config.products != null ? config.products : store.get(STORE.products));
const modelName = (id) => MODEL_NAMES[id] || id;

/* ---------- 2. 작은 도구 함수들 ---------- */

const $ = (sel, root = document) => root.querySelector(sel);
const pad2 = (n) => String(n).padStart(2, '0');
const clean = (v) => (v == null ? '' : String(v)).trim();

// 화면 조각(태그)을 만드는 함수. 글자는 항상 textContent로 넣어서 문자 내용이 코드로 실행되지 않게 한다.
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'value') node.value = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

// 날짜를 글자로 바꾸는 함수들
const fmtDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fmtTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const fmtLocalInput = (d) => `${fmtDate(d)}T${fmtTime(d)}`;
const fmtDayKo = (d) => `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}요일`;
const fmtFull = (d) => `${fmtDate(d)}(${WEEK[d.getDay()]}) ${fmtTime(d)}`;
const todayStr = () => fmtDate(new Date());

// 브라우저 저장소 읽고 쓰기. 저장소를 못 쓰는 환경에서도 멈추지 않게 감싼다.
const store = {
  get(k, fallback = '') { try { const v = localStorage.getItem(k); return v == null ? fallback : v; } catch (e) { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* 무시 */ } },
  getJSON(k, fallback) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } },
  setJSON(k, v) { return this.set(k, JSON.stringify(v)); },
};

// 이 화면을 연 때를 나타내는 짧은 글자. 붙여넣기·캡처로 읽은 대화의 이름에 넣어서, 창을 새로 열어도 이름이 겹치지 않게 한다.
const SESSION = Date.now().toString(36);
// 받아 둔 주문을 저장할 때 글 끝에 붙이는 표시(줄바꿈 하나). 이 표시가 없으면 예전 판 창이 통째로 덮어쓴 것이다.
const HELD_MARK = '\n';

// 화면 아래에 잠깐 뜨는 알림
function toast(text, bad = false, ms = 5000, slot = '') {
  // 같은 종류(slot)의 알림은 쌓지 않고 바꿔 끼운다. 출고일을 연달아 바꿀 때 알림이 표를 덮지 않게 하려는 것이다.
  if (slot) for (const old of document.querySelectorAll(`#toasts .toast[data-slot="${slot}"]`)) old.remove();
  const node = el('div', { class: 'toast' + (bad ? ' bad' : ''), text, title: '누르면 닫혀요', 'data-slot': slot || null });
  node.addEventListener('click', () => node.remove()); // 알림이 단추를 가리면 눌러서 바로 치울 수 있다
  $('#toasts').append(node);
  setTimeout(() => node.remove(), ms);
}

// 오류에 종류(code)를 붙여서 상황별로 다르게 안내한다
class AppError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* ---------- 3. 전화번호와 주소 다듬기 ---------- */

// 백업 파일의 번호에서 듀얼번호 표시(*77)와 국가번호를 떼고 숫자만 남긴다
function normalizeNumber(raw) {
  let a = clean(raw).replace(/[\s\-()]/g, '');
  let dual = false;
  if (a.startsWith('*77')) { dual = true; a = a.slice(3); }
  if (a.startsWith('+82')) a = '0' + a.slice(3);
  return { phone: a.replace(/[^\d]/g, ''), dual };
}

// 010-1234-5678 모양으로 맞춘다. 전화번호처럼 생기지 않았으면 적힌 그대로 둔다.
function formatPhone(raw) {
  const d = clean(raw).replace(/\D/g, '');
  if (/^01[016789]\d{8}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  // 10자리 휴대폰 번호는 옛 번호(011, 016 등)뿐이다. 010인데 10자리면 한 자리가 빠진 것이라 모양을 바꾸지 않고 그대로 둔다.
  if (/^01[16789]\d{7}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.startsWith('010')) return clean(raw); // 자릿수가 안 맞는 010 번호는 적힌 그대로 둔다 (빨간 표시로 걸린다)
  if (/^02\d{7,8}$/.test(d)) return `02-${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
  if (/^0\d{9,10}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, d.length - 4)}-${d.slice(-4)}`;
  return clean(raw);
}
// 맞는 전화번호인지: 010으로 시작하면 11자리여야 하고, 그 밖에는 0으로 시작하는 9~11자리
const isValidPhone = (s) => { const d = clean(s).replace(/\D/g, ''); return d.startsWith('010') ? /^010\d{8}$/.test(d) : /^0\d{8,10}$/.test(d); };
// 주소처럼 생겼는지 대강 본다: 어느 정도 길고, 숫자가 있고, 시·군·구·로·길 같은 글자가 있어야 한다
const looksLikeAddress = (s) => s.replace(/\s/g, '').length >= 8 && /\d/.test(s) && /[시군구도읍면동리로길]/.test(s);

/* ---------- 4. 백업 파일 읽기 ---------- */

// "2026. 12. 7. 오전 11:22:54" 같은 한국식 시각을 읽는다
function parseKoreanDate(s) {
  const m = s.match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*(오전|오후)\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    let h = Number(m[5]) % 12;
    if (m[4] === '오후') h += 12;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, Number(m[6]), Number(m[7] || 0));
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
}

// 문자 한 건을 도구가 쓰는 모양으로 정리한다. 본문 앞의 [듀] 표시도 여기서 뗀다.
function makeMsg(dir, dt, rawAddr, rawBody, isMms) {
  const { phone, dual } = normalizeNumber(rawAddr);
  const body = clean(rawBody).replace(/\r\n?/g, '\n').replace(/^\[듀\]\s?/, '').trim();
  return { dir, dt, phone, dual, body, mms: !!isMms, isNew: false };
}

// 칸 안의 글자에서 전화번호처럼 생긴 부분을 찾는다 (연락처 이름이 같이 적혀 있어도 번호만 고른다)
function pickAddress(text) {
  const found = clean(text).match(/(\*77)?\+?\d[\d\-\s]{6,}\d/g);
  return found ? found[found.length - 1] : clean(text);
}

// (가) 보기용 HTML 파일: 유형 / 날짜 / 이름·번호 / 내용 네 칸짜리 표
function parseHtmlView(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const out = [];
  let unread = 0;
  for (const tr of doc.querySelectorAll('tr')) {
    const tds = tr.querySelectorAll('td');
    if (tds.length < 4) continue; // 머리글 줄은 건너뛴다
    const kind = clean(tds[0].textContent);
    let dir = null;
    if (/^(수신|받은|Received)/i.test(kind)) dir = 'in';
    else if (/^(전송|발신|보낸|Sent)/i.test(kind)) dir = 'out';
    const dt = parseKoreanDate(clean(tds[1].textContent));
    if (!dir || !dt) { unread++; continue; }
    // 사진은 [사진]이라는 글자로, 줄바꿈 태그는 실제 줄바꿈으로 바꾼다
    const cell = tds[3].cloneNode(true);
    cell.querySelectorAll('img').forEach((img) => img.replaceWith(doc.createTextNode('[사진]')));
    cell.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
    const isMms = /보낸 사람|받는 사람|From|To:/i.test(kind);
    out.push(makeMsg(dir, dt, pickAddress(tds[2].textContent), cell.textContent, isMms));
  }
  return { messages: out, unread };
}

// (나) 원본 XML 백업 파일: <sms .../> 와 <mms>...</mms> 로 이루어져 있다
function parseXmlBackup(text) {
  // 사진 데이터는 아주 길어서 읽기 전에 지운다 (주문 읽는 데 필요 없다)
  const slim = text.replace(/\sdata="[^"]{200,}"/g, ' data=""');
  const doc = new DOMParser().parseFromString(slim, 'application/xml');
  if (doc.querySelector('parsererror')) throw new AppError('file', '백업 파일을 읽지 못했어요. 파일이 깨졌을 수 있어요.');
  const out = [];
  let unread = 0;
  const toDate = (v) => {
    let n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n < 1e11) n *= 1000; // 초 단위로 적힌 경우 밀리초로 바꾼다
    return new Date(n);
  };
  // 일반 문자: type 1은 받은 것, 2는 보낸 것
  for (const s of doc.querySelectorAll('sms')) {
    const type = s.getAttribute('type');
    const dir = type === '1' ? 'in' : type === '2' ? 'out' : null;
    const dt = toDate(s.getAttribute('date'));
    if (!dir || !dt) { unread++; continue; }
    out.push(makeMsg(dir, dt, s.getAttribute('address'), s.getAttribute('body'), false));
  }
  // 긴 문자와 사진 문자(MMS): msg_box 1은 받은 것, 2는 보낸 것
  for (const m of doc.querySelectorAll('mms')) {
    const box = m.getAttribute('msg_box');
    const dir = box === '1' ? 'in' : box === '2' ? 'out' : null;
    const dt = toDate(m.getAttribute('date'));
    if (!dir || !dt) { unread++; continue; }
    const parts = [];
    for (const p of m.querySelectorAll('part')) {
      const ct = p.getAttribute('ct') || '';
      if (ct === 'text/plain') parts.push(p.getAttribute('text') || '');
      else if (ct.startsWith('image/')) parts.push('[사진]');
    }
    // 상대 번호: 받은 문자는 보낸 사람(137), 보낸 문자는 받는 사람(151)
    let addr = '';
    const want = dir === 'in' ? '137' : '151';
    for (const a of m.querySelectorAll('addr')) {
      if (a.getAttribute('type') === want) { addr = a.getAttribute('address') || ''; break; }
    }
    if (!addr || /insert-address-token/i.test(addr)) addr = (m.getAttribute('address') || '').split('~')[0];
    out.push(makeMsg(dir, dt, addr, parts.join('\n'), true));
  }
  return { messages: out, unread };
}

// 파일 내용을 보고 어떤 형식인지 골라서 읽는다
function parseBackup(text) {
  if (/<smses[\s>]/.test(text)) return parseXmlBackup(text);
  if (/<table[\s>]/i.test(text)) return parseHtmlView(text);
  throw new AppError('file', 'SMS Backup & Restore로 만든 파일이 아닌 것 같아요. .xml 파일이나 보기용 .html 파일을 올려 주세요.');
}

/* ---------- 5. 손님별 대화로 묶기 ---------- */

function buildThreads() {
  const map = new Map();
  for (const m of state.messages) {
    if (!m.phone) continue;
    if (!map.has(m.phone)) map.set(m.phone, { key: m.phone, phone: m.phone, dual: false, paste: false, msgs: [], newIn: 0 });
    const t = map.get(m.phone);
    t.msgs.push(m);
    if (m.dual) t.dual = true;
  }
  // 붙여넣어서 만든 대화는 파일을 새로 올려도 남겨 둔다
  const pasted = state.threads.filter((t) => t.paste);
  state.threads = [...map.values(), ...pasted];
  for (const t of state.threads) t.msgs.sort((a, b) => a.dt - b.dt);
  markNew();
}

// 기준 시각 뒤에 온 문자에 '새 문자' 표시를 한다
function markNew() {
  for (const t of state.threads) {
    t.newIn = 0;
    for (const m of t.msgs) {
      m.isNew = t.paste ? true : m.dt > state.cutoff;
      if (m.isNew && m.dir === 'in') t.newIn++;
    }
  }
}

// AI에게 읽힐 대화: 새로 받은 문자가 하나라도 있는 대화만
function candidates() {
  const dualOnly = $('#dualOnly').checked;
  return state.threads
    .filter((t) => !t.paste && t.newIn > 0 && (!dualOnly || t.dual))
    .sort((a, b) => a.msgs.find((m) => m.isNew).dt - b.msgs.find((m) => m.isNew).dt);
}

/* ---------- 6. AI에게 읽히기 ---------- */

// AI에게 주는 지시문
const SYSTEM_PROMPT = `너는 수산물 판매자의 택배 주문 정리를 돕는다. 손님과 가게가 주고받은 문자 대화 하나를 읽고, 택배로 보낼 주문을 뽑아 record_orders 도구로 기록한다.

대화 읽는 법
- 문자마다 앞에 [이전] 또는 [신규]가 붙어 있다. [이전]은 이미 처리가 끝난 예전 문자, [신규]는 이번에 새로 온 문자다.
- [신규] 문자로 새로 들어온 주문만 기록한다. [이전] 문자에서 이미 끝난 주문은 다시 기록하지 않는다.
- [이전] 문자는 주소나 받는 사람을 찾는 참고용으로만 쓴다.
- '가게'가 보낸 문자도 읽는다. 가게가 품목과 금액을 정리해 준 문자, "주소는 같을까요" 같은 확인이 단서가 된다.
- 가게의 "오늘 출고하겠습니다", "오늘 발송하겠습니다" 같은 문자는 [신규] 주문을 보낸다는 확인이다. 그 문자가 있다고 주문을 빼지 않는다.

주문 나누기
- 받는 주소 한 곳이 주문 하나다. 손님 한 명이 여러 주소로 보내 달라고 하면 주소마다 주문을 따로 만든다.
- 같은 주소로 가는 추가 주문("~도 주세요", "추가요")은 새 주문을 만들지 말고 품목을 합치고 flags에 merged를 넣는다.
- [신규] 문자가 문의, 인사, 감사, 입금 알림, 이미 끝난 주문에 대한 대답뿐이고 새 주문이 없으면 orders를 빈 배열로 둔다.
- 주문하고 입금한 것은 분명한데 받는 주소가 대화 어디에도 없으면 주문을 빼지 않는다. address를 빈 문자열로 둔 채 기록한다.

칸 채우기
- recipient_name: 받는 사람 이름. 입금자 이름과 받는 사람이 다르면 받는 사람을 쓴다. 닉네임은 이름이 아니다.
- recipient_phone: 문자에 적힌 받는 사람 전화번호. 적혀 있지 않으면 빈 문자열로 둔다. 지어내지 않는다.
- address: 손님이 적은 주소를 글자 그대로 옮긴다. 줄바꿈만 띄어쓰기로 바꾼다. 고치거나 보태지 않는다. 주소가 이상하거나 덜 적혔으면 flags에 addr_unclear를 넣는다.
- 손님이 주소는 지난번과 같다고 하면 [이전] 문자에서 가장 최근 주소와 받는 사람을 가져오고 flags에 addr_from_old를 넣는다. 찾지 못하면 빈 문자열로 두고 addr_unclear를 넣는다.
- items: 품목과 수량. 손님이나 가게가 말한 대로 "품목 수량"으로 적고 여러 개면 쉼표로 잇는다. 예: "특대하 1, 절단꽃게 3". 손질 요청은 괄호로 붙인다. 예: "갈치 3(토막)". 품목 표기 목록이 주어지면 그 표기를 따른다. 대화에 품목이 없으면 빈 문자열로 두고 flags에 items_missing을 넣는다. 입금액만 보고 품목을 추측하지 않는다.
- box_count: 박스 수. 따로 말이 없으면 1.
- nickname: 방송 닉네임이 적혀 있으면 적는다. 없으면 빈 문자열.
- ship_date: 손님이 출고일이나 받을 날을 지정했으면 출고해야 하는 날짜를 YYYY-MM-DD로 적는다. 택배는 출고 다음 날 도착한다고 본다. "금요일에 받아야 한다"면 목요일이 출고일이다. "수요일에 먹게 해 달라"도 수요일 도착이라는 뜻이다. 가게와 손님이 날짜를 다시 맞췄으면 마지막에 합의한 내용을 따르고, 가게가 "금요일에 출고하겠습니다"처럼 출고일을 직접 말했으면 그 날짜가 출고일이다. 지정이 없으면 빈 문자열.
- ship_note: 날짜 지정과 관련해 손님이 한 말을 짧게 옮긴다. 없으면 빈 문자열.
- reason: 사람이 확인할 때 도움이 되게, 어떻게 읽었는지 한 문장으로 적는다. 헷갈린 점이 있으면 그것을 적는다.
- 확신이 없는 칸이 있으면 어느 칸인지 flags에 적는다. 여러 칸이면 여러 개를 넣는다.
  품목이나 수량이 확실하지 않으면(무엇을 몇 개 주문했는지 대화만으로 정할 수 없으면) check_items,
  받는 사람 이름이 확실하지 않으면 check_name, 전화번호가 확실하지 않으면 check_phone,
  주소가 확실하지 않으면 addr_unclear, 출고일이 확실하지 않으면 check_date.
  어느 칸의 문제인지 가릴 수 없는 다른 문제일 때만 check를 넣는다. 칸이 비어 있는 것은 따로 표시하지 않아도 된다.`;

// AI가 답을 적어 내는 양식. 이 양식대로만 답하게 해서 프로그램이 읽기 쉽게 한다.
const TOOL = {
  name: 'record_orders',
  description: '대화에서 읽어낸 택배 주문을 기록한다. 새 주문이 없으면 orders를 빈 배열로 둔다.',
  input_schema: {
    type: 'object',
    properties: {
      orders: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            recipient_name: { type: 'string', description: '받는 사람 이름' },
            recipient_phone: { type: 'string', description: '받는 사람 전화번호. 문자에 없으면 빈 문자열' },
            address: { type: 'string', description: '받는 주소. 적힌 그대로' },
            items: { type: 'string', description: '품목과 수량' },
            box_count: { type: 'integer', description: '박스 수' },
            nickname: { type: 'string', description: '방송 닉네임' },
            ship_date: { type: 'string', description: '지정된 출고일 YYYY-MM-DD. 없으면 빈 문자열' },
            ship_note: { type: 'string', description: '날짜 지정에 관해 손님이 한 말' },
            flags: { type: 'array', items: { type: 'string', enum: ['addr_from_old', 'addr_unclear', 'items_missing', 'merged', 'check_items', 'check_name', 'check_phone', 'check_date', 'check'] } },
            reason: { type: 'string', description: '어떻게 읽었는지 한 문장' },
          },
          required: ['recipient_name', 'recipient_phone', 'address', 'items', 'box_count', 'nickname', 'ship_date', 'ship_note', 'flags', 'reason'],
        },
      },
      summary: { type: 'string', description: '이 대화의 새 문자가 무슨 내용인지 한 문장' },
    },
    required: ['orders', 'summary'],
  },
};

// 캡처 사진으로 읽을 때 덧붙이는 지시문
const SHOTS_NOTE = `

캡처 사진으로 읽을 때
- 이번에는 글자 대신 대화 화면을 캡처한 사진이 주어진다. 문자 화면일 수도 있고 카카오톡 화면일 수도 있다. 사진마다 앞에 "캡처 1", "캡처 2" 같은 번호가 붙어 있다.
- 화면 맨 위에 보이는 번호나 이름이 손님이다. 그것을 보이는 대로 customer_label에 적는다.
- 문자 화면이면 맨 위에 번호가 보인다. 앞의 *77은 떼고 customer_phone에 적는다. 카카오톡 화면이면 이름만 보이므로 customer_phone은 빈 문자열로 둔다.
- 맨 위의 번호나 이름이 같은 캡처들은 한 손님과의 대화가 이어진 것이니 합쳐서 읽는다. 다르면 다른 손님이다. 겹쳐 찍힌 말풍선은 한 번만 센다.
- 왼쪽 말풍선은 손님이, 오른쪽 색 말풍선(문자는 초록, 카카오톡은 노랑)은 가게가 보낸 것이다. 말풍선 앞의 [듀]는 무시한다.
- [이전], [신규] 표시가 없다. 화면의 날짜 구분선과 내용을 보고, 손님별로 가장 최근에 들어온 주문만 기록한다. 그보다 앞서 끝난 주문은 주소를 찾는 참고용으로만 쓴다.
- 화면이 잘려서 안 보이는 부분은 지어내지 않는다. 잘린 탓에 확실하지 않은 칸은 위에 적은 대로 그 칸의 표시(check_items, check_name, check_phone, addr_unclear, check_date)를 flags에 넣는다.
- screens에는 그 주문을 읽는 데 쓴 캡처 번호를 적는다.
- screen_type에는 문자 화면이면 sms, 카카오톡 화면이면 kakao, 그 밖이면 other를 적는다.`;

// 캡처용 답 양식: 기본 양식에 손님 번호와 캡처 번호 칸을 더한 것
const TOOL_SHOTS = JSON.parse(JSON.stringify(TOOL));
TOOL_SHOTS.input_schema.properties.orders.items.properties.customer_phone = { type: 'string', description: '화면 맨 위에 보이는 손님 번호. *77은 뗀다' };
TOOL_SHOTS.input_schema.properties.orders.items.properties.screens = { type: 'array', items: { type: 'integer' }, description: '이 주문을 읽는 데 쓴 캡처 번호들' };
TOOL_SHOTS.input_schema.properties.orders.items.properties.customer_label = { type: 'string', description: '화면 맨 위에 보이는 손님 번호 또는 이름. 보이는 그대로' };
TOOL_SHOTS.input_schema.properties.orders.items.properties.screen_type = { type: 'string', enum: ['sms', 'kakao', 'other'], description: '문자 화면이면 sms, 카카오톡 화면이면 kakao' };
TOOL_SHOTS.input_schema.properties.orders.items.required.push('customer_phone', 'customer_label', 'screens', 'screen_type');

// 요청 끝에 붙이는 안내: 양식(도구)을 쓸 수 없는 환경에서는 같은 모양의 JSON 글로 답하게 한다
const answerGuide = (forShots) => `

답하는 방법: record_orders 도구로 기록한다. 도구를 쓸 수 없으면 설명이나 인사 없이 아래 모양의 JSON 하나만 출력한다.
{"orders":[{"recipient_name":"","recipient_phone":"","address":"","items":"","box_count":1,"nickname":"","ship_date":"","ship_note":"","flags":[],"reason":""${forShots ? ',"customer_phone":"","customer_label":"","screens":[1],"screen_type":"sms"' : ''}}],"summary":""}
flags에 넣을 수 있는 값: addr_from_old, addr_unclear, items_missing, merged, check_items, check_name, check_phone, check_date, check. 새 주문이 없으면 orders는 빈 배열.`;

// 대화를 AI가 읽을 글로 바꾼다. 예전 문자는 최근 것 일부만 참고로 붙인다.
function threadToText(thread) {
  const oldLimit = new Date(state.cutoff.getTime() - OLD_DAYS * 86400000);
  const old = thread.msgs.filter((m) => !m.isNew && m.dt >= oldLimit).slice(-MAX_OLD_MSGS);
  const fresh = thread.msgs.filter((m) => m.isNew);
  const line = (m) => `[${m.isNew ? '신규' : '이전'}] ${fmtFull(m.dt)} ${m.dir === 'in' ? '손님' : '가게'}:\n${m.body || '(내용 없음)'}`;
  return [...old, ...fresh].map(line).join('\n\n');
}

// 캡처 사진 묶음을 AI에게 보낼 요청으로 만든다. 사진마다 앞에 번호를 붙인다.
function buildShotsPayload(batch) {
  const now = new Date();
  const products = currentProducts();
  const content = [{ type: 'text', text: `오늘 날짜: ${fmtDate(now)}(${WEEK[now.getDay()]})\n문자 화면 캡처 ${batch.shots.length}장이다.` + (batch.note ? `\n사람이 덧붙인 글: ${batch.note}` : '') }];
  batch.shots.forEach((shot, i) => {
    content.push({ type: 'text', text: `캡처 ${i + 1}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: shot.data } });
  });
  content.push({ type: 'text', text: answerGuide(true).trim() });
  return {
    model: currentModel(),
    max_tokens: 8000,
    system: SYSTEM_PROMPT + SHOTS_NOTE + (products ? `\n\n품목 표기 목록 (items는 이 표기를 따른다)\n${products}` : ''),
    tools: [TOOL_SHOTS],
    messages: [{ role: 'user', content }],
  };
}

// AI에게 보낼 요청 내용을 만든다
function buildPayload(thread) {
  if (thread.shots && thread.batch) return buildShotsPayload(thread);
  const now = new Date();
  const products = currentProducts();
  const head = [
    `오늘 날짜: ${fmtDate(now)}(${WEEK[now.getDay()]})`,
    `손님 번호: ${thread.phone ? formatPhone(thread.phone) : '알 수 없음'}`,
  ];
  if (thread.paste) head.push('참고: 아래는 사람이 문자를 복사해 붙여넣은 것이라 누가 보낸 줄인지 표시가 없다. 내용을 보고 판단한다.');
  return {
    model: currentModel(),
    max_tokens: 8000,
    system: SYSTEM_PROMPT + (products ? `\n\n품목 표기 목록 (items는 이 표기를 따른다)\n${products}` : ''),
    tools: [TOOL],
    messages: [{ role: 'user', content: `${head.join('\n')}\n\n대화:\n${threadToText(thread)}${answerGuide(false)}` }],
  };
}

// Claude API를 한 번 부른다. 실패하면 이유에 맞는 안내 문구를 붙여서 알린다.
async function callClaude(payload) {
  const key = clean(store.get(STORE.key));
  if (!key) throw new AppError('no_key', 'API 키가 없어요. 설정에서 넣어 주세요.');
  let res;
  // 너무 오래 걸리면 요청을 끊기 위한 장치
  const stopper = new AbortController();
  const timer = setTimeout(() => stopper.abort(), state.timeoutMs);
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      signal: stopper.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': API_VERSION,
        // 브라우저에서 직접 부를 때 꼭 필요한 표시
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new AppError('timeout', 'AI가 너무 오래 답이 없어서 멈췄어요. 잠시 뒤에 "다시 읽기"를 눌러 주세요.');
    throw new AppError('network', '인터넷 연결이 안 되거나 브라우저가 요청을 막았어요. 인터넷을 확인하고 설정의 연결 시험을 눌러 보세요.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = (j && j.error && j.error.message) || ''; } catch (e) { /* 무시 */ }
    if (res.status === 401) throw new AppError('auth', 'API 키가 맞지 않아요. 설정에서 다시 확인해 주세요.');
    if (res.status === 404) throw new AppError('auth', '모델 이름이 맞지 않아요. 설정에서 읽는 모델을 다시 골라 주세요.');
    if (res.status === 429 || res.status >= 500) throw new AppError('retry', `요청이 잠깐 밀렸어요 (${res.status}).`);
    if (/credit|balance|billing/i.test(detail)) throw new AppError('auth', 'API 크레딧이 부족해요. Console에서 크레딧을 확인해 주세요.');
    throw new AppError('api', `요청이 거절됐어요 (${res.status}). ${detail}`);
  }
  return res.json();
}

// 글 속에서 JSON 덩어리를 찾아 읽는다 (```로 감싼 것, 또는 첫 { 부터 마지막 } 까지)
function jsonFromText(text) {
  if (!text) return null;
  const tries = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) tries.push(fenced[1]);
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1));
  for (const t of tries) { try { return JSON.parse(t); } catch (e) { /* 다음 후보로 */ } }
  return null;
}

// AI 답에서 주문 목록을 꺼낸다. 양식(도구)으로 온 답이 기본이고, 글로 온 답이면 그 안의 JSON을 읽는다.
// 둘 다 아니면 무엇이 왔는지 알 수 있게 오류에 적어 준다.
function extractResult(data) {
  const blocks = Array.isArray(data && data.content) ? data.content : [];
  for (const b of blocks) if (b && b.input && Array.isArray(b.input.orders)) return b.input;
  const text = blocks.filter((b) => b && typeof b.text === 'string').map((b) => b.text).join('\n');
  const parsed = jsonFromText(text);
  if (parsed && Array.isArray(parsed.orders)) return parsed;
  const kinds = blocks.map((b) => (b && b.type) || '?').join(', ') || '없음';
  const head = text ? `, 답 앞부분: ${text.replace(/\s+/g, ' ').slice(0, 90)}` : '';
  throw new AppError('parse', `AI 답을 읽지 못했어요. (끝난 이유: ${(data && data.stop_reason) || '모름'}, 받은 조각: ${kinds}${head})`);
}

// 대화 하나를 읽는다. 잠깐 밀린 경우에는 조금 기다렸다가 두 번까지 다시 시도한다.
async function readThread(thread) {
  let payload = buildPayload(thread);
  const waits = [2000, 6000];
  let triedPlain = false;
  for (let attempt = 0; ; attempt++) {
    try {
      return extractResult(await callClaude(payload));
    } catch (e) {
      if (e.code === 'retry' && attempt < waits.length) { await new Promise((r) => setTimeout(r, waits[attempt])); continue; }
      // 모델이 양식(도구) 설정 자체를 거절하면, 양식을 빼고 글(JSON)로 답하게 해서 한 번 더 해 본다
      if (e.code === 'api' && /tool/i.test(e.message) && !triedPlain) {
        triedPlain = true;
        payload = Object.assign({}, payload);
        delete payload.tools;
        delete payload.tool_choice;
        continue;
      }
      throw e;
    }
  }
}

// 여러 대화를 몇 개씩 나눠서 읽고, 결과를 주문 줄로 옮긴다
async function runAI(threads) {
  if (!threads.length || state.reading) return;
  state.reading = true;
  $('#btnRead').disabled = true;

  // 읽는 동안 화면 가운데에 '읽는 중' 창을 띄운다. 무엇을 읽는지, 몇 초 지났는지, 몇 개 끝났는지 보여준다.
  const nShots = threads.filter((t) => t.batch).reduce((n, t) => n + t.shots.length, 0);
  const nTalks = threads.filter((t) => !t.batch).length;
  const what = [nTalks ? `대화 ${nTalks}개` : '', nShots ? `캡처 사진 ${nShots}장` : ''].filter(Boolean).join(', ');
  const started = Date.now();
  let done = 0;
  const busy = $('#dlgBusy');
  const busyBar = $('#busyBar');
  const showBusy = () => {
    const sec = Math.round((Date.now() - started) / 1000);
    $('#busyWhat').textContent = `${what} 읽는 중`;
    $('#busyTime').textContent = `${sec}초 지났어요`;
    if (threads.length > 1) {
      // 여러 개를 읽을 때는 끝난 만큼 막대가 찬다
      busyBar.classList.remove('indet');
      busyBar.style.width = `${Math.max(4, Math.round((done / threads.length) * 100))}%`;
      $('#busyCount').textContent = `${threads.length}개 중 ${done}개 끝났어요`;
    } else {
      // 하나만 읽을 때는 중간 단계가 없어서 막대가 좌우로 움직이기만 한다
      busyBar.classList.add('indet');
      busyBar.style.width = '';
      $('#busyCount').textContent = '보통 10초에서 40초쯤 걸려요';
    }
    $('#readStatus').textContent = `${what} 읽는 중 (${sec}초)`;
  };
  if (!busy.open) busy.showModal();
  showBusy();
  const ticker = setInterval(showBusy, 500);

  let stopError = null;
  let before = null;
  try {
    await configReady; // 관리 설정을 다 받은 뒤에 읽기 시작한다
    state.runNo++;
    // 이번에 읽는 주문이 들어갈 날을 여기서 한 번 정한다. 읽는 사이에 마감 시각을 넘겨도 한 묶음이 두 날로 갈리지 않는다.
    state.target = readTarget();
    state.todayOpen = autoShipDay() === 'today';
    before = { rows: state.rows.length, skipped: state.skipped.length, failed: state.failed.length };
    setStep(2);
    const queue = threads.slice();
    const worker = async () => {
      while (queue.length && !stopError) {
        const t = queue.shift();
        try {
          applyResult(t, await readThread(t));
          state.readKeys.add(t.key); // 이 대화는 끝까지 읽었다
        } catch (e) {
          // 키가 틀렸거나 연결이 막힌 경우에는 나머지도 똑같이 실패하므로 여기서 멈춘다
          if (['auth', 'no_key', 'network'].includes(e.code)) stopError = e;
          state.failed.push({ thread: t, message: e.message || '알 수 없는 오류' });
        }
        done++;
        showBusy();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, threads.length) }, worker));
    if (stopError) for (const t of queue) state.failed.push({ thread: t, message: stopError.message });
  } finally {
    // 무슨 일이 있어도 읽는 중 창은 닫고 상태를 되돌린다 (창이 떠 있는 채로 멈추지 않게)
    clearInterval(ticker);
    if (busy.open) busy.close();
    state.reading = false;
    if (state.messages.length) renderCandInfo(); else $('#btnRead').disabled = true;
  }

  const sec = Math.round((Date.now() - started) / 1000);
  $('#readStatus').textContent = stopError ? '읽다가 멈췄어요.' : `${what}를 다 읽었어요. (${sec}초)`;
  // 이번에 새로 생긴 것을 세어서 알려준다. 새 줄이 있는 칸으로 옮기고 표 맨 위가 보이게 한다.
  const fresh = state.rows.slice(before.rows);
  const nSkip = state.skipped.length - before.skipped;
  const nFail = state.failed.length - before.failed;
  // 방금 읽은 주문이 이미 받아 둔 주문을 다시 읽은 것이면 새로 넣지 않는다 (같은 문자를 다시 읽어도 두 번 쌓이지 않게).
  // 받아 둔 주문 하나는 새 줄 하나만 가져간다. 손님이 똑같은 주문을 하나 더 넣은 경우까지 지우지 않으려는 것이다.
  syncHeldFromStorage(true); // 읽는 동안 다른 창이 넣거나 고친 것을 먼저 받아 온다 (읽기를 마치며 예전 값으로 덮어쓰지 않게)
  const cutAt = state.cutoff ? state.cutoff.getTime() : 0;
  // 어제와 오늘 엑셀로 내보낸 주문들 (붙여넣기로 받아 내보낸 주문이 백업에서 또 읽히는 경우를 가린다)
  const since = new Date(); since.setDate(since.getDate() - 1);
  const sentList = store.getJSON(STORE.sent, []);
  const sentAll = (Array.isArray(sentList) ? sentList : []).filter((x) => x && x.d && (x.p || x.a));
  // 내보낸 지 이틀이 넘은 주문은, 이번에 읽은 문자가 그 주문을 내보내기 전에 온 것일 때만 견준다.
  // 시각을 앞으로 당기거나 기억을 지우고 다시 읽으면, 이미 보낸 주문이 새 주문처럼 올라오기 때문이다.
  // (내보낸 시각을 안 적던 예전 기록은 그날 낮 12시에 내보낸 것으로 친다)
  const sentAt = (x) => Number(x.t) || new Date(`${x.d}T12:00:00`).getTime();
  const sinceDay = fmtDate(since);
  const sentBefore = (r) => {
    const p = digitsOf(r.phone).length >= 9 ? hashOf(digitsOf(r.phone)) : null;     // 번호가 같은지
    const a = addrKey(r.address).length >= 8 ? hashOf(addrKey(r.address)) : null;   // 주소가 같은지
    return sentAll.some((x) => ((p !== null && x.p === p) || (a !== null && x.a === a))
      && (x.d >= sinceDay || (r.firstNew > 0 && r.firstNew < sentAt(x))) && likeItems(x.i, r.items));
  };
  let nSent = 0;
  const kept = state.rows.filter((x) => !fresh.includes(x) && !x.exported && x.status !== 'drop' && (x.source === 'held' || x.status === 'hold' || x.wasHeld));
  const used = new Set();
  let nAlready = 0;
  let nMaybe = 0;
  for (const r of fresh.slice()) {
    const twin = kept.find((x) => !used.has(x) && (
      // 처음 읽힌 값이 같고, 그때의 문자가 이번에 읽은 범위에도 들어 있었으면 같은 문자를 다시 읽은 것이다
      // (처음 읽힌 값이 없는 줄, 곧 손으로 넣은 줄이나 아주 예전 판에서 저장된 줄은 말없이 가져가지 않는다.
      //  손으로 넣어 둔 주문과 번호·주소·날짜가 같은 새 문자 주문은 추가 주문일 수 있어서, 아래에서 표시만 붙인다.)
      x.orig && x.orig === r.orig && x.threadKey !== '' && x.threadKey === r.threadKey && (x.seenUpTo === r.seenUpTo || cutAt < x.seenUpTo)));
    if (twin) {
      used.add(twin);
      state.rows.splice(state.rows.indexOf(r), 1);
      fresh.splice(fresh.indexOf(r), 1);
      nAlready += 1;
      continue;
    }
    // 같은 손님의 받아 둔 주문 가운데 같은 주문일 수 있는 것이 있으면 빨간 표시를 붙여 사람이 가리게 한다.
    // 손님이 같아도 출고일이 다르거나 품목이 분명히 다르면 다른 주문으로 보고 표시하지 않는다.
    const like = kept.find((x) => sameCustomer(x, r) && sameShip(x, r) && likeItems(x.items, r.items));
    if (like) {
      r.marks.push('maybe_same');
      r.maybeOf = ensureUid(like); // 어느 주문과 겹치는지 적어 둔다. 그 주문이 빠지거나 나가면 표시도 따라 풀린다.
      r.maybeNote = `${dayLabel(dayOf(like))} ${clean(like.name)} ${clean(like.items).slice(0, 18)}`.replace(/\s+/g, ' ').trim();
      nMaybe += 1;
    } else if (sentBefore(r)) {
      // 이미 엑셀로 내보낸 주문과 번호나 주소가 같고 품목이 비슷하다
      r.marks.push('maybe_sent');
      nSent += 1;
    }
  }
  // 이번 택배 날에 들어간 것을 먼저 보여준다. 없으면 오늘 것, 그것도 없으면 가장 빠른 출고일을 보여준다.
  const freshDays = fresh.map(dayOf);
  const main = freshDays.includes(state.target) ? state.target : freshDays.includes('today') ? 'today' : freshDays.slice().sort()[0];
  if (fresh.length) {
    state.day = main;
    state.tab = fresh.some((r) => dayOf(r) === main && hasRed(r)) ? 'fix' : 'ready';
  }
  saveHeld(); // 다른 날짜에 보낼 주문은 읽자마자 저장해 둔다
  // 오늘 보낼 주문이 하나도 없으면(전부 다른 날짜거나 주문이 아니면) 여기까지 읽은 것으로 기억한다
  const remembered = !stopError && maybeRememberCutoff();
  const nOff = fresh.filter((r) => r.status === 'hold' && isClosed(r.shipDate)).length; // 손님이 택배를 안 보내는 날을 말한 주문
  const tail = (nOff ? ` 택배를 안 보내는 날로 잡힌 주문이 ${nOff}건 있어요. 출고일을 확인해 주세요.` : '')
    + (nAlready ? ` 이미 받아 둔 ${nAlready}건은 다시 넣지 않았어요.` : '')
    + (nMaybe ? ` 이미 받아 둔 주문과 같은 주문일 수 있는 ${nMaybe}건에 빨간 표시를 붙였어요.` : '')
    + (nSent ? ` 이미 내보낸 주문과 같은 주문일 수 있는 ${nSent}건에 빨간 표시를 붙였어요.` : '')
    + (remembered ? ` ${rememberedNote()}` : '');
  showReview();
  if (stopError) {
    toast(stopError.message, true, 9000);
  } else if (fresh.length) {
    // 읽은 주문이 어느 탭으로 몇 건씩 갔는지 알려준다
    const home = main === 'today' || main === state.target; // 이번 택배 날(또는 오늘)에 들어간 것이 있는지
    const nFix = home ? fresh.filter((r) => inDayTab(r, main, 'fix')).length : 0;
    const nReady = home ? fresh.filter((r) => inDayTab(r, main, 'ready')).length : 0;
    const nHeld = fresh.length - nFix - nReady;
    const where = [nFix ? `고칠 주문 ${nFix}건` : '', nReady ? `다 채운 주문 ${nReady}건` : '', nHeld ? `다른 날짜에 보낼 주문 ${nHeld}건` : ''].filter(Boolean).join(', ');
    toast(`주문 ${fresh.length}건을 읽었어요. ${home && main !== 'today' ? `${dayLabel(main)} 택배에 ` : ''}${where}.` + (nSkip ? ` 주문이 아닌 대화 ${nSkip}개는 아래 목록에 있어요.` : '') + (nFail ? ` 읽지 못한 ${nFail}개도 아래에 있어요.` : '') + tail, false, 9000);
  } else if (nFail) {
    toast(`읽지 못했어요. ${state.failed[state.failed.length - 1].message}`, true, 9000);
  } else if (nAlready) {
    toast(`새 주문은 없어요.${tail}`, false, 8000);
  } else if (nSkip) {
    toast('주문을 찾지 못했어요. 아래 "주문이 아니라고 본 대화"에 넣어 뒀으니 눌러서 확인해 보세요.' + tail, true, 9000);
  }
  if (fresh.length || nSkip || nFail) $('#secReview').scrollIntoView({ block: 'start' });
  checkDay(); // 읽는 동안 날짜가 바뀌었으면 지금 올린다
}

/* ---------- 7. 주문 줄 만들기와 확인 표시 ---------- */

// 확인 표시의 이름과 색. red는 꼭 볼 것, yellow는 주의, blue는 알림.
const FLAG = {
  name_missing: ['이름 없음', 'red'],
  phone_invalid: ['전화번호 확인 필요', 'red'],
  addr_missing: ['주소 없음', 'red'],
  addr_short: ['주소 확인 필요', 'red'],
  items_missing: ['품목 없음', 'red'],
  addr_unclear: ['주소 확인 필요', 'red'],
  // AI가 확신이 없다고 한 칸. 어느 칸인지 이름에 적는다. 가릴 수 없을 때만 그냥 '확인 필요'.
  check_items: ['품목 확인 필요', 'red'],
  check_name: ['이름 확인 필요', 'red'],
  check_phone: ['전화번호 확인 필요', 'red'],
  check_date: ['출고일 확인 필요', 'red'],
  check: ['확인 필요', 'red'],
  phone_from_sender: ['보낸 번호로 채움', 'yellow'],
  addr_from_old: ['예전 주소 사용', 'yellow'],
  dup: ['중복 가능', 'yellow'],
  held_overlap: ['미리 받아 둔 주문과 겹침', 'yellow'],
  maybe_same: ['이미 받아 둔 주문일 수 있음', 'red'],
  maybe_sent: ['이미 내보낸 주문일 수 있음', 'red'],
  ship_missed: ['요청한 날 지남', 'yellow'],
  ship_date: ['출고일 지정', 'blue'],
  merged: ['추가 주문 합침', 'blue'],
  held_due: ['미리 받아 둔 주문', 'blue'],
  addr_from_memory: ['지난번 주소', 'yellow'],
};
// 줄이 어디서 읽은 것인지 보여주는 이름
const ORIGIN = { backup: '백업 파일', sms_shot: '문자 캡처', kakao_shot: '카톡 캡처', shot: '캡처', paste: '붙여넣은 글', manual: '직접 입력' };
// 사람이 눌러서 지울 수 있는 표시들 (확인했다는 뜻). 나머지는 칸을 고치면 저절로 사라진다.
const DISMISSABLE = ['addr_unclear', 'check', 'check_items', 'check_name', 'check_phone', 'check_date', 'phone_from_sender', 'addr_from_old', 'ship_date', 'merged', 'held_due', 'addr_from_memory', 'maybe_same', 'maybe_sent', 'ship_missed'];

function newRow(extra) {
  return Object.assign({
    id: state.nextId++, batch: state.runNo, threadKey: '', source: 'manual', origin: 'manual', custKey: '',
    items: '', name: '', phone: '', address: '', boxes: 1,
    shipDate: '', shipNote: '', nickname: '', reason: '',
    marks: [], status: 'today', exported: false, dup: false, heldOverlap: false, snap: null,
    maybeNote: '', maybeOf: '', // 같은 주문일 수 있다고 본 받아 둔 주문이 어느 것인지: 보여줄 글과 그 주문의 이름표
    byRule: false, // 날짜를 말하지 않아서 이번 택배 날로 저절로 들어간 줄인지
    firstNew: 0, // 이 주문을 읽은 새 문자 가운데 가장 먼저 온 것의 시각 (이미 보낸 주문을 다시 읽은 것인지 가리는 데 쓴다)
    orig: '', seenUpTo: 0, // 처음 읽힌 그대로의 값과, 읽을 때 그 대화의 마지막 문자 시각 (같은 문자를 다시 읽었는지 가리는 데 쓴다)
    uid: '', // 저장될 때 붙는 이름표. 파일로 옮겼다가 다시 가져와도 같은 주문인지 알아본다
  }, extra || {});
}

// AI가 읽은 주문 하나를 표의 한 줄로 바꾼다
function rowFromAI(thread, o) {
  const row = newRow({ threadKey: thread.key, source: 'ai', origin: thread.origin || 'backup', custKey: custKeyOf(thread) });
  row.items = clean(o.items);
  row.name = clean(o.recipient_name);
  row.address = clean(o.address).replace(/\s*\n\s*/g, ' ');
  row.boxes = Math.max(1, parseInt(o.box_count, 10) || 1);
  row.nickname = clean(o.nickname);
  row.shipNote = clean(o.ship_note);
  row.reason = clean(o.reason);
  row.marks = (Array.isArray(o.flags) ? o.flags : []).filter((f) => DISMISSABLE.includes(f) && !['maybe_same', 'maybe_sent', 'held_due', 'ship_missed'].includes(f)); // 뒤의 넷은 프로그램이 붙이는 표시다
  // 받는 사람 번호가 문자에 없으면 문자를 보낸 번호를 넣고 표시해 둔다
  const phone = clean(o.recipient_phone);
  if (phone) row.phone = formatPhone(phone);
  else if (isValidPhone(thread.phone)) { row.phone = formatPhone(thread.phone); row.marks.push('phone_from_sender'); }
  // 출고일이 지정된 주문: 날짜가 오늘보다 뒤면 그날까지 맡아 둔다 (코드 안에서는 이 상태를 hold라고 부른다)
  const sd = fixYear(clean(o.ship_date));
  if (isDay(sd)) {
    row.shipDate = sd;
    row.marks.push('ship_date');
    if (sd > todayStr()) row.status = 'hold';
  } else if ((sd || row.shipNote) && !row.marks.includes('check_date')) {
    row.marks.push('check_date'); // 손님이 날짜 얘기를 했는데 출고일을 정하지 못했다 (달력에 없는 날짜를 적은 경우도 같다)
  }
  // 처음 읽힌 그대로의 값을 적어 둔다. 사람이 주소나 출고일을 고친 뒤에도, 같은 문자를 다시 읽으면 같은 주문인지 알아볼 수 있다.
  row.orig = origOf(row);
  row.seenUpTo = Math.max(0, ...(thread.msgs || []).map((m) => (m.dt ? m.dt.getTime() : 0)));
  const newAt = (thread.msgs || []).filter((m) => m.isNew && m.dt).map((m) => m.dt.getTime());
  row.firstNew = newAt.length ? Math.min(...newAt) : 0;
  applyMemory(row);
  placeRow(row);
  return row;
}

/* ---------- 7-0. 택배 마감과 택배 날 ---------- */

const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(clean(v)); // '16:00' 모양인지
// '16:00'을 '오후 4시'로, '16:30'을 '오후 4시 30분'으로 적는다
const timeKo = (v) => { const [h, m] = v.split(':').map(Number); return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${m ? ` ${m}분` : ''}`; };

// 관리 설정이 정한 마감 규칙
function adminRule() {
  const r = config.close || {};
  return { time: isTime(r.time) ? clean(r.time) : '', sat: !!r.sat, sun: !!r.sun, hol: !!r.hol };
}
// 지금 쓰는 마감 규칙: 이 기기에서 따로 정했으면 그것, 아니면 관리 설정의 것. 시각이 비어 있으면 규칙을 쓰지 않는다.
function closeRule() {
  const own = store.getJSON(STORE.close, null);
  if (!own || typeof own !== 'object') return adminRule();
  return { time: isTime(own.time) ? clean(own.time) : '', sat: !!own.sat, sun: !!own.sun, hol: !!own.hol };
}

// 택배를 안 보내는 날인지. day는 '2027-01-01' 모양이다.
function isClosed(day, r = closeRule()) {
  if (!r.time || !isDay(day)) return false;
  const w = new Date(`${day}T00:00:00`).getDay();
  return (r.sat && w === 6) || (r.sun && w === 0) || (r.hol && config.holidays.includes(day));
}

// 지금 읽는 주문이 실릴 택배 날. 마감 전이고 택배를 보내는 날이면 today, 아니면 그다음 택배 날.
// 저녁 방송에서 받은 주문은 다음 날 택배로, 금요일 저녁 것은 월요일 택배로 들어간다.
function autoShipDay() {
  const r = closeRule();
  if (!r.time) return 'today';
  const now = new Date();
  const [h, m] = r.time.split(':').map(Number);
  const passed = now.getHours() * 60 + now.getMinutes() >= h * 60 + m;
  if (!passed && !isClosed(todayStr(), r)) return 'today';
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let i = 0; i < 30; i++) { d.setDate(d.getDate() + 1); if (!isClosed(fmtDate(d), r)) return fmtDate(d); }
  return 'today';
}

// 이번 읽기에 쓸 날: 사람이 골라 뒀으면 그 날, 아니면 저절로 잡은 날.
// 고른 것은 그날 안에만 쓴다. 창을 켜 둔 채 자정을 넘기면 어제 고른 날이 다음 날 밤까지 남아 엉뚱한 날로 들어가기 때문이다.
function readTarget() {
  if (state.readDay && state.readDayOn !== todayStr()) state.readDay = '';
  return state.readDay || autoShipDay();
}

// 목록에 적는 날짜 이름. 택배를 안 보내는 날에는 '휴무'를 붙인다.
const dayOption = (k) => dayLabel(k) + (isClosed(k === 'today' ? todayStr() : k) ? ' 휴무' : '');

// AI가 방금 읽은 주문을 택배 날에 넣는다.
// 날짜를 말하지 않은 주문은 이번 택배 날로 들어간다.
// 손님이 말한 날짜가 오늘이거나 이미 지났는데 오늘 택배에 못 실으면, 이번 택배 날로 넣고 '요청한 날 지남'을 붙인다.
// 손님이 말한 날짜가 택배를 안 보내는 날이면 날짜는 그대로 두고 '출고일 확인 필요'를 붙여 사람이 정하게 한다.
function placeRow(row) {
  if (row.status === 'hold') {
    if (row.shipDate && isClosed(row.shipDate) && !row.marks.includes('check_date')) row.marks.push('check_date');
    return;
  }
  if (state.target === 'today' || (row.shipDate && state.todayOpen)) return;
  if (row.shipDate) row.marks.push('ship_missed');
  row.status = 'hold'; row.shipDate = state.target; row.byRule = true;
}

// '이번에 읽는 주문을 보낼 날' 칸을 그린다. 시간이 지나 마감을 넘기면 저절로 다음 택배 날로 바뀐다.
function renderReadDay() {
  const r = closeRule();
  const auto = autoShipDay();
  const cur = readTarget();
  const sig = JSON.stringify([r, auto, cur, state.readDay, todayStr(), state.demo, config.holidays.length]);
  if (sig === state.readDaySig) return; // 그대로면 다시 그리지 않는다 (목록을 펼쳐 고르는 중일 수 있다)
  state.readDaySig = sig;
  $('#fieldReadDay').hidden = state.demo;
  const keys = ['today'];
  for (let i = 1; i <= 7; i++) { const d = new Date(); d.setDate(d.getDate() + i); keys.push(fmtDate(d)); }
  if (!keys.includes(cur)) keys.push(cur); // 연휴가 길어서 7일보다 먼 날로 잡혔을 때
  const sel = $('#readDay');
  sel.replaceChildren(...keys.map((k) => el('option', { value: k, text: dayOption(k) })));
  sel.value = cur;
  const why = state.readDay ? '직접 고른 날이에요. 새 파일을 올리면 다시 저절로 잡아요.'
    : !r.time ? '설정에서 택배 마감 시각을 정해 두면, 마감이 지나서 읽은 주문은 다음 택배 날로 들어가요.'
    : auto === 'today' ? `오늘 택배 마감(${timeKo(r.time)}) 전이라 오늘로 잡았어요.`
    : isClosed(todayStr(), r) ? '오늘은 택배를 안 보내는 날이라 다음 택배 날로 잡았어요.'
    : `오늘 택배 마감(${timeKo(r.time)})이 지나서 다음 택배 날로 잡았어요.`;
  $('#readDayInfo').textContent = `${why} 손님이 날짜를 말한 주문은 그 날짜로 들어가요.`;
  $('#pasteDay').textContent = `이번에 읽는 주문은 ${dayLabel(cur)} 택배로 들어가요.`;
}

/* ---------- 7-1. 손님 주소 기억 ---------- */

// 손님을 구별하는 열쇠: 문자는 보낸 번호, 카카오톡은 화면 맨 위 이름
function custKeyOf(thread) {
  if (!thread) return '';
  if (isValidPhone(thread.phone)) return thread.phone;
  return thread.label ? `k:${thread.label}` : '';
}

// 이 손님에게 지난번에 보낸 주소들 (최근 것부터, 많아야 3개)
function remembered(row) {
  if (!row.custKey) return [];
  const book = store.getJSON(STORE.book, {});
  return Array.isArray(book[row.custKey]) ? book[row.custKey] : [];
}

// 기억해 둔 주소 하나를 줄에 채운다. 이름과 전화가 비어 있으면 같이 채운다.
function fillFromMemory(row, entry) {
  row.address = entry.address;
  if (!clean(row.name)) row.name = entry.name;
  if (!isValidPhone(row.phone)) row.phone = entry.phone;
  row.marks = row.marks.filter((m) => m !== 'addr_unclear');
  if (!row.marks.includes('addr_from_memory')) row.marks.push('addr_from_memory');
}

// 주소가 빈 줄: 기억한 주소가 딱 하나면 자동으로 채운다. 여러 개면 사람이 고르게 둔다.
function applyMemory(row) {
  if (clean(row.address)) return;
  const list = remembered(row);
  if (list.length === 1) { fillFromMemory(row, list[0]); return; }
  // 주소가 여럿이라 고르게 둘 때도, 기억한 이름이 모두 같으면 이름은 채워 둔다
  if (list.length > 1 && !clean(row.name)) {
    const names = [...new Set(list.map((e) => clean(e.name)).filter(Boolean))];
    if (names.length === 1) row.name = names[0];
  }
}

// 엑셀을 내보낸 줄의 주소를 손님별로 기억한다
function rememberAddresses(rows) {
  if (state.demo) return;
  const book = store.getJSON(STORE.book, {});
  const squash = (a) => clean(a).replace(/\s/g, '');
  for (const r of rows) {
    if (!r.custKey || !clean(r.address)) continue;
    const entry = { name: clean(r.name), phone: formatPhone(r.phone), address: clean(r.address).replace(/\s+/g, ' '), date: todayStr() };
    const list = (Array.isArray(book[r.custKey]) ? book[r.custKey] : []).filter((e) => squash(e.address) !== squash(entry.address));
    list.unshift(entry);
    book[r.custKey] = list.slice(0, 3);
  }
  store.setJSON(STORE.book, book);
}

/* ---------- 7-1. 지난 엑셀로 단골 주소록 채우기 ---------- */

// 엑셀 한 장(줄들의 배열)에서 받는 분의 이름, 전화번호, 주소가 어느 칸인지 찾는다.
// 제목 줄의 글자로 찾고, 제목 줄이 없으면 이 프로그램이 내보내는 순서(품목, 이름, 전화, 주소, 박스)로 본다.
function findBookColumns(rows) {
  const norm = (v) => clean(v).replace(/\s/g, '');
  // 같은 종류의 칸이 여럿이면(보내는 분 전화, 받는 분 전화) '받는/수취/수령/고객'이 붙은 칸을 고른다
  const pick = (cells, test) => {
    const hits = cells.map((c, i) => [norm(c), i]).filter(([c]) => test(c));
    const pref = hits.find(([c]) => /받는|수취|수령|수하|고객/.test(c) && !/보내는|송하|발송/.test(c));
    const plain = hits.find(([c]) => !/보내는|송하|발송/.test(c));
    return (pref || plain || [null, -1])[1];
  };
  for (let h = 0; h < Math.min(rows.length, 15); h++) {
    const cells = rows[h] || [];
    const phone = pick(cells, (c) => /전화|연락처|휴대|핸드폰|HP|TEL/i.test(c));
    const addr = pick(cells, (c) => /주소/.test(c) && !/우편/.test(c));
    if (phone < 0 || addr < 0) continue;
    const name = pick(cells, (c) => /성명|이름|받는분$|받는사람|수취인|수령인|수하인|고객명/.test(c));
    return { head: h, phone, addr, name };
  }
  // 제목 줄을 못 찾았을 때: 셋째 칸이 전화번호처럼 생겼으면 이 프로그램의 순서로 본다
  const looksPhone = (v) => /^0?1\d{8,9}$|^0\d{8,10}$/.test(clean(v).replace(/\D/g, ''));
  if (rows.some((r) => r && looksPhone(r[2]) && clean(r[3]).length >= 6)) return { head: -1, phone: 2, addr: 3, name: 1 };
  return null;
}

// 엑셀에서 숫자로 저장돼 앞의 0이 떨어진 전화번호를 되살린다 (1012345678 → 01012345678)
function phoneDigitsFromCell(v) {
  let d = clean(v).replace(/\D/g, '');
  if (d.startsWith('82') && d.length >= 11) d = '0' + d.slice(2); // +82 10 ... 로 적힌 번호
  if (d && !d.startsWith('0') && d.length >= 8 && d.length <= 10) d = '0' + d;
  return d;
}

// 지난 엑셀 파일들을 읽어서 번호별로 이름과 주소를 기억에 합친다
async function importPastExcel(files) {
  const squash = (a) => clean(a).replace(/\s/g, '');
  const found = {};          // 번호 → 주소 목록
  let nFiles = 0, nRows = 0, nSkipped = 0;
  const unreadable = [];
  for (const file of files) {
    try {
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      // 파일 이름에 날짜(20261201)가 있으면 그 날짜로, 없으면 파일이 마지막으로 바뀐 날로 친다. 최근 주소를 앞에 두는 데 쓴다.
      const m = /(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})/.exec(file.name);
      const date = m ? `${m[1]}-${m[2]}-${m[3]}` : fmtDate(new Date(file.lastModified || Date.now()));
      let usedSheet = false;
      for (const sheetName of book.SheetNames) {
        const rows = XLSX.utils.sheet_to_json(book.Sheets[sheetName], { header: 1, raw: false, defval: '' });
        const col = findBookColumns(rows);
        if (!col) continue;
        usedSheet = true;
        for (const r of rows.slice(col.head + 1)) {
          if (!r || !r.some((c) => clean(c))) continue; // 빈 줄
          const digits = phoneDigitsFromCell(r[col.phone]);
          const address = clean(r[col.addr]).replace(/\s+/g, ' ');
          if (!isValidPhone(digits) || address.length < 6) { nSkipped += 1; continue; }
          nRows += 1;
          const entry = { name: col.name >= 0 ? clean(r[col.name]).slice(0, 60) : '', phone: formatPhone(digits), address: address.slice(0, 300), date };
          const list = found[digits] || (found[digits] = []);
          const same = list.find((e) => squash(e.address) === squash(address));
          if (same) { if (date > same.date) { same.date = date; if (entry.name) same.name = entry.name; } } else list.push(entry);
        }
      }
      if (usedSheet) nFiles += 1; else unreadable.push(file.name);
    } catch (e) {
      unreadable.push(file.name);
    }
  }
  // 손님마다 최근 주소부터 3개만 남겨서 기억에 합친다
  for (const key of Object.keys(found)) found[key] = found[key].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  const people = Object.keys(found).length;
  const changed = mergeBook(found, 50000);
  if (changed < 0) return { full: true, nFiles, nRows, nSkipped, people, unreadable };
  // 지금 화면에 주소가 빈 줄이 있으면 바로 채워 본다
  let filled = 0;
  for (const row of state.rows) {
    if (row.exported || row.status === 'drop' || clean(row.address)) continue;
    applyMemory(row);
    if (clean(row.address)) filled += 1;
  }
  if (filled) { saveHeld(); recomputeCross(); renderRows(); renderBar(); }
  renderBookInfo();
  return { nFiles, nRows, nSkipped, people, changed, filled, unreadable };
}

// 설정 창에 기억한 손님이 몇 명인지 적는다
function renderBookInfo() {
  const n = Object.keys(store.getJSON(STORE.book, {})).length;
  $('#bookInfo').textContent = n ? `지금 기억한 손님 ${n}명` : '아직 기억한 손님이 없어요';
}

function applyResult(thread, result) {
  const orders = Array.isArray(result.orders) ? result.orders : [];
  if (!orders.length) { state.skipped.push({ thread, summary: clean(result.summary) }); return; }
  if (thread.shots && thread.batch) { applyShotsResult(thread, orders); return; }
  for (const o of orders) state.rows.push(rowFromAI(thread, o));
}

// 캡처 묶음의 결과: 손님 번호가 같은 주문끼리 묶어서, 그 손님의 캡처 사진을 원문으로 연결한다
function applyShotsResult(batch, orders) {
  const groups = new Map();
  for (const o of orders) {
    const phone = normalizeNumber(o.customer_phone).phone;
    const label = clean(o.customer_label);
    // 번호가 있으면 번호로, 없으면(카카오톡) 화면 맨 위 이름으로 같은 손님을 묶는다
    const key = phone || label || `모름-${groups.size}`;
    if (!groups.has(key)) groups.set(key, { phone, label, type: clean(o.screen_type), orders: [], screens: new Set() });
    const g = groups.get(key);
    g.orders.push(o);
    for (const n of Array.isArray(o.screens) ? o.screens : []) if (batch.shots[n - 1]) g.screens.add(n - 1);
  }
  for (const g of groups.values()) {
    // AI가 캡처 번호를 안 적었으면 묶음 전체를 보여준다
    const shots = g.screens.size ? [...g.screens].sort((a, b) => a - b).map((i) => batch.shots[i]) : batch.shots;
    const origin = g.type === 'kakao' ? 'kakao_shot' : g.type === 'sms' ? 'sms_shot' : 'shot';
    const child = { key: `shot-${SESSION}-${state.nextId++}`, phone: g.phone, label: g.label, origin, dual: false, paste: true, shots, msgs: [], newIn: 0 };
    state.threads.push(child);
    for (const o of g.orders) {
      const row = rowFromAI(child, o);
      // 카카오톡처럼 번호 없이 이름만 보이는 손님은 그 이름을 닉네임 자리에 보여줘서 누구인지 알 수 있게 한다
      if (!g.phone && g.label && !row.nickname) row.nickname = g.label;
      state.rows.push(row);
    }
  }
}

// 줄 하나에 붙일 확인 표시를 계산한다
function flagsOf(row) {
  const f = [];
  if (!clean(row.name)) f.push('name_missing');
  if (!isValidPhone(row.phone)) f.push('phone_invalid');
  if (!clean(row.address)) f.push('addr_missing');
  else if (!looksLikeAddress(row.address)) f.push('addr_short');
  if (!clean(row.items)) f.push('items_missing');
  if (row.dup) f.push('dup');
  if (row.heldOverlap && !row.marks.includes('maybe_same')) f.push('held_overlap'); // 빨간 표시가 이미 같은 뜻이면 겹쳐 붙이지 않는다
  // 주소 칸이 비었거나 짧다는 표시가 이미 있으면 AI의 '주소 확인'은 겹치니 뺀다
  const addrFlagged = f.includes('addr_short') || f.includes('addr_missing');
  // 칸이 비었거나 모양이 틀렸다는 표시가 이미 있으면, 같은 칸의 'AI가 확신 없음' 표시는 겹치니 뺀다
  const covered = {
    addr_unclear: addrFlagged,
    check_items: f.includes('items_missing'),
    check_name: f.includes('name_missing'),
    check_phone: f.includes('phone_invalid'),
  };
  for (const m of row.marks) if (FLAG[m] && !f.includes(m) && !covered[m]) f.push(m);
  return f;
}
const hasRed = (row) => flagsOf(row).some((k) => FLAG[k][1] === 'red');
// 줄이 어느 탭에 들어가는지 가린다. '고칠 주문'과 '다 채운 주문'은 둘 다 오늘 출고할 줄이고,
// 빨간 표시(빈칸, 전화번호·주소 확인, 확인 필요)가 하나라도 있으면 고칠 주문이다.
// 줄이 날짜 줄의 어느 칸에 속하는지: 오늘 보낼 주문이면 today, 날짜를 안 정했으면 none, 아니면 그 출고일
const dayOf = (row) => (row.status === 'hold' ? (row.shipDate || 'none') : 'today');
// 날짜 줄과 출고일 칸에 적는 짧은 이름: "오늘 12/11(금)", "내일 12/12(토)", "12/14(월)", "날짜 미정"
function dayLabel(key) {
  if (key === 'none') return '날짜 미정';
  const d = key === 'today' ? new Date() : new Date(`${key}T00:00:00`);
  const short = `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
  if (key === 'today') return `오늘 ${short}`;
  const diff = Math.round((d - new Date(`${todayStr()}T00:00:00`)) / 86400000);
  if (diff >= 180) return `${String(d.getFullYear()).slice(2)}년 ${short}`; // 반년 넘게 남은 날짜는 올해 날짜와 헷갈리지 않게 연도를 붙인다
  return (diff === 1 ? '내일 ' : '') + short;
}
// 출고일이 지났는데 아직 안 나간 주문인지
const isLate = (row) => row.status === 'today' && !row.exported && !!row.shipDate && row.shipDate < todayStr();

// 이미 엑셀로 내보낸 줄은 '내보냄' 탭에만 보인다.
const inTab = (row, tab) => {
  if (tab === 'hold' || tab === 'drop') return row.status === tab;
  if (tab === 'sent') return row.exported && row.status === 'today';
  return row.status === 'today' && !row.exported && hasRed(row) === (tab === 'fix');
};

// 그 날짜의 '고칠 주문'(fix)이나 '다 채운 주문'(ready) 탭에 들어가는 줄인지. 어느 날짜를 보든 두 탭으로 나뉜다.
const inDayTab = (row, day, tab) => row.status !== 'drop' && !row.exported && dayOf(row) === day && hasRed(row) === (tab === 'fix');
// 그 날짜를 열 때 먼저 보여줄 탭: 고칠 것이 있으면 고칠 주문, 없으면 다 채운 주문. 오늘 것을 다 내보냈으면 내보냄.
const firstTab = (day) => {
  const rows = dayRows(day);
  if (rows.length) return rows.some(hasRed) ? 'fix' : 'ready';
  return day === 'today' && state.rows.some((r) => inTab(r, 'sent')) ? 'sent' : 'fix';
};

// 줄끼리 비교해야 알 수 있는 표시: 같은 번호·같은 주소가 두 번 있는지, 미리 받아 둔 주문과 같은 손님인지
function recomputeCross() {
  // '이미 받아 둔 주문일 수 있음' 표시는 겹친다던 상대 주문이 아직 남아 있을 때만 뜻이 있다.
  // 상대가 빠졌으면 표시를 거두고, 상대가 엑셀로 나갔으면 '이미 내보낸 주문일 수 있음'으로 바꾼다.
  for (const r of state.rows) {
    if (!r.maybeOf || !r.marks.includes('maybe_same')) continue;
    const twin = state.rows.find((x) => x !== r && x.uid === r.maybeOf);
    if (twin && twin.status !== 'drop' && !twin.exported) continue;
    const wentOut = twin ? twin.exported : sentUids().has(r.maybeOf);
    r.marks = r.marks.filter((m) => m !== 'maybe_same');
    if (wentOut && !r.marks.includes('maybe_sent')) r.marks.push('maybe_sent');
    r.maybeOf = ''; r.maybeNote = '';
  }
  const seen = new Map();
  // 다른 날짜로 맡아 둔 줄이거나 거기서 올라온 줄. 마감이 지나서 이번 택배 날로 저절로 들어간 줄은 '오늘 주문'과 같게 본다.
  const heldish = (y) => !y.byRule && (y.source === 'held' || y.status === 'hold');
  for (const r of state.rows) {
    r.dup = false;
    // 같은 대화에서 한 줄은 다른 날짜로 맡아 둔 것이고 다른 줄은 아닌데, 둘이 서로 다른 때에 읽힌 경우에 표시한다.
    // (한 번에 읽혀 나온 '오늘 것 하나, 금요일 것 하나'는 손님이 따로 주문한 것이라 표시하지 않는다)
    r.heldOverlap = r.status !== 'drop' && !r.exported && r.threadKey !== '' &&
      state.rows.some((x) => x !== r && x.threadKey === r.threadKey && x.status !== 'drop' && !x.exported && heldish(x) !== heldish(r) && x.batch !== r.batch);
    if (r.status === 'drop') continue;
    const who = clean(r.phone).replace(/\D/g, '') + '|' + clean(r.address).replace(/\s/g, '');
    if (who.length < 12) continue;
    const k = `${dayOf(r)}|${who}`; // 같은 날 나가는 것끼리만 견준다
    if (seen.has(k)) { r.dup = true; seen.get(k).dup = true; } else seen.set(k, r);
  }
}

/* ---------- 8. 다른 날짜에 보낼 주문의 저장과 불러오기 ---------- */

// 원문 대화를 조금 떼어 같이 저장한다 (다음 백업 파일에 그 대화가 없어도 볼 수 있게)
function snapOf(row) {
  const t = state.threads.find((x) => x.key === row.threadKey);
  if (!t) return row.snap || null;
  return t.msgs.slice(-30).map((m) => ({ dir: m.dir, t: m.dt.getTime(), body: m.body, isNew: m.isNew }));
}

// 줄에 이름표가 없으면 붙인다
const ensureUid = (r) => r.uid || (r.uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

// 줄 하나를 저장해 둘 모양으로 바꾼다
function heldEntry(r) {
  ensureUid(r);
  return {
    uid: r.uid,
    items: r.items, name: r.name, phone: r.phone, address: r.address, boxes: r.boxes,
    shipDate: r.shipDate, shipNote: r.shipNote, nickname: r.nickname, reason: r.reason,
    marks: r.marks.filter((m) => m !== 'held_due'), threadKey: r.threadKey, status: r.status, snap: snapOf(r),
    origin: r.origin, custKey: r.custKey, orig: r.orig || '', seenUpTo: r.seenUpTo || 0, maybeNote: r.maybeNote || '', maybeOf: r.maybeOf || '',
  };
}

// 다른 날짜에 보낼 주문을 브라우저 저장소에 적어 둔다.
// 맡아 둔 줄은 모두 적고, 출고일이 돼서 올라온 줄은 엑셀로 내보낼 때까지 같이 적어 둔다(창을 닫아도 빠지지 않게).
function saveHeld() {
  if (state.demo) return;
  syncHeldFromStorage(false); // 다른 창이 그사이 넣거나 지운 주문을 먼저 받아들인다 (통째로 덮어써서 지우지 않게)
  // 손으로 넣었는데 아직 아무것도 안 적은 줄은 저장하지 않는다 (창을 닫으면 빈 주문이 남지 않게)
  const blank = (r) => r.source === 'manual' && !clean(r.items) && !clean(r.name) && !clean(r.address);
  for (const r of state.rows) if (r.status === 'hold' && !blank(r)) r.wasHeld = true;
  const list = state.rows
    .filter((r) => !r.exported && r.status !== 'drop' && !blank(r) && (r.source === 'held' || r.status === 'hold' || r.wasHeld))
    .map(heldEntry);
  let ok = store.set(STORE.held, JSON.stringify(list) + HELD_MARK);
  // 저장 공간이 모자라면 같이 적던 대화 조각을 빼고 주문만이라도 적어 본다
  let slim = false;
  if (!ok) { ok = store.set(STORE.held, JSON.stringify(list.map((h) => Object.assign({}, h, { snap: null }))) + HELD_MARK); slim = ok; }
  state.saveFailed = !ok;
  if (ok) {
    // 실제로 적힌 것만 '저장소에서 본 것'으로 친다. 못 적은 주문을 본 것으로 치면 다음에 '다른 창이 지운 것'으로 잘못 보고 지우게 된다.
    state.heldSeen = new Set(list.map((h) => h.uid));
    state.saveWarned = false;
    state.sawForeign = false;
  } else if (!state.saveWarned) {
    state.saveWarned = true;
    toast('브라우저 저장 공간이 가득 차서 받아 둔 주문을 저장하지 못했어요. 창을 닫으면 사라질 수 있으니, 설정의 "기록 옮기기"에서 파일로 내보내 두세요.', true, 15000);
  }
  if (slim && !state.snapWarned) {
    state.snapWarned = true;
    toast('저장 공간이 모자라서 대화 내용은 빼고 주문만 저장했어요. 다시 열면 "대화 보기"가 비어 보일 수 있어요. 설정의 "저장된 것 지우기"로 자리를 비워 주세요.', true, 12000);
  }
  if (state.foreignWrite) {
    state.foreignWrite = false;
    if (ok) warnOldTab(state.foreignCleared, state.foreignFlagged);
    state.foreignCleared = false; state.foreignFlagged = 0;
  }
}

// 예전 판 창이 열려 있다고 화면 위에 알린다. 누를 때까지 남아 있다 (뒤에 있던 창으로 돌아왔을 때도 보이게).
function warnOldTab(cleared, nFlag) {
  $('#oldTabText').textContent = cleared
    ? '브라우저 저장소가 다른 곳에서 비워져서, 이 창이 가진 받아 둔 주문을 다시 저장했어요.'
    : '다른 탭에 예전 버전의 프로그램이 열려 있어요. 그 탭이 이 창의 주문을 지우려던 것은 되살려 놨어요. 예전 탭에서 고친 것은 반영되지 않으니, 예전 탭은 닫아 주세요.'
      + (nFlag ? ` 예전 탭에서 이미 내보냈을 수 있는 주문 ${nFlag}건에는 빨간 표시를 붙였어요.` : '');
  $('#oldTabNote').hidden = false;
  // 표를 보느라 아래로 내려가 있으면 위의 안내가 안 보이니, 잠깐 뜨는 알림으로도 알려준다 (1분에 한 번)
  if (Date.now() - state.oldTabWarnedAt > 60000) {
    state.oldTabWarnedAt = Date.now();
    toast(cleared ? '브라우저 저장소가 비워져서 받아 둔 주문을 다시 저장했어요. 화면 맨 위의 안내를 봐 주세요.' : '다른 탭에 예전 버전의 프로그램이 열려 있어요. 화면 맨 위의 안내를 봐 주세요.', true, 10000, 'oldtab');
  }
}

// 이 기기에서 이미 엑셀로 내보낸 주문의 이름표들
const sentUids = () => { const list = store.getJSON(STORE.sent, []); return new Set((Array.isArray(list) ? list : []).map((x) => x && x.u).filter(Boolean)); };

// 같은 브라우저에 창을 둘 열어 둔 경우: 다른 창이 저장소에 넣거나 지운 주문을 이 창의 목록에 맞춘다. 바뀐 것이 있으면 true.
// takeEdits가 참이면(다른 창이 방금 저장했다는 신호를 받았을 때) 같은 주문의 고친 내용도 받아 온다.
function syncHeldFromStorage(takeEdits) {
  if (state.demo) return false;
  const raw = store.get(STORE.held, '');
  let list;
  try { list = raw ? JSON.parse(raw) : []; } catch (e) { return false; }
  if (!Array.isArray(list)) return false;
  // 글 끝에 이 판의 표시가 없으면 예전 판 창이 자기 목록으로 통째로 덮어쓴 것이다 (예전 판은 다른 창의 주문을 모른다).
  // 읽는 중이나 예시 화면이라 그 신호를 바로 못 맞췄던 경우(sawForeign)도 같게 다룬다.
  // 그때는 이 창의 주문을 지우거나 되돌리지 않는다. 저쪽에만 있는 주문만 받아 오고, 곧 다시 저장해서 되살린다.
  const cleared = !raw && state.heldSeen.size > 0; // 저장소가 통째로 비워졌다
  const foreign = state.sawForeign || cleared || (!!raw && !raw.endsWith(HELD_MARK));
  const inStore = new Map(list.filter((h) => h && h.uid).map((h) => [h.uid, h]));
  const sent = sentUids();
  const noDue = (m) => (Array.isArray(m) ? m : []).filter((k) => k !== 'held_due');
  let changed = false;
  for (const r of state.rows.slice()) {
    if (!r.uid || r.exported || r.status === 'drop') continue;
    const gone = state.heldSeen.has(r.uid) && !inStore.has(r.uid); // 이 창이 마지막으로 봤을 때는 있었는데 지금은 없다
    if (foreign) {
      if (!gone) continue;
      // 예전 판 창의 목록에서 빠진 주문: 거기서 엑셀로 내보낸 것일 수 있다.
      // 내보낸 기록이 있으면 뺀다. 기록이 없으면(아주 예전 판은 기록을 안 남긴다) 빨간 표시를 붙여 사람이 가리게 한다.
      // 이 창에서 새로 받은 주문은 예전 판 창이 애초에 모르는 것이라 표시하지 않는다.
      if (sent.has(r.uid)) { state.rows.splice(state.rows.indexOf(r), 1); changed = true; }
      else if (r.fromStore && !cleared && !state.oldFlagged.has(r.uid)) {
        state.oldFlagged.add(r.uid);
        if (!r.marks.includes('maybe_sent')) { r.marks.push('maybe_sent'); state.foreignFlagged += 1; changed = true; }
      }
      continue;
    }
    // 이 창의 마지막 저장이 실패했으면 저장소 값이 이 창보다 옛것이다. 이 창의 줄을 지우거나 옛 값으로 되돌리지 않는다.
    if (state.saveFailed) continue;
    if (gone) { state.rows.splice(state.rows.indexOf(r), 1); changed = true; continue; } // 다른 창에서 내보냈거나 지운 주문이다
    if (takeEdits && inStore.has(r.uid)) {
      // 다른 창이 고친 내용을 받아 온다. 전화번호는 숫자만 견주고(모양만 다른 것은 같은 것), '미리 받아 둔 주문' 표시는 이 창의 것을 그대로 둔다.
      const h = inStore.get(r.uid);
      const ship = isDay(h.shipDate) && h.shipDate >= '2020-01-01' ? h.shipDate : '';
      // 저장소에 '맡아 둠'으로 적혀 있어도 출고일이 오늘이거나 지났으면 '오늘 보낼 것'으로 읽는다 (불러올 때와 같은 규칙).
      // 창을 열면서 출고일이 된 주문을 오늘 목록에 올린 것은 저장소에 아직 안 적혀 있을 수 있다.
      // 그 차이를 다른 창이 되돌린 것으로 잘못 보고 '맡아 둠'으로 내리면, 주문이 오늘 목록에서 사라진다.
      const st = h.status === 'today' || (ship && ship <= todayStr()) ? 'today' : 'hold';
      const key = (x, status, shipDate) => JSON.stringify([clean(x.items), clean(x.name), digitsOf(x.phone), clean(x.address), Number(x.boxes) || 1, shipDate, status, noDue(x.marks)]);
      if (key(h, st, ship) !== key(r, r.status, r.shipDate)) {
        // 이 창에 '미리 받아 둔 주문' 표시가 있었거나, 다른 창에서 오늘로 올라온 주문이면 그 표시를 붙인다
        const hadDue = r.marks.includes('held_due') || (st === 'today' && r.status === 'hold');
        Object.assign(r, {
          items: clean(h.items), name: clean(h.name), phone: digitsOf(h.phone) === digitsOf(r.phone) ? r.phone : clean(h.phone), address: clean(h.address),
          boxes: Number(h.boxes) || 1, shipDate: ship, status: st, marks: hadDue ? noDue(h.marks).concat('held_due') : noDue(h.marks),
          wasHeld: true, maybeOf: h.maybeOf || '', maybeNote: h.maybeNote || '',
        });
        changed = true;
      }
    }
  }
  // 저장소에는 있는데 이 창이 본 적 없는 것은 다른 창에서 새로 받아 둔 주문이다 (이미 엑셀로 내보낸 주문은 받지 않는다)
  const mine = new Set(state.rows.map((r) => r.uid).filter(Boolean));
  for (const [uid, h] of inStore) {
    if (!mine.has(uid) && !state.heldSeen.has(uid) && !sent.has(uid)) { state.rows.push(rowFromHeld(h)); changed = true; }
  }
  if (foreign) { state.foreignWrite = true; state.foreignCleared = cleared && !state.sawForeign; } else state.heldSeen = new Set(inStore.keys());
  return changed || foreign;
}

// 저장해 둔 모양에서 줄을 다시 만든다. 출고일이 됐으면 오늘 출고 쪽으로 올린다.
function rowFromHeld(h) {
  const row = newRow(Object.assign({}, h, { source: 'held', marks: Array.isArray(h.marks) ? h.marks.slice() : [] }));
  row.fromStore = true; // 저장소에서 불러온 줄 (이 창에서 방금 받은 줄과 가리는 데 쓴다)
  if (row.shipDate && (!isDay(row.shipDate) || row.shipDate < '2020-01-01')) row.shipDate = ''; // 말이 안 되는 날짜가 저장돼 있으면 날짜를 지운다
  const due = (row.shipDate && row.shipDate <= todayStr()) || h.status === 'today';
  row.status = due ? 'today' : 'hold';
  if (due) row.marks.push('held_due');
  return row;
}

// 맡아 둔 주문 가운데 출고일이 된 것을 오늘 보낼 주문으로 올린다. 올린 건수를 돌려준다.
// 화면을 연 채로 날짜가 바뀌는 경우가 있어서, 화면으로 돌아올 때와 읽기·내보내기 직전에도 부른다.
function raiseDueHeld() {
  if (state.demo) return 0;
  const due = state.rows.filter((r) => r.status === 'hold' && r.shipDate && r.shipDate <= todayStr());
  for (const r of due) { r.status = 'today'; r.wasHeld = true; if (!r.marks.includes('held_due')) r.marks.push('held_due'); }
  if (due.length) { state.lastRaised = due; saveHeld(); }
  return due.length;
}

// 열어 둔 채 날짜가 바뀌었으면 출고일이 된 주문을 올리고, 날짜 줄의 '오늘' 글자도 새 날짜로 고친다
function checkDay() {
  if (todayStr() === state.todayKey || state.reading) return; // 읽는 중이면 다음 차례에 다시 본다
  state.todayKey = todayStr();
  if (!raiseDueAndShow() && !$('#secReview').hidden) { renderRows(true); renderBar(); }
}

// 위 함수를 부르고, 올라온 것이 있으면 화면을 새로 그리고 알려준다
function raiseDueAndShow() {
  const n = raiseDueHeld();
  if (!n) return 0;
  if ($('#secReview').hidden) { autoTab(); showReview(); }
  else { recomputeCross(); renderRows(true); renderBar(); }
  toast(`출고일이 된 주문 ${n}건이 오늘 목록에 올라왔어요.`, false, 8000);
  return n;
}

// 저장해 둔 다른 날짜 주문을 불러온다
function loadHeld() {
  const raw = store.get(STORE.held, '');
  let list;
  try { list = raw ? JSON.parse(raw) : []; } catch (e) { list = []; }
  if (!Array.isArray(list)) return;
  const sent = sentUids();
  // 이미 엑셀로 내보낸 주문은 저장소에 남아 있어도(예전 판 창이 되살려 놓은 경우) 불러오지 않는다
  for (const h of list) if (!(h && h.uid && sent.has(h.uid))) state.rows.push(rowFromHeld(h));
  state.heldSeen = new Set(list.map((h) => h && h.uid).filter(Boolean));
  // 예전 판이 적어 둔 것이면 이 판의 표시를 붙여 둔다 (그래야 뒤에 예전 판 창이 덮어쓴 것과 가릴 수 있다)
  if (raw && !raw.endsWith(HELD_MARK)) store.set(STORE.held, raw + HELD_MARK);
}

// 처음 읽힌 값을 한 줄 글자로 묶는다: 전화번호 숫자, 띄어쓰기를 뺀 주소, 출고일, 띄어쓰기를 뺀 품목
const origOf = (r) => [clean(r.phone).replace(/\D/g, ''), clean(r.address).replace(/\s/g, ''), clean(r.shipDate), clean(r.items).replace(/\s/g, '')].join('|');
// 2026-12-14 같은 모양이고 실제로 있는 날짜인지
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(new Date(`${v}T00:00:00`).getTime()) && fmtDate(new Date(`${v}T00:00:00`)) === v; // 2월 31일 같은 없는 날짜도 거른다
// 견주기에 쓰는 도우미들
// 연말에 한 해씩 어긋난 연도를 바로잡는다. 손님은 "1월 5일"처럼 연도 없이 말해서 AI가 연도를 잘못 적을 수 있다.
// 올해로 잘못 적힌 1월 날짜는 이미 지난 날짜가 돼서 오늘 보낼 주문에 섞인다. 반년 넘게 지난 날짜는 한 해 뒤로 읽는다.
// 거꾸로 내년으로 잘못 적힌 12월 31일은 1년 뒤로 숨어서 빠진다. 1년 넘게 남은 날짜는 한 해 앞으로 읽는다.
function fixYear(day) {
  if (!isDay(day)) return day;
  const half = new Date(); half.setDate(half.getDate() - 180);
  const d = new Date(`${day}T00:00:00`);
  for (let i = 0; i < 3 && d < half; i++) d.setFullYear(d.getFullYear() + 1);
  const today = new Date(`${todayStr()}T00:00:00`);
  for (let i = 0; i < 3; i++) {
    const back = new Date(d); back.setFullYear(back.getFullYear() - 1);
    if (back < today) break;
    d.setTime(back.getTime());
  }
  return fmtDate(d);
}
const digitsOf = (v) => clean(v).replace(/\D/g, '');
const squash = (v) => clean(v).replace(/\s/g, '');
const hashOf = (text) => { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0; return h.toString(36); };
// 주소를 견주기 좋게 다듬는다: 띄어쓰기와 쉼표·붙임표 같은 부호를 빼고, 숫자 뒤의 동·호·번지·층도 뺀다
// ("5, 5동 5호"와 "5 5동 5호", "101동 202호"와 "101-202"가 같아진다)
const addrKey = (v) => clean(v).replace(/[\s,.·()\[\]\-_\/~]/g, '').replace(/(\d)(동|호|번지|층)/g, '$1');
// 품목에서 수량과 단위를 뺀 이름만 남긴다: "절단꽃게 2kg" -> "절단꽃게"
const itemWords = (v) => clean(v).replace(/\d+(\.\d+)?\s*(kg|키로|킬로|그램|g|개|박스|마리|미|통|팩|봉|세트|인분|판|호)?/gi, '').replace(/[\s.,()\/+\-xX*·]/g, '');
// 두 품목이 같은 물건일 수 있는지: 한쪽이 비었거나, 이름이 서로를 품거나, 글자가 대부분 겹치면 그렇다고 본다
const likeItems = (a, b) => {
  const x = itemWords(a), y = itemWords(b);
  if (!x || !y || x.includes(y) || y.includes(x)) return true;
  // 글자 순서가 달라도("절단꽃게"와 "꽃게절단") 짧은 쪽 글자의 대부분이 긴 쪽에 들어 있으면 같은 물건으로 본다
  const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
  const pool = [...longer];
  let hit = 0;
  for (const ch of shorter) { const i = pool.indexOf(ch); if (i >= 0) { hit += 1; pool.splice(i, 1); } }
  return hit / [...shorter].length >= 0.75;
};
// 받아 둔 줄 x와 새 줄 r이 같은 손님인지: 같은 대화, 같은 전화번호, 같은 카톡 이름, 같은 주소 가운데 하나라도 맞으면 그렇다
const sameCustomer = (x, r) => {
  const pd = digitsOf(r.phone), ad = addrKey(r.address);
  return (x.threadKey !== '' && x.threadKey === r.threadKey)
    || (pd.length >= 9 && digitsOf(x.phone) === pd)
    || (!!r.custKey && x.custKey === r.custKey)
    || (ad.length >= 8 && (addrKey(x.address) === ad || addrKey(String(x.orig || '').split('|')[1] || '') === ad));
};
// 출고일이 같은지: 날짜가 없거나 지났으면 '오늘'로 친다. 받아 둔 줄은 지금 날짜와 처음 읽힌 날짜 둘 다와 견준다.
const shipKey = (v) => (!clean(v) || clean(v) <= todayStr() ? 'today' : clean(v));
const origShip = (r) => (r.orig ? shipKey(String(r.orig).split('|')[2]) : null); // 처음 읽힌 출고일 (없으면 견주지 않는다)
// 두 줄의 출고일이 같은지. 지금 날짜와 처음 읽힌 날짜 가운데 하나라도 맞으면 같은 것으로 본다.
const sameShip = (x, r) => [shipKey(r.shipDate), origShip(r)].some((a) => a !== null && (a === shipKey(x.shipDate) || a === origShip(x)));

// 엑셀로 내보낸 주문의 이름표를 적어 둔다. 보관해 둔 기록 파일을 다시 가져왔을 때 이미 나간 주문을 되살리지 않으려는 것이다.
function rememberSent(rows) {
  if (state.demo) return;
  const limit = new Date(); limit.setDate(limit.getDate() - 120); // 이름표는 넉 달 동안 둔다
  const near = new Date(); near.setDate(near.getDate() - 30);     // 번호·주소 표는 한 달 둔다 (지난 문자를 다시 읽었을 때 알아보려고)
  const old = store.getJSON(STORE.sent, []);
  const list = [];
  for (const x of (Array.isArray(old) ? old : [])) {
    if (!x || !x.d) continue;
    if (x.d >= fmtDate(near)) list.push(x);
    else if (x.u && x.d >= fmtDate(limit)) list.push({ u: x.u, d: x.d });
  }
  // 번호와 주소는 그대로 적지 않고 섞은 글자로 적는다. 번호만 같거나 주소만 같아도 알아볼 수 있게 따로 적는다.
  for (const r of rows) list.push({ u: r.uid || '', d: todayStr(), t: Date.now(), p: hashOf(digitsOf(r.phone)), a: hashOf(addrKey(r.address)), i: itemWords(r.items).slice(0, 40) });
  if (!store.setJSON(STORE.sent, list.slice(-3000))) warnMeta();
}

// 읽은 시각이나 내보낸 기록을 못 적었다고 한 번 알린다
function warnMeta() {
  if (state.metaWarned) return;
  state.metaWarned = true;
  toast('브라우저 저장 공간이 가득 차서 읽은 시각이나 내보낸 기록을 저장하지 못했어요. 다음에 같은 문자가 다시 읽힐 수 있으니, 설정의 "저장된 것 지우기"로 자리를 비워 주세요.', true, 15000);
}

// 읽은 시각을 스스로 넘겼을 때 알림에 붙이는 말. 오늘 보낼 주문이 남아 있으면(모두 저장된 것들) 없다고 말하지 않는다.
const rememberedNote = () => (state.rows.some((r) => r.status === 'today' && !r.exported)
  ? '남은 주문이 모두 저장돼 있어서 여기까지 읽은 것으로 기억했어요.' : '오늘 보낼 주문이 없어서 여기까지 읽은 것으로 기억했어요.');

// 오늘 보낼 주문이 하나도 없으면 엑셀을 내보내지 않아도 여기까지 읽은 것으로 기억한다.
// 그래야 다른 날짜 주문만 들어온 날의 다음 날에 같은 문자를 또 읽지 않는다.
// 넘기면 주문이 빠질 수 있는 경우에는 넘기지 않는다: 저장되지 않은 오늘 주문이 있을 때, 읽지 못했거나 아직 안 읽은 대화가 있을 때,
// 받아 둔 주문을 저장하지 못했을 때, 새 파일을 올리면서 내보내지 않은 주문을 화면에서 비운 적이 있을 때.
function maybeRememberCutoff() {
  if (state.demo || !state.fileNewest || !state.messages.length) return false;
  if (state.failed.length || state.saveFailed || state.unsavedDropped) return false;
  if (candidates().some((t) => !state.readKeys.has(t.key))) return false;
  if (state.rows.some((r) => r.source === 'ai' && r.status === 'today' && !r.exported && !r.wasHeld)) return false;
  if (savedCutoff() >= state.fileNewest.getTime()) return false; // 이미 넘어가 있다
  return rememberCutoff();
}

// 폰과 PC의 시계가 조금 다를 수 있어서, 지금보다 10분까지 뒤인 시각은 앞날로 치지 않는다.
const CLOCK_SLACK = 10 * 60000;
// 기억해 둔 시각. 지금보다 앞날로 적혀 있으면 잘못 기억한 것이라 없는 것으로 친다 (그대로 믿으면 그날까지 새 주문이 하나도 안 읽힌다).
const savedCutoff = () => { const v = Number(store.get(STORE.cutoff, '')) || 0; return v > Date.now() + CLOCK_SLACK ? 0 : v; };
// 기억해 둔 시각이 없을 때 쓰는 처음 값: 파일에서 가장 최근 문자의 전날 낮 12시.
// 마지막으로 엑셀을 내보낸 지 며칠 지났으면 그 내보낸 날의 전날 낮 12시로 더 당긴다 (주말에 온 주문이 말없이 빠지지 않게).
function firstCutoff() {
  const d = new Date(state.fileNewest);
  const list = store.getJSON(STORE.sent, []);
  const last = (Array.isArray(list) ? list : []).map((x) => (x && isDay(x.d) ? x.d : '')).sort().pop() || '';
  if (last && last < fmtDate(d)) d.setTime(new Date(`${last}T00:00:00`).getTime());
  d.setDate(d.getDate() - 1); d.setHours(12, 0, 0, 0);
  return d;
}

// 어디까지 읽었는지 기억한다. 예전 백업을 올렸더라도 이미 기억한 시각보다 앞으로는 가지 않는다.
function rememberCutoff() {
  if (state.demo || !state.fileNewest) return false;
  const next = Math.max(savedCutoff(), state.fileNewest.getTime());
  const ok = store.set(STORE.cutoff, String(next));
  if (!ok) warnMeta();
  // 화면의 기준 시각도 같이 옮긴다. 같은 화면에서 같은 문자를 다시 읽어 두 번 나가는 일을 막는다.
  state.cutoff = new Date(next);
  markNew();
  renderLoaded();
  return ok;
}

// 두 줄이 같은 주문인지: 이름표가 같거나, 전화번호·주소·출고일이 모두 같으면 같은 주문으로 본다
function sameOrder(a, b) {
  if (a.uid && a.uid === b.uid) return true;
  const squash = (v) => clean(v).replace(/\s/g, '');
  const digits = (v) => clean(v).replace(/\D/g, ''); // 전화번호는 숫자만 남겨서 견준다
  if (!digits(a.phone) || !squash(a.address)) return false; // 견줄 것이 모자라면 다른 주문으로 둔다
  return digits(a.phone) === digits(b.phone) && squash(a.address) === squash(b.address) && clean(a.shipDate) === clean(b.shipDate);
}

/* ---------- 8-1. 기록 옮기기 (파일로 내보내기, 가져오기) ---------- */

// 글자 내용을 파일로 내려받게 한다
function downloadText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// 다른 날짜에 보낼 주문과 손님 주소 기억을 파일 하나로 내보낸다 (다른 기기로 옮기거나 따로 보관해 둘 때)
function exportHeldFile() {
  if (state.demo) { toast('예시 화면에서는 내보낼 수 없어요.', true); return; }
  saveHeld();
  // 아직 안 나간 받아 둔 주문을 모두 넣는다: 다른 날짜에 보낼 것, 출고일이 돼서 오늘로 올라온 것, 밀린 것
  const rows = state.rows.filter((r) => !r.exported && r.status !== 'drop' && (r.source === 'held' || r.status === 'hold' || r.wasHeld));
  if (!rows.length && !Object.keys(store.getJSON(STORE.book, {})).length) { toast('내보낼 것이 없어요. 받아 둔 주문도, 기억한 단골 주소도 없어요.', true); return; }
  const d = new Date();
  const file = { app: 'taekbae', kind: 'held', version: 1, savedAt: d.toISOString(), held: rows.map(heldEntry), book: store.getJSON(STORE.book, {}) };
  const name = `택배기록_${fmtDate(d).replace(/-/g, '')}_${pad2(d.getHours())}${pad2(d.getMinutes())}.json`;
  downloadText(name, JSON.stringify(file));
  // 내보낸 뒤: 다른 기기로 옮기는 것이라면 여기서는 지워야 같은 주문이 두 번 나가지 않는다
  if (!rows.length) { toast(`${name} 파일로 내보냈어요. 단골 주소록이 들어 있어요.`, false, 7000); return; }
  const nUp = rows.filter((r) => r.status === 'today').length;
  $('#heldAfterText').textContent = `받아 둔 주문 ${rows.length}건${nUp ? `(오늘 목록에 올라와 있는 ${nUp}건 포함)` : ''}과 단골 주소록을 ${name} 파일로 내보냈어요. 다른 기기로 옮기는 거라면 이 기기에서는 그 주문을 지워야 두 번 나가지 않아요.`;
  $('#heldAfter').hidden = false;
  $('#heldAfter').dataset.ids = rows.map((r) => r.id).join(',');
}

// 방금 내보낸 다른 날짜 주문을 이 기기에서 지운다 (옮기기)
function removeExportedHeld() {
  const ids = new Set(($('#heldAfter').dataset.ids || '').split(',').map(Number));
  const before = state.rows.length;
  state.rows = state.rows.filter((r) => !(ids.has(r.id) && !r.exported));
  saveHeld();
  $('#heldAfter').hidden = true;
  recomputeCross(); renderRows(); renderBar();
  toast(`이 기기에서 ${before - state.rows.length}건을 지웠어요. 내보낸 파일을 다른 기기에서 가져오면 돼요.`, false, 7000);
}

// 파일에서 읽은 주문 하나를 안전한 모양으로 다듬는다 (남이 만든 파일일 수도 있으니 칸마다 종류와 길이를 맞춘다)
function tidyHeld(h) {
  if (!h || typeof h !== 'object') return null;
  const str = (v, max) => clean(typeof v === 'string' || typeof v === 'number' ? v : '').slice(0, max);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(h.shipDate) ? h.shipDate : '';
  const snap = Array.isArray(h.snap) ? h.snap.slice(-30).filter((m) => m && typeof m === 'object').map((m) => ({
    dir: m.dir === 'out' ? 'out' : 'in', t: Number(m.t) || 0, body: str(m.body, 2000), isNew: !!m.isNew,
  })) : null;
  return {
    uid: str(h.uid, 40), items: str(h.items, 300), name: str(h.name, 60), phone: str(h.phone, 30), address: str(h.address, 300),
    boxes: Math.max(1, parseInt(h.boxes, 10) || 1), shipDate: date, shipNote: str(h.shipNote, 200), nickname: str(h.nickname, 60), reason: str(h.reason, 300),
    marks: (Array.isArray(h.marks) ? h.marks : []).filter((m) => DISMISSABLE.includes(m) && m !== 'held_due'),
    threadKey: str(h.threadKey, 80), status: h.status === 'today' ? 'today' : 'hold', snap, origin: ORIGIN[h.origin] ? h.origin : 'manual', custKey: str(h.custKey, 80),
    orig: str(h.orig, 800), seenUpTo: Number(h.seenUpTo) || 0, maybeNote: str(h.maybeNote, 60), maybeOf: str(h.maybeOf, 40),
  };
}

// 내보낸 파일을 읽어서 이 기기의 기록에 합친다. 이미 있는 주문은 건너뛴다.
async function importHeldFile(file) {
  if (state.demo) { toast('예시 화면에서는 가져올 수 없어요. 먼저 백업 파일을 올리거나 화면을 새로 열어 주세요.', true); return; }
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { toast('이 파일은 읽을 수 없어요. 이 프로그램에서 내보낸 기록 파일이 맞는지 봐 주세요.', true, 8000); return; }
  if (!data || data.app !== 'taekbae' || !Array.isArray(data.held)) { toast('이 프로그램에서 내보낸 기록 파일이 아니에요.', true, 8000); return; }
  const sent = new Set((store.getJSON(STORE.sent, []) || []).map((x) => x && x.u));
  let added = 0, skipped = 0, raised = 0, gone = 0;
  for (const raw of data.held.slice(0, 500)) {
    const h = tidyHeld(raw);
    if (!h) continue;
    if (h.uid && sent.has(h.uid)) { gone += 1; continue; } // 이 기기에서 이미 엑셀로 내보낸 주문은 되살리지 않는다
    // 이미 있는 주문(이 기기에서 아직 내보내지 않은 것)과 같으면 건너뛴다
    if (state.rows.some((r) => !r.exported && r.status !== 'drop' && sameOrder(r, h))) { skipped += 1; continue; }
    const row = rowFromHeld(h);
    state.rows.push(row);
    added += 1;
    if (row.status === 'today') raised += 1;
  }
  const people = mergeBook(data.book);
  saveHeld();
  // 가져온 것이 바로 보이게 한다: 확인 화면이 닫혀 있으면 열고, 설정 창의 단골 주소록 글도 고친다
  if (state.rows.length && $('#secReview').hidden) { autoTab(); showReview(); }
  else { recomputeCross(); renderRows(); renderBar(); }
  renderBookInfo();
  const said = [];
  if (added) said.push(`받아 둔 주문 ${added}건을 가져왔어요.`);
  if (skipped) said.push(`이미 있던 ${skipped}건은 건너뛰었어요.`);
  if (gone) said.push(`이미 엑셀로 내보낸 ${gone}건은 넣지 않았어요.`);
  if (raised) said.push(`출고일이 된 ${raised}건은 오늘 목록에 넣었어요.`);
  if (people > 0) said.push(`단골 주소록 ${people}명${added ? '도' : '을'} 합쳤어요.`);
  if (people < 0) said.push('단골 주소록은 저장 공간이 모자라 합치지 못했어요.');
  toast(said.length ? said.join(' ') : '새로 가져올 것이 없어요. 이 파일의 내용은 이미 이 기기에 있어요.', people < 0, 9000);
}

// 파일에 든 손님 주소 기억을 이 기기 것과 합친다. 손님마다 최근 3개까지. 새로 더해진 손님 수를 돌려준다.
function mergeBook(incoming, limit = 5000) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return 0;
  const book = store.getJSON(STORE.book, {});
  const squash = (a) => clean(a).replace(/\s/g, '');
  let touched = 0;
  for (const key of Object.keys(incoming).slice(0, limit)) {
    if (!Array.isArray(incoming[key])) continue;
    const mine = Array.isArray(book[key]) ? book[key] : [];
    const merged = mine.slice();
    for (const e of incoming[key].slice(0, 3)) {
      if (!e || typeof e !== 'object' || !clean(e.address)) continue;
      const entry = { name: clean(e.name).slice(0, 60), phone: clean(e.phone).slice(0, 30), address: clean(e.address).slice(0, 300), date: /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : '' };
      if (!merged.some((m) => squash(m.address) === squash(entry.address))) merged.push(entry);
    }
    if (merged.length !== mine.length) touched += 1;
    merged.sort((x, y) => String(y.date || '').localeCompare(String(x.date || ''))); // 최근 것부터
    book[String(key).slice(0, 80)] = merged.slice(0, 3);
  }
  if (touched && store.setJSON(STORE.book, book) === false) return -1; // 저장 공간이 모자라 적지 못했다
  return touched;
}

/* ---------- 9. 화면 그리기 ---------- */

// 맨 위 띠에서 지금 단계를 표시한다
function setStep(n) {
  for (const li of document.querySelectorAll('#steps li')) {
    const s = Number(li.dataset.step);
    li.classList.toggle('is-now', s === n);
    li.classList.toggle('is-done', s < n);
  }
}

// 파일을 올린 뒤 보여주는 요약
function renderLoaded() {
  $('#loaded').hidden = false;
  const info = $('#fileInfo');
  info.replaceChildren(
    el('strong', { text: state.fileName || '붙여넣은 문자' }),
    el('div', { class: 'muted', text: `대화 ${state.threads.length}개, 문자 ${state.messages.length}건. 가장 최근 문자는 ${state.fileNewest ? fmtFull(state.fileNewest) : '알 수 없음'}.` }),
  );
  $('#cutoff').value = fmtLocalInput(state.cutoff);
  renderReadDay();
  renderCandInfo();
}

function renderCandInfo() {
  const n = candidates().length;
  const box = $('#candInfo');
  const allRead = n === 0 && state.readKeys.size > 0; // 이 파일을 방금 다 읽은 것인지 (처음부터 새 문자가 없던 것과 다르다)
  box.classList.toggle('bad', n === 0 && !allRead);
  box.textContent = n
    ? `새 문자가 온 대화가 ${n}개 있어요. AI로 읽으면 주문만 골라서 표로 만들어요.`
      + (!state.demo && state.cutoff && state.cutoff.getTime() < savedCutoff() - 60000 ? ' 지난번에 읽은 문자까지 다시 읽어요. 이미 보낸 주문이 섞일 수 있으니 확인하고 내보내세요.' : '')
    : allRead ? '이 파일의 새 문자는 다 읽었어요. 문자가 더 오면 새 백업 파일을 올려 주세요.'
    : '이 시각 뒤에 새로 온 문자가 없어요. 시각을 앞으로 당기거나 새 백업 파일을 올려 주세요.';
  $('#btnRead').disabled = n === 0 || state.reading;
}

// 확인 화면 전체를 다시 그린다
function showReview() {
  $('#secReview').hidden = false;
  $('#bar').hidden = false;
  $('#demoNote').hidden = !state.demo; // 예시 화면이면 저장되지 않는다고 알려준다
  setStep(3);
  recomputeCross();
  renderRows(true);
  renderLists();
  renderBar();
}

// 길이가 긴 칸은 내용에 맞춰 높이를 늘린다
function autoGrow(area) {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight + 2}px`;
}

// 확인 표시(칩)를 그린다. 지울 수 있는 표시는 누르면 사라진다.
function renderChips(row, holder) {
  const chips = flagsOf(row).map((k) => {
    const [label, color] = FLAG[k];
    const canDismiss = row.marks.includes(k);
    return el('button', {
      class: `chip ${color}`, type: 'button', text: label,
      title: canDismiss ? '확인했으면 눌러서 지우기' : '칸을 고치면 사라져요',
      disabled: !canDismiss,
      onclick: () => {
        row.marks = row.marks.filter((m) => m !== k);
        saveHeld();
        renderChips(row, holder);
        renderBar();
      },
    });
  });
  const subs = [];
  // 주소가 비어 있고 이 손님의 지난번 주소가 여러 개면, 눌러서 고를 수 있게 보여준다
  if (!clean(row.address)) {
    for (const entry of remembered(row)) {
      subs.push(el('button', {
        class: 'memo', type: 'button', text: `지난번: ${entry.name} ${entry.address.slice(0, 22)}${entry.address.length > 22 ? '…' : ''}`,
        onclick: () => { fillFromMemory(row, entry); recomputeCross(); renderRows(); renderBar(); saveHeld(); },
      }));
    }
  }
  if (row.marks.includes('maybe_same')) {
    // 겹칠 수 있는 상대 주문을 지금 모습 그대로 보여준다 (날짜가 바뀌거나 고쳐도 맞게). 받는 분 이름도 같이 적는다.
    const twin = row.maybeOf ? state.rows.find((x) => x !== row && x.uid === row.maybeOf) : null;
    const note = twin ? `${dayLabel(dayOf(twin))} ${clean(twin.name)} ${clean(twin.items).slice(0, 18)}`.replace(/\s+/g, ' ').trim() : row.maybeNote;
    if (note) subs.push(el('div', { class: 'sub', text: `겹칠 수 있는 주문: ${note}` }));
  }
  if (row.nickname) subs.push(el('div', { class: 'sub', text: `닉네임 ${row.nickname}` }));
  if (row.shipNote) subs.push(el('div', { class: 'sub', text: `손님 요청: ${row.shipNote}` }));
  const origin = el('span', { class: `origin ${row.origin || 'manual'}`, text: ORIGIN[row.origin] || ORIGIN.manual });
  // 두 번째 읽기부터는, 방금 읽은 줄이 어느 것인지 알 수 있게 표시한다
  const isFresh = state.runNo > 1 && row.batch === state.runNo && row.source === 'ai';
  const parts = [origin];
  if (isFresh) parts.push(el('span', { class: 'fresh', text: '방금 읽음' }));
  // 고칠 주문 탭에서 빨간 표시가 다 사라진 줄: 탭을 바꾸면 '다 채운 주문'으로 넘어간다는 것을 알려준다
  if (state.tab === 'fix' && row.status !== 'drop' && !row.exported && dayOf(row) === state.day && !hasRed(row)) parts.push(el('span', { class: 'donemark', text: '다 채움', title: '탭을 바꾸면 다 채운 주문으로 넘어가요' }));
  // 출고일을 바꿔서 지금 보는 날짜에 속하지 않게 된 줄: 바로 사라지지 않게 그 자리에 두고 어디로 갔는지 알려준다
  if (!row.exported && row.status !== 'drop' && dayOf(row) !== state.day) parts.push(el('span', { class: 'donemark', text: '옮김', title: `${dayLabel(dayOf(row))}(으)로 옮겼어요. 날짜 줄에서 누르면 보여요` }));
  holder.replaceChildren(...parts, el('div', { class: 'chips' }, chips), ...subs);
}

// 표의 한 줄을 만든다
function renderRow(row) {
  const tr = el('tr', { 'data-id': row.id, class: (row.id === state.selectedId ? 'is-selected ' : '') + (row.exported ? 'is-exported' : '') });
  const flagCell = el('td', { class: 'c-flags', 'data-label': '확인할 점' });
  renderChips(row, flagCell);

  // 칸 하나를 고칠 때마다 줄의 값을 바꾸고 표시를 다시 계산한다
  const onEdit = (field, input, required) => () => {
    row[field] = field === 'boxes' ? Math.max(1, parseInt(input.value, 10) || 1) : input.value;
    // 그 칸을 직접 고쳤으면 그 칸의 '확인 필요' 표시는 본 것으로 치고 지운다
    const seen = { items: 'check_items', name: 'check_name', phone: 'check_phone', address: 'addr_unclear' }[field];
    if (seen && row.marks.includes(seen)) row.marks = row.marks.filter((m) => m !== seen);
    if (required) input.classList.toggle('is-empty', !clean(input.value));
    if (input.tagName === 'TEXTAREA') autoGrow(input);
    recomputeCross();
    refreshChips();
    renderBar();
    // 손으로 넣은 줄은 다시 읽어서 되찾을 수 없으니, 뭔가 적히면 창을 닫아도 남게 저장해 둔다
    if (row.source === 'manual' && !row.wasHeld && (clean(row.items) || clean(row.name) || clean(row.address))) row.wasHeld = true;
    saveHeld();
  };
  const text = (field, label, cls, opts = {}) => {
    const input = opts.area
      ? el('textarea', { rows: 1, 'aria-label': label })
      : el('input', { type: 'text', 'aria-label': label, inputmode: opts.inputmode });
    input.value = row[field];
    input.classList.toggle('is-empty', !clean(row[field]));
    input.addEventListener('input', onEdit(field, input, true));
    if (field === 'phone') input.addEventListener('blur', () => { const before = row.phone; input.value = row.phone = formatPhone(input.value); refreshChips(); if (row.phone !== before) saveHeld(); });
    return el('td', { class: cls, 'data-label': label }, input);
  };

  const boxInput = el('input', { type: 'number', min: 1, 'aria-label': '박스 수량' });
  boxInput.value = row.boxes;
  boxInput.addEventListener('input', onEdit('boxes', boxInput, false));

  // 출고일 칸: 오늘, 앞으로 7일, 다른 날짜 고르기, 날짜 미정 가운데 하나를 고른다
  // 뺀 줄은 빼기 전에 있던 날짜를 보여준다 (되살리면 그리로 돌아간다)
  const st = row.status === 'drop' ? (row.prevStatus || 'today') : row.status;
  const cur = st === 'hold' ? (row.shipDate || 'none') : (row.shipDate && row.shipDate < todayStr() ? row.shipDate : 'today');
  const options = [['today', '오늘']];
  for (let i = 1; i <= 7; i++) { const d = new Date(); d.setDate(d.getDate() + i); options.push([fmtDate(d), dayOption(fmtDate(d))]); }
  if (!options.some(([k]) => k === cur) && cur !== 'none') options.push([cur, dayOption(cur)]); // 지난 날짜나 7일보다 먼 날짜
  options.push(['pick', '다른 날짜 고르기'], ['none', '날짜 미정']);
  const sel = el('select', { 'aria-label': '출고일' }, options.map(([value, text]) => el('option', { value, text })));
  sel.value = cur;
  sel.disabled = row.status === 'drop' || row.exported;
  // 달력 칸: 오늘부터 1년 안의 날짜만 고를 수 있다. 범위를 정해 두면 연도 칸에 숫자가 네 자리까지만 들어가서,
  // 20261225처럼 이어 쳐도 날짜가 엉뚱하게 들어가지 않는다. 지난 날짜를 잘못 골라 오늘 엑셀에 섞이는 일도 막는다.
  const lastDay = new Date(); lastDay.setFullYear(lastDay.getFullYear() + 1);
  const dateInput = el('input', { type: 'date', 'aria-label': '출고할 날짜', hidden: true, min: todayStr(), max: fmtDate(lastDay) });
  sel.addEventListener('change', () => {
    if (sel.value !== 'pick') { setShip(row, sel.value); return; }
    // '다른 날짜 고르기': 달력 칸을 보여준다. 고르기 전까지 출고일은 그대로다.
    sel.value = cur;
    dateInput.value = '2000-01-01'; dateInput.value = ''; // 앞서 치다 만 글자가 남아 있지 않게 비우고 연다
    applied = false;
    dateInput.hidden = false;
    dateInput.focus();
    try { dateInput.showPicker(); } catch (e) { /* 달력을 못 띄우는 브라우저에서는 칸에 직접 적는다 */ }
  });
  let typedAt = 0;     // 이 칸에서 마지막으로 숫자를 친 때
  let applied = false; // 이미 반영했는지 (두 번 반영하지 않게)
  // 칸을 감출 때는 치다 만 글자까지 지운다. 남겨 두면 다음에 열었을 때 새로 친 숫자와 합쳐져 엉뚱한 날짜가 된다.
  const closeDate = () => { dateInput.value = '2000-01-01'; dateInput.value = ''; dateInput.hidden = true; typedAt = 0; };
  const applyDate = () => {
    if (applied || dateInput.hidden) return;
    const v = dateInput.value;
    if (!v) {
      // 치다 만 날짜는 값이 비어 있다. 아무 말 없이 닫으면 옮겨진 줄 알 수 있으니 알려준다.
      if (typedAt) toast('날짜를 끝까지 넣지 않아서 출고일은 그대로 뒀어요.', true, 6000, 'move');
      closeDate();
      return;
    }
    if (v === todayStr()) {
      // 달력 팝업이 뜬 채 Enter를 누르면 오늘 날짜가 골라진다. 다른 날로 미루려다 오늘로 옮겨지는 일이 없게, 오늘 날짜는 받지 않는다.
      closeDate();
      toast('달력에서 오늘 날짜가 골라져서 출고일은 그대로 뒀어요. 오늘로 옮기려면 목록에서 "오늘"을 고르세요. 숫자로 치려면 달력을 닫고(Esc) 치면 돼요.', true, 9000, 'move');
      return;
    }
    if (!isDay(v) || v < todayStr() || v > fmtDate(lastDay)) {
      closeDate();
      toast('오늘부터 1년 안의 날짜만 고를 수 있어요. 출고일은 그대로 뒀어요.', true, 7000, 'move');
      return;
    }
    applied = true;
    setShip(row, v);
  };
  dateInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); applyDate(); } else if (/^\d$/.test(e.key) || e.key === 'Backspace' || e.key === 'Delete') typedAt = Date.now();
  });
  // 달력에서 고르면 바로 반영한다. 숫자를 치는 중이면(방금 쳤으면) 칸을 떠나거나 Enter를 누를 때 반영한다.
  // 숫자를 치는 도중에 줄이 움직이면 입력이 끊기기 때문이다. 친 지 조금 지난 뒤에 값이 바뀌었으면 달력에서 고른 것으로 본다.
  dateInput.addEventListener('change', () => { if (Date.now() - typedAt > 500) applyDate(); });
  dateInput.addEventListener('blur', applyDate);
  // 출고일이 지났는데 안 나간 주문에는 빨간 글씨로 알려준다
  let lateNote = null;
  if (isLate(row)) {
    const days = Math.round((new Date(`${todayStr()}T00:00:00`) - new Date(`${row.shipDate}T00:00:00`)) / 86400000);
    lateNote = el('div', { class: 'late', text: days === 1 ? '어제였어요' : `${days}일 지났어요` });
  }

  tr.append(
    flagCell,
    text('items', '품목명', 'c-items', { area: true }),
    text('name', '받는 분', 'c-name'),
    text('phone', '전화번호', 'c-phone', { inputmode: 'tel' }),
    text('address', '주소', 'c-addr', { area: true }),
    el('td', { class: 'c-box', 'data-label': '박스' }, boxInput),
    el('td', { class: 'c-ship', 'data-label': '출고일' }, sel, dateInput, lateNote),
    el('td', { class: 'c-act' },
      el('button', { class: 'btn ghost small', type: 'button', text: '대화 보기', onclick: () => openThread(row, true) }),
      // 빼기: 주문이 아니거나 필요 없는 줄을 '버림'으로 보낸다. 버림 탭에서는 같은 자리에 '되살리기'가 나온다.
      row.status === 'drop'
        ? el('button', { class: 'btn ghost small', type: 'button', text: '되살리기', onclick: () => moveRow(row, row.prevStatus || 'today') })
        : el('button', { class: 'btn ghost small pull', type: 'button', text: '빼기', onclick: () => moveRow(row, 'drop') })),
  );
  // 줄 안의 아무 칸이나 누르면 오른쪽에 원문 대화를 보여준다
  tr.addEventListener('focusin', () => openThread(row, false));
  return tr;
}

// 지금 탭이 비어 있으면 줄이 있는 탭으로 옮긴다 (고칠 주문, 다 채운 주문 순으로 찾는다)
function autoTab() {
  const has = (t) => state.rows.some((r) => (t === 'fix' || t === 'ready' ? inDayTab(r, state.day, t) : inTab(r, t)));
  if (has(state.tab)) return;
  state.tab = ['fix', 'ready'].find(has) || 'fix';
}

const DATE_MARKS = ['check_date', 'ship_missed']; // 출고일을 사람이 고르면 본 것으로 치고 지우는 표시
// 줄 하나의 출고일 값만 바꾼다. 저장하거나 화면을 다시 그리지는 않는다.
function putShip(row, key) {
  row.marks = row.marks.filter((m) => !DATE_MARKS.includes(m)); // 출고일을 직접 골랐으니 출고일에 관한 표시는 지운다
  row.byRule = false;
  if (key === 'today') { row.status = 'today'; row.shipDate = ''; }
  else if (key === 'none') { row.status = 'hold'; row.shipDate = ''; }
  else if (key <= todayStr()) { row.status = 'today'; row.shipDate = key; }
  else { row.status = 'hold'; row.shipDate = key; }
}

// 줄의 출고일을 바꾼다. key는 today(오늘), none(날짜 미정), 또는 날짜.
// 오늘이거나 지난 날짜를 고르면 오늘 보낼 주문이 되고, 뒤의 날짜를 고르면 그날까지 맡아 둔다.
function setShip(row, key) {
  if (key !== 'today' && key !== 'none' && !isDay(key)) return; // 날짜 모양이 아니면 아무것도 바꾸지 않는다
  if (key === todayStr()) key = 'today'; // 달력에서 오늘 날짜를 고른 것은 '오늘'을 고른 것과 같다
  const was = dayOf(row);
  const active = document.activeElement;
  const hadFocus = !!(active && active.matches && active.matches('.c-ship select')); // 자판으로 고르던 중이면 다시 그린 뒤에도 초점을 돌려준다
  putShip(row, key);
  saveHeld();
  recomputeCross(); renderRows(); renderBar();
  if (hadFocus) { const again = document.querySelector(`#rows tr[data-id="${row.id}"] .c-ship select`); if (again) again.focus(); }
  const now = dayOf(row);
  if (now === was) return;
  toast(now === 'today' ? '오늘 보낼 주문으로 옮겼어요.'
    : now === 'none' ? '날짜 미정으로 옮겼어요. 날짜 줄의 "날짜 미정"을 누르면 보여요.'
    : `${dayLabel(now)}에 보낼 주문으로 옮겼어요. 날짜 줄에서 그 날짜를 누르면 보여요.`, false, 4500, 'move');
}

/* ---------- 출고일 한꺼번에 옮기기 ---------- */

// 그 날짜에 보낼 주문들 (뺀 것과 이미 내보낸 것은 세지 않는다)
const dayRows = (day) => state.rows.filter((r) => r.status !== 'drop' && !r.exported && dayOf(r) === day);

// 고른 날짜를 돌려준다. 아직 안 골랐거나 쓸 수 없는 날짜면 빈 글자.
function bulkTarget() {
  let key = $('#bulkTo').value;
  if (key === 'pick') {
    const v = $('#bulkDate').value;
    const last = new Date(); last.setFullYear(last.getFullYear() + 1);
    key = !isDay(v) || v < todayStr() || v > fmtDate(last) ? '' : v === todayStr() ? 'today' : v;
  }
  return key === state.day ? '' : key;
}

// 지금 보는 날짜에 맞게 '한꺼번에 옮기기' 단추와 칸을 고친다.
// 주문이 한 건뿐이면 그 줄의 출고일 칸에서 바꾸면 되니 단추를 감춘다. 다른 날짜를 보거나 자정을 넘기면 열어 둔 칸은 닫는다.
function renderBulk() {
  const rows = dayRows(state.day);
  if (rows.length < 2 || state.bulkDay !== state.day || state.bulkMade !== todayStr()) state.bulkDay = '';
  const open = !!state.bulkDay;
  $('#btnBulkOpen').hidden = open || rows.length < 2;
  $('#bulk').hidden = !open;
  if (!open) return;
  // 두 탭에 나뉘어 있어서, 안 보이는 탭의 주문까지 옮겨진다는 것을 건수로 알려준다
  const nFix = rows.filter(hasRed).length;
  const split = nFix && nFix < rows.length ? `(고칠 주문 ${nFix}건, 다 채운 주문 ${rows.length - nFix}건)` : '';
  const what = state.day === 'today' ? '오늘 보낼 주문' : state.day === 'none' ? '날짜 미정인 주문' : `${dayLabel(state.day)} 주문`;
  $('#bulkText').textContent = `${what} ${rows.length}건${split}을 모두`;
  $('#bulkDate').hidden = $('#bulkTo').value !== 'pick';
  const to = bulkTarget();
  const btn = $('#btnBulk');
  btn.disabled = !to;
  // 단추에 어디로 가는지 적어 둔다. 달력에서 못 쓰는 날짜를 골랐으면 왜 안 되는지 적는다.
  btn.textContent = to ? `${dayLabel(to)}${to === 'none' ? '으로' : '로'} 옮기기`
    : $('#bulkTo').value === 'pick' && $('#bulkDate').value ? '이 날짜로는 못 옮겨요' : '옮기기';
}

// 칸을 연다: 날짜 목록을 오늘 기준으로 새로 만든다 (지금 보는 날짜는 목록에서 뺀다)
function openBulk() {
  const options = [['', '어느 날짜로?'], ['today', dayLabel('today')]];
  for (let i = 1; i <= 7; i++) { const d = new Date(); d.setDate(d.getDate() + i); options.push([fmtDate(d), dayOption(fmtDate(d))]); }
  options.push(['pick', '다른 날짜 고르기'], ['none', '날짜 미정']);
  $('#bulkTo').replaceChildren(...options.filter(([k]) => k !== state.day).map(([value, text]) => el('option', { value, text })));
  $('#bulkTo').value = '';
  const last = new Date(); last.setFullYear(last.getFullYear() + 1);
  const date = $('#bulkDate');
  date.min = todayStr(); date.max = fmtDate(last); date.value = '';
  state.bulkDay = state.day; state.bulkMade = todayStr();
  renderBulk();
  $('#bulkTo').focus();
}

// 보고 있는 날짜의 주문을 모두 고른 날짜로 옮긴다. 되돌릴 수 있게 원래 값을 적어 둔다.
function moveAll() {
  const from = state.day;
  const to = bulkTarget();
  const rows = dayRows(from);
  if (!to || !rows.length) return;
  const already = dayRows(to).length;
  const undo = rows.map((r) => ({ row: r, status: r.status, shipDate: r.shipDate, byRule: r.byRule, marks: r.marks.filter((m) => DATE_MARKS.includes(m)) }));
  const name = (k) => (k === 'today' ? '오늘' : dayLabel(k));
  const text = `${name(from)} 주문 ${rows.length}건을 ${name(to)}${to === 'none' ? '으로' : '로'} 옮겼어요.`
    + (already ? ` 원래 있던 ${already}건과 같이 보여요.` : '');
  for (const r of rows) putShip(r, to);
  state.bulkDay = '';
  saveHeld();
  recomputeCross();
  // 옮긴 날짜를 바로 보여준다. 고칠 것이 있으면 그 탭부터 보여준다.
  state.day = to;
  state.tab = rows.some(hasRed) ? 'fix' : 'ready';
  renderRows(true); renderBar();
  state.bulk = { from, to, undo };
  $('#bulkDoneText').textContent = text;
  $('#bulkDone').hidden = false;
}

// 방금 한꺼번에 옮긴 것을 원래 날짜로 되돌린다. 그사이 내보냈거나 뺐거나 다른 날짜로 또 옮긴 주문은 건드리지 않는다.
function undoBulk() {
  const b = state.bulk;
  clearBulk();
  if (!b) return;
  let n = 0;
  for (const u of b.undo) {
    const r = u.row;
    if (!state.rows.includes(r) || r.exported || r.status === 'drop' || dayOf(r) !== b.to) continue;
    r.status = u.status; r.shipDate = u.shipDate; r.byRule = u.byRule;
    for (const m of u.marks) if (!r.marks.includes(m)) r.marks.push(m);
    n += 1;
  }
  saveHeld();
  raiseDueHeld(); // 옮겨 둔 사이에 원래 출고일이 됐으면 오늘로 올린다
  recomputeCross();
  state.day = b.from;
  state.tab = firstTab(b.from);
  renderRows(true); renderBar();
  const left = b.undo.length - n;
  toast(n ? `${n}건을 원래 날짜로 되돌렸어요.${left ? ` 그사이 바뀐 ${left}건은 그대로 뒀어요.` : ''}` : '그사이 모두 바뀌어서 되돌릴 주문이 없어요.', !n, 6000, 'move');
}

// 되돌리기 안내를 치운다 (닫기를 눌렀거나, 새로 읽거나 내보내서 되돌릴 뜻이 없어졌을 때)
function clearBulk() {
  state.bulk = null;
  $('#bulkDone').hidden = true;
}

// 줄을 빼거나(버림) 되살린다
function moveRow(row, status) {
  if (status === 'drop') row.prevStatus = row.status; // 되살릴 때 원래 있던 곳으로 돌려보내려고 적어 둔다
  const wasSaved = row.source === 'held' || row.status === 'hold' || !!row.wasHeld; // 저장해 둔 주문이었는지
  row.status = status;
  // 되살린 줄은 저장해 둔다. 뺀 사이에 읽은 시각이 넘어갔으면 다시 읽어서 되찾을 수 없기 때문이다.
  if (status !== 'drop' && row.source === 'ai') row.wasHeld = true;
  // 되살렸는데 그사이 출고일이 됐으면 오늘 보낼 주문으로 올린다
  if (row.status === 'hold' && row.shipDate && row.shipDate <= todayStr()) { row.status = 'today'; row.wasHeld = true; }
  saveHeld();
  recomputeCross(); renderRows(); renderBar();
  if (status === 'drop') {
    toast('뺐어요. 잘못 뺐으면 "버림" 탭에서 되살릴 수 있어요.'
      + (wasSaved ? ' 미리 받아 둔 주문은 창을 닫으면 되살릴 수 없어요.' : ''), false, wasSaved ? 8000 : 5000, 'move');
  } else {
    const now = dayOf(row);
    toast(now === 'today' ? '되살렸어요. 오늘 보낼 주문으로 돌아갔어요.' : `되살렸어요. ${dayLabel(now)}${now === 'none' ? '으로' : '에 보낼 주문으로'} 돌아갔어요.`, false, 5000, 'move');
  }
}

// 탭마다 몇 줄인지 숫자를 적는다
function renderCounts() {
  for (const [id, tab] of [['#nFix', 'fix'], ['#nReady', 'ready'], ['#nDrop', 'drop'], ['#nSent', 'sent']]) {
    const n = state.rows.filter((r) => (tab === 'fix' || tab === 'ready' ? inDayTab(r, state.day, tab) : inTab(r, tab))).length;
    $(id).textContent = n;
    $(id).classList.toggle('zero', n === 0); // 0이면 빨간색을 끈다
  }
  $('#tabSent').hidden = !state.rows.some((r) => inTab(r, 'sent')); // 내보낸 것이 있을 때만 '내보냄' 탭을 보여준다
  renderDays();
}

// 날짜 줄을 그린다: 오늘, 주문이 있는 다른 출고일들(빠른 날부터), 날짜 미정
function renderDays() {
  const live = state.rows.filter((r) => r.status !== 'drop' && !r.exported);
  const dates = new Set(live.filter((r) => r.status === 'hold' && r.shipDate).map((r) => r.shipDate));
  // 보고 있는 날짜는 주문이 다 옮겨져 0건이 돼도 날짜 줄에 남긴다 ('옮김'으로 남은 줄을 보고 있는 중이라서)
  if (state.day !== 'today' && state.day !== 'none') dates.add(state.day);
  const keys = ['today', ...[...dates].sort()];
  if (state.day === 'none' || live.some((r) => dayOf(r) === 'none')) keys.push('none');
  const holder = $('#days');
  const focused = document.activeElement && holder.contains(document.activeElement) ? document.activeElement.dataset.day : null;
  holder.replaceChildren(...keys.map((k) => el('button', {
    class: 'day' + (k === 'none' || (k !== 'today' && isClosed(k)) ? ' warn' : ''), type: 'button', 'data-day': k, 'aria-pressed': String(k === state.day),
    onclick: () => { if (k !== state.day) { state.day = k; state.tab = firstTab(k); } renderRows(true); renderBar(); },
  }, el('span', { text: k === 'today' ? dayLabel(k) : dayOption(k) }), el('span', { class: 'n', text: live.filter((r) => dayOf(r) === k).length }))));
  const pressed = holder.querySelector('[aria-pressed="true"]');
  // 자판으로 누르던 중이면 다시 그린 뒤에도 초점을 그 칸에 돌려준다
  if (focused) { const again = holder.querySelector(`[data-day="${focused}"]`) || pressed; if (again) again.focus(); }
  // 휴대폰에서는 날짜 줄이 한 줄로 옆으로 밀린다. 고른 칸이 화면 밖이면 보이게 민다.
  if (pressed && holder.scrollWidth > holder.clientWidth) holder.scrollLeft = Math.max(0, pressed.offsetLeft - (holder.clientWidth - pressed.offsetWidth) / 2);
  renderBulk();
  // 오늘이 아닌 날짜를 볼 때는 '내보냄' 탭을 감추고(내보낸 주문은 오늘 화면에만 있다), 그 날짜가 며칠인지 제목을 보여준다
  $('#secReview').classList.toggle('otherday', state.day !== 'today');
  const head = $('#dayHead');
  head.hidden = state.day === 'today';
  if (state.day === 'none') head.textContent = `출고일을 아직 안 정한 주문 ${live.filter((r) => dayOf(r) === 'none').length}건. 날짜를 정하면 그 날짜로 옮겨가요.`;
  else if (state.day !== 'today') {
    const d = new Date(`${state.day}T00:00:00`);
    const diff = Math.round((d - new Date(`${todayStr()}T00:00:00`)) / 86400000);
    head.textContent = `${diff >= 180 ? `${d.getFullYear()}년 ` : ''}${fmtDayKo(d)}에 보낼 주문 ${live.filter((r) => dayOf(r) === state.day).length}건. ${isClosed(state.day) ? '택배를 안 보내는 날이에요. 출고일을 바꿔 주세요.' : `${diff === 1 ? '내일이에요' : `${diff}일 뒤예요`}. 그날이 되면 "오늘"에 나와요.`}`;
  }
}

// 지금 탭의 줄을 그린다.
// fresh가 참이면(탭을 바꿨거나 새로 읽었을 때) 줄을 처음부터 다시 나눈다.
// 아니면 보이던 줄은 그 자리에 둔다. 칸을 채우자마자 줄이 다른 탭으로 사라지면 방금 적은 것을 다시 볼 수 없기 때문이다.
function renderRows(fresh) {
  // 보던 날짜에 볼 것이 안 남았으면(그 날짜의 주문도, '옮김'으로 남겨 둔 줄도 없으면) 오늘로 돌아간다.
  // 표를 그리기 전에 정해야 날짜 줄과 표가 같은 날짜를 보여준다.
  if (state.day !== 'today') {
    const sameView = !fresh && state.stayTab === `${state.day}|${state.tab}`;
    const anything = state.rows.some((r) => !r.exported && r.status !== 'drop' && ((r.status === 'hold' && dayOf(r) === state.day) || (sameView && state.stay.has(r.id))));
    const arrived = state.day !== 'none' && state.day <= todayStr(); // 보던 날짜가 오늘이 됐다
    if (!anything || arrived) { state.day = 'today'; fresh = true; autoTab(); } // 오늘로 돌아갈 때는 주문이 있는 탭을 보여준다
  }
  if (state.day !== 'today' && state.tab === 'sent') state.tab = firstTab(state.day); // 내보낸 주문은 오늘 화면에만 있다
  const viewKey = `${state.day}|${state.tab}`;
  if (fresh || state.stayTab !== viewKey) state.stay.clear();
  state.stayTab = viewKey;
  const otherDay = state.day !== 'today';
  const keep = state.tab === 'fix' || state.tab === 'ready'; // 주문을 보는 탭에서는 옮겨진 줄도 그 자리에 둔다
  const inView = (r) => (keep ? inDayTab(r, state.day, state.tab) : inTab(r, state.tab));
  // 밀린 주문이 맨 위, 그다음은 나중에 읽은 묶음이 위로 오게 한다
  const list = state.rows
    .filter((r) => inView(r) || (keep && r.status !== 'drop' && !r.exported && state.stay.has(r.id)))
    .sort((a, b) => (isLate(b) - isLate(a)) || (b.batch - a.batch) || (a.id - b.id));
  state.stay = new Set(keep ? list.map((r) => r.id) : []);
  const body = $('#rows');
  const nLate = otherDay ? 0 : list.filter(isLate).length;
  const nodes = [];
  const headRow = (text) => el('tr', { class: 'grouphead' }, el('td', { colspan: 8, text }));
  // 밀린 주문이 다른 탭에 들어가 있으면 이 탭에서도 알 수 있게 한 줄로 알려준다
  if (!otherDay && (state.tab === 'fix' || state.tab === 'ready')) {
    const other = state.tab === 'fix' ? 'ready' : 'fix';
    const nElse = state.rows.filter((r) => isLate(r) && inTab(r, other)).length;
    if (nElse) nodes.push(headRow(`밀린 주문 ${nElse}건이 "${other === 'fix' ? '고칠 주문' : '다 채운 주문'}" 탭에 있어요.`));
  }
  list.forEach((row, i) => {
    // 밀린 주문이 있을 때만 묶음 제목 줄을 넣는다
    if (nLate && i === 0) nodes.push(headRow(`밀린 주문 ${nLate}건. 출고일이 지났는데 아직 안 나간 주문이에요.`));
    // 아래 묶음의 건수에는 '옮김'으로 남아 있는 줄을 세지 않는다 (날짜 줄의 숫자와 맞게)
    if (nLate && i === nLate) nodes.push(headRow(`오늘 보낼 주문 ${list.filter((r) => !isLate(r) && inView(r)).length}건`));
    nodes.push(renderRow(row));
  });
  body.replaceChildren(...nodes);
  $('#rowsEmpty').hidden = list.length > 0;
  $('#rowsEmpty').textContent = otherDay ? (!keep ? '이 탭에는 주문이 없어요.' : !dayRows(state.day).length ? '이 날짜에는 주문이 없어요.'
    : state.tab === 'fix' ? '고칠 주문이 없어요. 다 채운 주문을 한 번 훑어봐 주세요.' : '다 채운 주문이 아직 없어요.')
    : !state.rows.some((r) => r.status === 'today' && !r.exported) ? '오늘 보낼 주문이 없어요.'
    : state.tab === 'fix' ? '고칠 주문이 없어요. 다 채운 주문을 한 번 훑어보고 내보내면 돼요.' : '이 탭에는 주문이 없어요.';
  body.querySelectorAll('textarea').forEach(autoGrow);
  renderCounts();
  for (const tab of document.querySelectorAll('.tab[data-tab]')) tab.setAttribute('aria-selected', String(tab.dataset.tab === state.tab));
}

// 표를 다시 그리지 않고 확인 표시만 새로 고친다 (글자를 치는 중에 칸이 초점을 잃지 않게)
function refreshChips() {
  for (const tr of document.querySelectorAll('#rows tr[data-id]')) {
    const row = state.rows.find((r) => r.id === Number(tr.dataset.id));
    if (row) renderChips(row, tr.querySelector('.c-flags'));
  }
}

// 아래 막대: 오늘 출고 건수와 박스 수
function renderBar() {
  const today = state.rows.filter((r) => r.status === 'today' && !r.exported); // 이미 내보낸 줄은 세지 않는다
  const boxes = today.reduce((sum, r) => sum + (Number(r.boxes) || 1), 0);
  const red = today.filter(hasRed).length;
  $('#barCount').textContent = `오늘 출고 ${today.length}건, 박스 ${boxes}개` + (red ? `, 고칠 주문 ${red}개` : '');
  renderCounts(); // 칸을 고치는 동안에도 탭의 숫자가 맞게
  $('#btnExport').disabled = today.length === 0;
  // 다른 날짜를 보고 있을 때는 그 날짜의 주문이 오늘 엑셀에 안 들어간다는 것을 알려준다
  if (state.day === 'none') { $('#barCount').textContent = '날짜 미정인 주문은 출고일을 정해야 내보낼 수 있어요.'; $('#btnExport').disabled = true; }
  else if (state.day !== 'today') {
    // 그 날짜에 남은 주문이 없고 '옮김'으로 남은 줄만 보이는 중이면, 그 줄이 그날 나가는 것처럼 말하지 않는다
    const left = dayRows(state.day);
    const nRed = left.filter(hasRed).length;
    $('#barCount').textContent = left.length ? `${dayLabel(state.day)} 출고 ${left.length}건, 박스 ${left.reduce((sum, r) => sum + (Number(r.boxes) || 1), 0)}개${nRed ? `, 고칠 주문 ${nRed}개` : ''}. 엑셀은 그날 내보내요.`
      : '이 날짜에 남은 주문이 없어요. 옮긴 주문은 날짜 줄에서 그 날짜를 누르면 보여요.';
    $('#btnExport').disabled = true;
  }
}

// 목록에 보여줄 대화 이름: 전화번호가 있으면 번호, 캡처 묶음이면 장수
const threadLabel = (t) => (t.shots && t.batch ? `캡처 사진 ${t.shots.length}장` : formatPhone(t.phone) || '붙여넣은 문자');

// 주문이 아니라고 본 대화, 읽지 못한 대화 목록
function renderLists() {
  const lastNew = (t) => { const m = t.msgs.filter((x) => x.isNew && x.dir === 'in').pop(); return m ? m.body.replace(/\n/g, ' ').slice(0, 60) : ''; };
  $('#detSkipped').hidden = state.skipped.length === 0;
  $('#nSkipped').textContent = state.skipped.length;
  $('#skippedList').replaceChildren(...state.skipped.map((s) => el('div', { class: 'listrow' },
    el('div', { class: 'grow' }, el('strong', { text: threadLabel(s.thread) }), el('div', { class: 'muted', text: s.summary || lastNew(s.thread) })),
    el('button', { class: 'btn ghost small', type: 'button', text: '대화 보기', onclick: () => openThread({ threadKey: s.thread.key, reason: s.summary }, true) }),
    el('button', { class: 'btn ghost small', type: 'button', text: '주문으로 추가', onclick: () => addManualRow(s.thread) }),
  )));
  $('#detFailed').hidden = state.failed.length === 0;
  $('#nFailed').textContent = state.failed.length;
  $('#failedList').replaceChildren(...state.failed.map((f) => el('div', { class: 'listrow' },
    el('div', { class: 'grow' }, el('strong', { text: threadLabel(f.thread) }), el('div', { class: 'muted', text: f.message })),
    el('button', { class: 'btn ghost small', type: 'button', text: '다시 읽기', onclick: () => retryFailed(f) }),
    el('button', { class: 'btn ghost small', type: 'button', text: '직접 입력', onclick: () => addManualRow(f.thread) }),
    // 넘기기: 이 대화는 직접 처리했으니 더 읽지 않겠다는 뜻. 읽지 못한 대화가 남아 있으면 엑셀을 내보낼 수 없다.
    el('button', { class: 'btn ghost small', type: 'button', text: '넘기기', onclick: () => {
      state.failed = state.failed.filter((x) => x !== f);
      state.readKeys.add(f.thread.key);
      renderLists();
      // 넘겨서 읽지 못한 대화가 다 없어졌고 오늘 보낼 주문도 없으면, 여기서 읽은 시각을 넘긴다
      const moved = maybeRememberCutoff();
      const canExport = state.rows.some((r) => r.status === 'today' && !r.exported);
      toast(moved ? `넘겼어요. ${rememberedNote()} 이 대화에 주문이 들어 있었다면 직접 넣어 주세요.`
        : canExport ? '넘겼어요. 엑셀을 내보내면 이 대화는 다음부터 다시 읽지 않아요. 주문이 들어 있었다면 직접 넣어 주세요.'
        : '넘겼어요. 이 대화에 주문이 들어 있었다면 직접 넣어 주세요.', false, 9000);
    } }),
  )));
}

async function retryFailed(f) {
  state.failed = state.failed.filter((x) => x !== f);
  await runAI([f.thread]);
}

function addManualRow(thread) {
  const row = newRow({ threadKey: thread ? thread.key : '', custKey: custKeyOf(thread), phone: thread && isValidPhone(thread.phone) ? formatPhone(thread.phone) : '' });
  applyMemory(row);
  // 읽은 대화에서 넣는 줄은 이번 택배 날로, '줄 추가'로 넣는 줄은 보고 있는 날짜로 들어간다
  const day = !thread ? state.day : state.demo ? 'today' : readTarget();
  if (day !== 'today') { row.status = 'hold'; row.shipDate = day === 'none' ? '' : day; }
  state.rows.push(row);
  state.day = day;
  state.tab = 'fix';
  showReview();
  const tr = document.querySelector(`#rows tr[data-id="${row.id}"]`);
  if (tr) tr.querySelector('textarea, input').focus();
}

// 원문 대화를 그린다. 새 문자는 노란 테이프 표시가 붙는다.
function threadView(row) {
  const t = state.threads.find((x) => x.key === row.threadKey);
  const msgs = t ? t.msgs.map((m) => ({ dir: m.dir, dt: m.dt, body: m.body, isNew: m.isNew }))
    : (row.snap || []).map((m) => ({ dir: m.dir, dt: new Date(m.t), body: m.body, isNew: m.isNew }));
  const wrap = el('div');
  // 캡처 사진으로 읽은 줄은 그 사진을 원문으로 보여준다
  if (t && t.shots && t.shots.length) {
    wrap.append(el('div', { class: 'shotview' }, t.shots.map((shot) => el('img', { src: shot.url, alt: '문자 화면 캡처' }))));
    return wrap;
  }
  if (!msgs.length) { wrap.append(el('p', { class: 'muted', text: '이 줄에는 연결된 문자가 없어요.' })); return wrap; }
  // 예전 문자는 최근 8건만 먼저 보여주고, 나머지는 버튼을 눌러야 보인다
  const firstNew = msgs.findIndex((m) => m.isNew);
  const start = Math.max(0, (firstNew < 0 ? msgs.length : firstNew) - 8);
  const list = el('div', { class: 'msgs' });
  const draw = (from) => {
    list.replaceChildren();
    let day = '';
    for (const m of msgs.slice(from)) {
      const d = fmtDayKo(m.dt);
      if (d !== day) { day = d; list.append(el('div', { class: 'daymark', text: d })); }
      list.append(el('div', { class: `msg ${m.dir}${m.isNew ? ' is-new' : ''}` }, m.body || '(내용 없음)', el('time', { text: `${m.dir === 'in' ? '손님' : '가게'} ${fmtTime(m.dt)}` })));
    }
  };
  draw(start);
  if (start > 0) {
    const more = el('button', { class: 'linkbtn', type: 'button', text: `이전 문자 ${start}건 더 보기`, onclick: () => { draw(0); more.remove(); } });
    wrap.append(more);
  }
  wrap.append(list);
  return wrap;
}

// 줄을 누르면 원문 대화를 연다. 넓은 화면은 오른쪽 패널, 휴대폰은 창으로 띄운다.
function openThread(row, forceDialog) {
  if (row.id != null) {
    state.selectedId = row.id;
    for (const tr of document.querySelectorAll('#rows tr')) tr.classList.toggle('is-selected', Number(tr.dataset.id) === row.id);
  }
  const narrow = window.matchMedia('(max-width: 860px)').matches;
  // 휴대폰에서는 옆 칸이 없으니 창으로 띄운다
  if (narrow || (forceDialog && row.id == null)) {
    if (!forceDialog) return; // 휴대폰에서는 '원문' 버튼을 눌렀을 때만 띄운다
    $('#dlgThreadBody').replaceChildren(threadView(row));
    $('#dlgThread').showModal();
    return;
  }
  $('#panelHint').hidden = true;
  $('#panelBody').replaceChildren(threadView(row));
}

/* ---------- 10. 엑셀 내보내기 ---------- */

function exportExcel() {
  // 날짜가 바뀐 채 열어 둔 화면이면 출고일이 된 주문부터 올린다.
  // 방금 올라온 주문은 사람이 한 번도 못 본 것이라, 그대로 내보내지 않고 확인한 뒤 다시 누르게 한다.
  const justUp = raiseDueHeld();
  if (justUp) {
    // 올라온 주문이 들어간 탭을 보여준다 (보던 탭에 안 보이는 채로 한 번 더 눌러 내보내지 않게).
    // 두 탭에 나뉘어 올라왔으면 알림에 몇 건씩인지 적는다.
    recomputeCross();
    const up = state.lastRaised || [];
    const nFix = up.filter(hasRed).length;
    state.day = 'today'; state.tab = nFix ? 'fix' : 'ready';
    renderRows(true); renderBar();
    const tr = up.length ? document.querySelector(`#rows tr[data-id="${(up.find(hasRed) || up[0]).id}"]`) : null;
    if (tr) tr.scrollIntoView({ block: 'center' });
    toast(`출고일이 된 주문 ${justUp}건이 방금 오늘 목록에 올라왔어요${nFix && nFix < justUp ? `(고칠 주문 ${nFix}건, 다 채운 주문 ${justUp - nFix}건)` : ''}. 확인한 뒤 "엑셀 내보내기"를 한 번 더 눌러 주세요.`, true, 10000, 'raise');
    return;
  }
  const today = state.rows.filter((r) => r.status === 'today' && !r.exported); // 이미 내보낸 줄은 다시 넣지 않는다
  if (!today.length) return;
  if (!state.demo) {
    // 읽지 못한 대화나 아직 안 읽은 새 문자가 남아 있으면 내보내지 않는다.
    // 그대로 내보내면 '마지막으로 읽은 시각'이 넘어가서 그 주문이 다음에도 읽히지 않고 빠진다.
    if (state.failed.length) {
      $('#detFailed').open = true;
      $('#detFailed').scrollIntoView({ block: 'center' });
      toast(`읽지 못한 대화가 ${state.failed.length}개 남아 있어요. "다시 읽기"를 누르거나, 직접 넣은 뒤 "넘기기"를 눌러 주세요.`, true, 9000);
      return;
    }
    const unread = state.messages.length ? candidates().filter((t) => !state.readKeys.has(t.key)) : [];
    if (unread.length) {
      $('#btnRead').scrollIntoView({ block: 'center' });
      toast(`올린 백업 파일에 아직 안 읽은 새 문자가 있어요(대화 ${unread.length}개). "AI로 읽기"를 먼저 눌러 주세요.`, true, 9000);
      return;
    }
  }
  // 빈칸이 있으면 내보내지 않고 알려준다
  const missing = today.filter((r) => !clean(r.items) || !clean(r.name) || !clean(r.phone) || !clean(r.address));
  if (missing.length) {
    state.tab = 'fix';
    renderRows(true);
    toast(`빈칸이 있는 줄이 ${missing.length}개 있어요. 빨간 칸을 채우거나, 그 줄의 출고일을 다른 날로 바꾸거나 빼 주세요.`, true, 8000);
    const tr = document.querySelector(`#rows tr[data-id="${missing[0].id}"]`);
    if (tr) { tr.scrollIntoView({ block: 'center' }); const empty = tr.querySelector('.is-empty'); if (empty) empty.focus(); }
    return;
  }
  // 이미 받아 둔 주문과 같은 주문일 수 있다는 빨간 표시가 남아 있으면 내보내지 않는다 (같은 주문이 두 번 나가지 않게)
  const unsure = today.filter((r) => r.marks.includes('maybe_same') || r.marks.includes('maybe_sent'));
  if (unsure.length) {
    state.day = 'today'; state.tab = 'fix';
    renderRows(true);
    toast(`이미 받아 뒀거나 내보낸 주문과 같은 주문일 수 있는 줄이 ${unsure.length}개 있어요. 같은 주문이면 둘 가운데 맞는 쪽만 남기고(수량이 다르면 맞는 수량 쪽), 다른 주문이면 빨간 표시를 눌러 지운 다음 내보내 주세요.`, true, 14000);
    const tr = document.querySelector(`#rows tr[data-id="${unsure[0].id}"]`);
    if (tr) tr.scrollIntoView({ block: 'center' });
    return;
  }
  // 표를 엑셀 한 장으로 만든다. 전화번호는 숫자가 아니라 글자로 넣어야 앞의 0이 지워지지 않는다.
  const table = [EXPORT_HEADERS, ...today.map((r) => [clean(r.items), clean(r.name), formatPhone(r.phone), clean(r.address).replace(/\s+/g, ' '), Number(r.boxes) || 1])];
  const sheet = XLSX.utils.aoa_to_sheet(table);
  sheet['!cols'] = [{ wch: 32 }, { wch: 12 }, { wch: 16 }, { wch: 60 }, { wch: 9 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '택배접수');
  const name = `${state.demo ? '예시_' : ''}대한통운_${todayStr().replace(/-/g, '')}.xlsx`;
  try {
    XLSX.writeFile(book, name);
  } catch (e) {
    toast('엑셀 파일을 만들지 못했어요. 브라우저가 내려받기를 막았을 수 있어요.', true, 8000);
    return;
  }

  // 내보낸 뒤 정리: 보낸 줄은 흐리게, 다른 날짜 줄은 저장, 어디까지 읽었는지 기억, 손님 주소 기억
  rememberAddresses(today);
  for (const r of today) r.exported = true;
  clearBulk();
  rememberSent(today);
  for (const r of state.rows) if (r.status === 'hold') r.source = 'held';
  saveHeld();
  rememberCutoff(); // 어디까지 읽었는지 기억한다
  if (!state.demo) state.unsavedDropped = false; // 예시 화면의 내보내기는 진짜 내보내기가 아니다
  recomputeCross(); // 방금 나간 주문과 겹친다던 표시를 바꾼다
  setStep(4);
  state.tab = 'sent'; // 방금 내보낸 줄을 보여준다
  renderRows(true);
  renderBar();
  const held = state.rows.filter((r) => r.status === 'hold').length;
  const red = today.filter(hasRed).length;
  toast(`${name} 파일을 내려받았어요. ${today.length}건이 들어 있어요.` + (held ? ` 다른 날짜에 보낼 주문이 ${held}건 있어요.` : '') + (red ? ` 빨간 표시가 남은 줄이 ${red}개 있으니 올리기 전에 한 번 더 봐 주세요.` : ''), false, 9000);
}

/* ---------- 11. 파일 올리기, 붙여넣기, 예시 ---------- */

// 새 파일을 올리면 이전에 읽은 내용은 비우고 다른 날짜에 보낼 주문만 남긴다
function resetSession() {
  clearBulk(); // 줄이 새로 만들어지므로 '한꺼번에 옮기기'를 되돌릴 수 없다
  state.readDay = ''; // 직접 골라 둔 '보낼 날'도 다시 저절로 잡게 한다
  const wasDemo = state.demo;
  const pastedRows = state.rows.filter((r) => /^(paste|shot)-/.test(String(r.threadKey)) && !r.exported);
  // 여기서 화면에서 비워지는 '끝내지 못한 일': 내보내지 않은 오늘 주문(백업에서 읽은 것), 읽지 못한 대화, 아직 안 읽은 대화.
  // 그 문자들이 새로 올리는 파일에 다 들어 있으면 다시 읽히니 괜찮다. 하나라도 없으면 '읽은 시각'을 스스로 넘기면 안 된다.
  // 어느 문자들인지를 돌려줘서, 새 파일을 읽은 쪽(useMessages)이 가리게 한다.
  const pending = [];
  const lost = wasDemo ? [] : state.rows.filter((r) => r.source === 'ai' && r.status === 'today' && !r.exported && !r.wasHeld && !/^(paste|shot)-/.test(String(r.threadKey)));
  if (!wasDemo) {
    const keys = new Set(lost.map((r) => r.threadKey));
    for (const f of state.failed) keys.add(f.thread.key);
    if (state.messages.length) for (const t of candidates()) if (!state.readKeys.has(t.key)) keys.add(t.key);
    for (const t of state.threads) {
      if (!keys.has(t.key) || t.paste) continue;
      for (const m of t.msgs) if (m.isNew && m.dt) pending.push(`${m.phone}|${m.dt.getTime()}`);
    }
  }
  if (lost.length) toast(`내보내지 않은 오늘 주문 ${lost.length}건을 화면에서 비웠어요. 새로 올린 파일에 그 문자가 들어 있으면 "AI로 읽기"에서 다시 읽혀요.`, false, 9000);
  if (!wasDemo && state.saveFailed) {
    // 마지막 저장이 실패한 상태면 저장소 값이 이 창보다 옛것이다. 저장소에서 다시 불러오지 않고, 이 창이 가진 받아 둔 주문을 그대로 둔다.
    state.rows = state.rows.filter((r) => !r.exported && r.status !== 'drop' && (r.source === 'held' || r.status === 'hold' || r.wasHeld));
  } else {
    state.rows = [];
    state.demo = false;
    loadHeld();
  }
  state.demo = false;
  // 붙여넣기·캡처로 읽은 줄 가운데 저장돼 있는 것은 방금 저장소에서 불러왔으니 또 넣지 않는다 (같은 주문이 두 벌 되지 않게)
  const loaded = new Set(state.rows.map((r) => r.uid).filter(Boolean));
  state.rows.push(...pastedRows.filter((r) => !state.rows.includes(r) && !(r.uid && loaded.has(r.uid))));
  state.skipped = []; state.failed = []; state.selectedId = null;
  state.readKeys = new Set();
  $('#panelBody').replaceChildren(); $('#panelHint').hidden = false;
  return pending;
}

function useMessages(messages, fileName) {
  const pending = resetSession();
  state.fileName = fileName;
  state.messages = messages;
  // 앞 파일에서 끝내지 못한 문자가 새 파일에 하나라도 없으면, 이 화면에서는 엑셀을 내보내기 전까지 읽은 시각을 스스로 넘기지 않는다
  if (pending.length) { const have = new Set(messages.map((m) => `${m.phone}|${m.dt.getTime()}`)); if (pending.some((k) => !have.has(k))) state.unsavedDropped = true; }
  // 앞날로 적힌 문자(보낸 쪽 시계가 틀린 문자나 광고)는 '가장 최근 문자'로 치지 않는다.
  // 그 시각까지 읽은 것으로 기억하면, 그날이 올 때까지 새 주문이 하나도 안 읽히기 때문이다. 읽을 대화에서 빼지는 않는다.
  const past = messages.filter((m) => m.dt.getTime() <= Date.now() + CLOCK_SLACK);
  state.fileNewest = (past.length ? past : messages).reduce((mx, m) => (!mx || m.dt > mx ? m.dt : mx), null);
  // 기준 시각: 지난번에 기억해 둔 시각. 없으면 처음 값.
  const saved = savedCutoff();
  state.cutoff = saved ? new Date(saved) : firstCutoff();
  if (!saved && Number(store.get(STORE.cutoff, '')) > 0) {
    toast(`지난번에 읽은 시각이 앞날로 잘못 적혀 있어서 ${fmtFull(state.cutoff)}로 되돌렸어요. 맞지 않으면 파일 아래 칸에서 고쳐 주세요.`, true, 12000);
  }
  buildThreads();
  // 듀얼번호로 온 대화가 하나라도 있으면 그것만 읽게 기본으로 켠다 (개인 문자가 AI에 가지 않게)
  $('#dualOnly').checked = state.threads.some((t) => t.dual);
  renderLoaded();
  // 줄이 하나도 안 남았으면 확인 화면을 닫는다 (앞 파일의 줄이 그대로 보이지 않게)
  if (state.rows.length) { autoTab(); showReview(); } else { $('#secReview').hidden = true; $('#bar').hidden = true; setStep(1); }
}

async function loadFile(file) {
  try {
    const text = await file.text();
    const { messages, unread } = parseBackup(text);
    if (!messages.length) throw new AppError('file', '파일에서 문자를 찾지 못했어요.');
    useMessages(messages, file.name);
    if (unread) toast(`읽지 못한 줄이 ${unread}개 있어요. 나머지는 정상으로 읽었어요.`, true);
  } catch (e) {
    toast(e.message || '파일을 읽지 못했어요.', true, 8000);
  }
}

// 캡처 사진 한 장을 줄여서 AI에게 보낼 수 있는 글자(base64)로 바꾼다
// 사진 파일인지 본다. 어떤 폰은 파일 종류를 비워서 넘기기 때문에 이름의 끝 글자도 같이 본다.
const isImageFile = (f) => (f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(f.name || '');

// 사진을 그림으로 연다. 첫 방법이 안 되면(일부 사진 형식) 다른 방법으로 한 번 더 해 본다.
async function openImage(file) {
  try {
    const bmp = await createImageBitmap(file);
    return { img: bmp, width: bmp.width, height: bmp.height };
  } catch (e) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ img, width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }
}

async function fileToShot(file) {
  const { img: bmp, width, height } = await openImage(file);
  const scale = Math.min(1, SHOT_MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { name: file.name || '캡처', url, data: url.split(',')[1] };
}

// 고른 사진들을 직접 넣기 창의 목록에 더한다
async function addShots(files, takeAll) {
  // 사진 고르기 창에서 온 것은 전부 사진으로 보고, 그 밖에는 사진처럼 보이는 것만 받는다
  const images = [...files].filter((f) => takeAll || isImageFile(f));
  for (const f of images) {
    try { state.shots.push(await fileToShot(f)); }
    catch (e) { toast(`${f.name || '사진'}을 읽지 못했어요. 캡처 사진(PNG, JPG)인지 확인해 주세요.`, true); }
  }
  renderShotList();
}

// 넣어 두고 아직 읽지 않은 캡처가 있으면 첫 화면에 알려준다 (창을 닫아도 잊지 않게)
function renderPending() {
  const box = $('#pendingInfo');
  const waiting = state.shots.length > 0 && !$('#dlgPaste').open;
  box.hidden = !waiting;
  if (waiting) $('#pendingText').textContent = `캡처 사진 ${state.shots.length}장을 넣어 뒀어요. 아직 읽지 않았어요.`;
}

// 창 안에 작은 사진으로 보여준다. x를 누르면 뺀다.
function renderShotList() {
  $('#shotList').replaceChildren(...state.shots.map((shot, i) => el('div', { class: 'shot' },
    el('img', { src: shot.url, alt: `캡처 ${i + 1}` }),
    el('button', { type: 'button', text: '×', 'aria-label': `캡처 ${i + 1} 빼기`, onclick: () => { state.shots.splice(i, 1); renderShotList(); } }),
  )));
  renderPending();
}

// 캡처 사진들을 열 장씩 묶어서 AI에게 읽힌다
async function readShots(note) {
  leaveDemo(); // 예시 화면이 떠 있었으면 닫고 읽는다
  if (!state.cutoff) state.cutoff = new Date(Date.now() - 1000);
  const batches = [];
  for (let i = 0; i < state.shots.length; i += SHOTS_PER_CALL) {
    const batch = { key: `shots-${SESSION}-${state.nextId++}`, phone: '', dual: false, paste: true, batch: true, note, shots: state.shots.slice(i, i + SHOTS_PER_CALL), msgs: [], newIn: 0 };
    state.threads.push(batch);
    batches.push(batch);
  }
  state.shots = [];
  renderShotList();
  await runAI(batches);
}

// 직접 넣기 창의 'AI로 읽기': 캡처 사진이 있으면 사진으로, 없으면 붙여넣은 글자로 읽는다
async function readPasted() {
  const text = clean($('#pasteText').value);
  if (!text && !state.shots.length) { toast('캡처 사진을 넣거나 문자 내용을 붙여넣어 주세요.', true); return; }
  if (!clean(store.get(STORE.key))) { $('#dlgPaste').close(); openSettings(); toast('먼저 API 키를 넣어 주세요.', true); return; }
  if (state.shots.length) {
    if (!state.cutoff) state.cutoff = new Date(Date.now() - 1000);
    $('#pasteText').value = ''; $('#pastePhone').value = '';
    $('#dlgPaste').close();
    await readShots(text);
    return;
  }
  const phone = normalizeNumber($('#pastePhone').value).phone;
  leaveDemo(); // 예시 화면이 떠 있었으면 닫고 읽는다
  if (!state.cutoff) state.cutoff = new Date(Date.now() - 1000);
  const now = new Date();
  const thread = { key: `paste-${SESSION}-${state.nextId++}`, phone, origin: 'paste', dual: false, paste: true, newIn: 1,
    msgs: [{ dir: 'in', dt: now, phone, dual: false, body: text, mms: false, isNew: true }] };
  state.threads.push(thread);
  $('#pasteText').value = ''; $('#pastePhone').value = '';
  $('#dlgPaste').close();
  await runAI([thread]);
}

// 예시 화면을 닫는다: 지어낸 줄과 대화를 비우고, 저장해 둔 진짜 주문을 다시 불러온다.
// 예시가 떠 있는 채로 진짜 주문을 읽으면 섞이고 저장도 안 되기 때문에, 캡처나 붙여넣기로 읽기 전에 꼭 부른다.
function leaveDemo() {
  if (!state.demo) return;
  resetSession();
  state.rows = state.rows.filter((r) => r.source === 'held'); // 예시에서 넣은 줄은 버리고 저장돼 있던 줄만 둔다
  if (state.sawForeign && state.stash) {
    // 예시를 보는 동안 예전 판 창이 저장소를 덮어썼다. 들어올 때 챙겨 둔 주문 가운데 사라진 것을 되살린다.
    const have = new Set(state.rows.map((r) => r.uid));
    const sent = sentUids();
    for (const r of state.stash) if (r.uid && !have.has(r.uid) && !sent.has(r.uid)) state.rows.push(r);
    state.foreignWrite = true;
    saveHeld();
  }
  state.stash = null;
  state.threads = []; state.messages = []; state.fileName = ''; state.fileNewest = null; state.cutoff = null;
  $('#loaded').hidden = true;
  $('#readStatus').textContent = '';
  $('#demoNote').hidden = true;
  if (state.rows.length) { autoTab(); showReview(); }
  else { $('#secReview').hidden = true; $('#bar').hidden = true; setStep(1); }
}

// 예시 화면: 실제 손님이 아닌 지어낸 주문으로 화면이 어떻게 생겼는지 보여준다 (AI를 부르지 않는다)
function loadDemo() {
  if (resetSession().length) state.unsavedDropped = true; // 끝내지 못한 일이 있는 채 예시로 들어갔다
  state.stash = state.rows.slice(); // 진짜 주문을 따로 챙겨 둔다 (예시를 보는 동안 예전 판 창이 저장소를 덮어써도 되살릴 수 있게)
  state.rows = [];
  state.threads = [];
  state.demo = true;
  state.target = 'today'; state.todayOpen = true; // 예시는 마감 규칙과 상관없이 오늘 주문으로 보여준다
  const base = new Date(); base.setHours(9, 0, 0, 0);
  const at = (dayOffset, h, mi) => { const d = new Date(base); d.setDate(d.getDate() + dayOffset); d.setHours(h, mi, 0, 0); return d; };
  const msg = (phone, dir, dt, body) => ({ dir, dt, phone, dual: true, body, mms: false, isNew: false });
  const A = '01000001111', B = '01000002222', C = '01000003333', D = '01000004444';
  state.messages = [
    msg(A, 'in', at(-1, 21, 10), '특대하 1개 주문이요\n홍길동 010-0000-1111\n예시시 보기구 가상로 12, 101동 202호\n입금했습니다'),
    msg(A, 'out', at(0, 9, 5), '오늘 출고하겠습니다 감사합니다'),
    msg(B, 'in', at(-20, 20, 0), '예시도 샘플군 모의면 연습길 34 김예시'),
    msg(B, 'in', at(-1, 21, 30), '절단꽃게 2키로 주문할게요'),
    msg(B, 'out', at(-1, 21, 31), '주소는 지난번과 같을까요?'),
    msg(B, 'in', at(-1, 21, 32), '네 같아요. 입금했습니다'),
    msg(C, 'in', at(-1, 22, 0), '이미리 010-0000-3333\n예시시 시범구 견본로 56 본보기아파트 3동 404호'),
    msg(C, 'in', at(-1, 22, 1), '닉네임 바다사랑 입니다. 109000원 입금했어요'),
    msg(D, 'in', at(-1, 22, 40), 'A급대하 주문입니다. 금요일 출고 부탁드려요\n박보기 010-0000-4444\n예시도 가상시 연습동 78-9'),
    msg(D, 'out', at(0, 9, 10), '네 금요일에 출고하겠습니다'),
  ];
  state.fileName = '예시 화면 (실제 주문이 아니에요)';
  state.fileNewest = at(0, 9, 10);
  state.cutoff = at(-1, 12, 0);
  buildThreads();
  $('#dualOnly').checked = true;
  renderLoaded();
  // 금요일이 며칠인지 계산해서 예시의 다른 날짜 주문에 넣는다
  const fri = new Date(); fri.setDate(fri.getDate() + ((5 - fri.getDay() + 7) % 7 || 7));
  const T = (p) => state.threads.find((t) => t.key === p);
  applyResult(T(A), { summary: '', orders: [{ recipient_name: '홍길동', recipient_phone: '010-0000-1111', address: '예시시 보기구 가상로 12, 101동 202호', items: '특대하 1', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '문자 한 통에 이름, 전화, 주소, 품목이 모두 있었다.' }] });
  applyResult(T(B), { summary: '', orders: [{ recipient_name: '김예시', recipient_phone: '', address: '예시도 샘플군 모의면 연습길 34', items: '절단꽃게 2kg', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: ['addr_from_old'], reason: '주소가 지난번과 같다고 해서 예전 문자의 주소를 가져왔다.' }] });
  applyResult(T(C), { summary: '', orders: [{ recipient_name: '이미리', recipient_phone: '010-0000-3333', address: '예시시 시범구 견본로 56 본보기아파트 3동 404호', items: '', box_count: 1, nickname: '바다사랑', ship_date: '', ship_note: '', flags: ['items_missing'], reason: '닉네임과 입금액만 있고 품목은 문자에 없었다.' }] });
  applyResult(T(D), { summary: '', orders: [{ recipient_name: '박보기', recipient_phone: '010-0000-4444', address: '예시도 가상시 연습동 78-9', items: 'A급대하 1', box_count: 1, nickname: '', ship_date: fmtDate(fri), ship_note: '금요일 출고 부탁', flags: [], reason: '손님이 금요일 출고를 요청했고 가게가 그렇게 답했다.' }] });
  $('#readStatus').textContent = '예시 화면이에요. 지어낸 주문이라 내보내도 기록에 남지 않아요.';
  state.tab = 'fix'; autoTab();
  showReview();
}

/* ---------- 12. 설정 창 ---------- */

function openSettings() {
  $('#setKey').value = store.get(STORE.key);
  renderBookInfo();
  const lockModel = !!config.model;
  const lockProducts = config.products != null;
  $('#fieldModel').hidden = lockModel;
  $('#fieldProducts').hidden = lockProducts;
  const info = $('#managedInfo');
  info.hidden = !(lockModel || lockProducts);
  const lines = [];
  if (lockModel) lines.push(`읽는 모델: ${modelName(config.model)}`);
  if (lockProducts) { const n = clean(config.products) ? clean(config.products).split('\n').length : 0; lines.push(`품목 표기 목록: ${n ? `${n}줄` : '아직 없음'}`); }
  info.replaceChildren(el('strong', { text: '관리자가 정한 설정' }), ...lines.map((t) => el('div', { text: t })));
  const model = store.get(STORE.model, DEFAULT_MODEL) || DEFAULT_MODEL;
  const sel = $('#setModel');
  // 목록에 없는 모델 이름이 저장돼 있으면 목록에 덧붙여서 보여준다
  if (![...sel.options].some((o) => o.value === model)) sel.append(el('option', { value: model, text: model }));
  sel.value = model;
  $('#setProducts').value = store.get(STORE.products);
  const rule = closeRule();
  $('#setClose').value = rule.time; $('#setSat').checked = rule.sat; $('#setSun').checked = rule.sun; $('#setHol').checked = rule.hol;
  $('#testStatus').textContent = '';
  $('#dlgSettings').showModal();
}

// 키가 없는 기기에서는 주문을 읽을 수 없다는 것을 첫 화면에 알려준다
function updateKeyNotice() {
  $('#noKey').hidden = !!clean(store.get(STORE.key));
}

function saveSettings() {
  const ok = store.set(STORE.key, clean($('#setKey').value));
  updateKeyNotice();
  // 관리자가 정한 항목은 기기에 따로 저장하지 않는다
  if (!config.model) store.set(STORE.model, $('#setModel').value);
  if (config.products == null) store.set(STORE.products, $('#setProducts').value);
  // 택배 마감: 관리 설정과 같으면 따로 적지 않는다. 그래야 나중에 관리 설정이 바뀌면 그대로 따라간다.
  const mine = { time: isTime($('#setClose').value) ? $('#setClose').value : '', sat: $('#setSat').checked, sun: $('#setSun').checked, hol: $('#setHol').checked };
  if (JSON.stringify(mine) === JSON.stringify(adminRule())) store.del(STORE.close); else store.setJSON(STORE.close, mine);
  renderReadDay();
  if (!$('#secReview').hidden) { renderRows(); renderBar(); } // 날짜 옆의 '휴무' 글자를 새 규칙에 맞춘다
  return ok;
}

// 아주 짧은 요청을 보내서 키와 연결이 되는지 확인한다
async function testConnection() {
  saveSettings();
  const status = $('#testStatus');
  status.textContent = '확인하는 중...';
  await configReady;
  try {
    await callClaude({ model: currentModel(), max_tokens: 16, messages: [{ role: 'user', content: '연결 확인입니다. "확인"이라고만 답하세요.' }] });
    status.textContent = `연결됐어요. 읽는 모델은 ${modelName(currentModel())}이에요.`;
  } catch (e) {
    status.textContent = e.message;
  }
}

/* ---------- 13. 버튼과 화면을 연결하기 ---------- */

// 올린 파일이 사진이면 캡처로, 아니면 백업 파일로 다룬다
async function takeFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const images = files.filter(isImageFile);
  if (images.length) {
    await addShots(images, true);
    if (!$('#dlgPaste').open) $('#dlgPaste').showModal();
    renderPending();
    return;
  }
  loadFile(files[0]);
}

function init() {
  $('#ver').textContent = APP_VERSION;
  configReady = loadConfig().then(() => {
    $('#modelNow').textContent = modelName(currentModel()) + (config.model ? ', 관리자가 정함' : '');
    renderReadDay();
    // 마감이 지난 뒤나 쉬는 날에 열었는데 오늘 보낼 것이 없으면, 다음 택배 날의 주문을 먼저 보여준다
    const next = autoShipDay();
    if (state.touched || $('#secReview').hidden) return;
    if (state.day === 'today' && next !== 'today' && !dayRows('today').length && dayRows(next).length) { state.day = next; state.tab = firstTab(next); }
    renderRows(true); renderBar();
  });
  renderReadDay();
  loadHeld();
  setStep(1);

  // 뭔가 누르거나 적으면 표시해 둔다. 그 뒤로는 새 버전이 있어도 화면을 갈아 치우지 않는다.
  ['click', 'input', 'change', 'drop'].forEach((ev) => document.addEventListener(ev, () => { state.touched = true; }, true));
  // 새 버전이 있는지 본다: 처음 열 때, 그리고 다른 화면에 갔다가 돌아왔을 때
  checkVersion();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    checkVersion();
    if (!state.reading) raiseDueAndShow(); // 밤새 열어 둔 화면에서도 출고일이 된 주문이 올라오게
    checkDay();
  });
  // 화면을 앞에 띄워 둔 채 자정을 넘기는 경우: 20초마다 날짜가 바뀌었는지 본다
  state.todayKey = todayStr();
  setInterval(() => { checkDay(); if (!state.reading) renderReadDay(); }, 20000); // 마감 시각을 넘기면 '보낼 날'도 다음 택배 날로 바꾼다
  // 같은 브라우저의 다른 창이 받아 둔 주문을 저장했으면 이 창에도 바로 맞춘다
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE.held) return;
    // 예전 판 창이 쓴 것인지는 읽는 중이거나 예시 화면이어도 적어 둔다. 나중에 맞출 때 이 창의 주문을 지우지 않으려는 것이다.
    // (저장소가 통째로 비워진 경우는 여기서 적지 않는다. 그것은 맞출 때 따로 알아본다.)
    if (e.newValue && !String(e.newValue).endsWith(HELD_MARK)) state.sawForeign = true;
    if (state.demo || state.reading) return; // 읽는 중이면 읽기를 마칠 때 한꺼번에 맞춘다
    if (!syncHeldFromStorage(true)) return;
    if (state.foreignWrite) saveHeld(); // 예전 판 창이 덮어쓴 것이면 이 창의 주문을 다시 적어 되살린다
    raiseDueHeld();
    if (state.rows.length && $('#secReview').hidden) { autoTab(); showReview(); return; }
    if ($('#secReview').hidden) return;
    // 이 창에서 칸에 글자를 치는 중이면 표를 바로 다시 그리지 않는다 (그리면 치던 칸에서 초점이 빠진다). 칸을 떠난 뒤에 그린다.
    const redraw = () => {
      const a = document.activeElement;
      if (a && a.closest && a.closest('#rows') && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.type !== 'date') { a.addEventListener('blur', () => setTimeout(redraw, 0), { once: true }); renderBar(); return; }
      recomputeCross(); renderRows(); renderBar();
    };
    redraw();
  });
  $('#btnDemoClose').addEventListener('click', leaveDemo);
  $('#btnOldTabOk').addEventListener('click', () => { $('#oldTabNote').hidden = true; });

  // 파일 고르기와 끌어다 놓기
  const drop = $('#drop');
  $('#btnPick').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => { takeFiles(e.target.files); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
  drop.addEventListener('drop', (e) => takeFiles(e.dataTransfer.files));
  // 화면 아무 데나 놓아도 브라우저가 파일을 열어 버리지 않게 막는다
  ['dragover', 'drop'].forEach((ev) => window.addEventListener(ev, (e) => e.preventDefault()));

  // 기준 시각과 듀얼번호 선택이 바뀌면 읽을 대화를 다시 센다
  $('#cutoff').addEventListener('change', (e) => {
    const d = new Date(e.target.value);
    if (Number.isNaN(d.getTime())) return;
    state.cutoff = d; markNew(); renderCandInfo();
  });
  $('#dualOnly').addEventListener('change', renderCandInfo);
  // 이번에 읽는 주문을 보낼 날: 저절로 잡힌 날을 다시 고르면 저절로 잡는 쪽으로 돌아간다
  $('#readDay').addEventListener('change', (e) => {
    state.readDay = e.target.value === autoShipDay() ? '' : e.target.value;
    state.readDayOn = todayStr();
    renderReadDay();
    if (state.rows.some((r) => r.source === 'ai' && !r.exported && r.status !== 'drop')) toast('다음에 읽는 주문부터 이 날로 들어가요. 이미 읽은 주문은 날짜 줄 아래의 "한꺼번에 옮기기"로 옮겨 주세요.', false, 9000);
  });

  // AI로 읽기: 키가 없으면 설정부터 연다
  $('#btnRead').addEventListener('click', () => {
    if (!clean(store.get(STORE.key))) { openSettings(); toast('먼저 API 키를 넣어 주세요.', true); return; }
    const key = `${state.fileName}|${state.cutoff ? state.cutoff.getTime() : ''}|${$('#dualOnly').checked}`;
    const already = state.lastReadKey === key && state.rows.some((r) => r.source === 'ai' && r.origin === 'backup');
    if (already && state.shots.length) { readShots(''); return; } // 백업은 이미 읽었으니 넣어 둔 캡처만 읽는다
    if (already && Date.now() > state.rereadUntil) {
      state.rereadUntil = Date.now() + 7000;
      toast('이 백업 파일은 이미 읽었어요. 다시 읽으면 표에서 고친 내용이 지워져요. 그래도 다시 읽으려면 한 번 더 누르세요.', true, 7000);
      return;
    }
    state.rereadUntil = 0;
    state.lastReadKey = key;
    clearBulk();
    raiseDueAndShow(); // 출고일이 된 주문이 있으면 먼저 올린다
    // 다시 읽을 때는 앞서 AI가 백업에서 읽은 '오늘 주문'만 비운다.
    // 다른 날짜로 맡아 뒀거나 거기서 올라온 줄, 손으로 넣은 줄, 이미 내보낸 줄, 캡처·붙여넣기로 읽은 줄은 남긴다.
    state.rows = state.rows.filter((r) => r.source !== 'ai' || r.status === 'hold' || r.wasHeld || r.exported || /^(paste|shot)-/.test(String(r.threadKey)));
    state.skipped = []; state.failed = [];
    state.readKeys = new Set();
    runAI(candidates());
  });

  // 확인 화면의 칸 바꾸기와 줄 추가
  for (const tab of document.querySelectorAll('.tab[data-tab]')) tab.addEventListener('click', () => { state.tab = tab.dataset.tab; renderRows(true); });
  // 기록 옮기기(설정 창): 다른 날짜에 보낼 주문과 단골 주소록을 파일로 내보내고 가져온다
  $('#btnHeldExport').addEventListener('click', exportHeldFile);
  $('#btnHeldImport').addEventListener('click', () => $('#heldInput').click());
  $('#heldInput').addEventListener('change', (e) => { if (e.target.files[0]) importHeldFile(e.target.files[0]); e.target.value = ''; });
  $('#btnHeldRemove').addEventListener('click', removeExportedHeld);
  $('#btnHeldKeep').addEventListener('click', () => { $('#heldAfter').hidden = true; });
  $('#btnNoKeySettings').addEventListener('click', openSettings);
  updateKeyNotice();
  $('#btnAddRow').addEventListener('click', () => addManualRow(null));
  // 출고일 한꺼번에 옮기기
  $('#btnBulkOpen').addEventListener('click', openBulk);
  $('#btnBulkCancel').addEventListener('click', () => { state.bulkDay = ''; renderBulk(); });
  $('#bulkTo').addEventListener('change', () => {
    renderBulk();
    if ($('#bulkTo').value !== 'pick') return;
    $('#bulkDate').focus();
    try { $('#bulkDate').showPicker(); } catch (e) { /* 달력을 못 띄우는 브라우저에서는 칸에 직접 적는다 */ }
  });
  ['input', 'change'].forEach((ev) => $('#bulkDate').addEventListener(ev, renderBulk));
  $('#btnBulk').addEventListener('click', moveAll);
  $('#btnBulkUndo').addEventListener('click', undoBulk);
  $('#btnBulkOk').addEventListener('click', clearBulk);
  $('#btnExport').addEventListener('click', exportExcel);

  // 설정 창
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnSettingsClose').addEventListener('click', () => $('#dlgSettings').close());
  $('#btnSettingsSave').addEventListener('click', () => {
    const ok = saveSettings();
    $('#dlgSettings').close();
    toast(ok ? '설정을 저장했어요.' : '이 브라우저에서는 설정을 저장할 수 없어요. 창을 닫으면 다시 넣어야 해요.', !ok);
  });
  $('#formSettings').addEventListener('submit', (e) => { e.preventDefault(); $('#btnSettingsSave').click(); });
  $('#btnTest').addEventListener('click', testConnection);
  $('#btnClearCutoff').addEventListener('click', () => {
    store.del(STORE.cutoff);
    // 파일을 올려 둔 채로 누르면 화면의 시각도 바로 되돌린다. 그대로 두면 지워지지 않은 것처럼 보인다.
    if (!state.fileNewest || state.demo) { toast('기억한 시각을 지웠어요. 다음에 파일을 올리면 시각을 처음 값으로 잡아요.', false, 7000); return; }
    state.cutoff = firstCutoff();
    markNew(); renderLoaded();
    toast(`기억한 시각을 지우고 ${fmtFull(state.cutoff)}로 되돌렸어요. 그 뒤에 온 문자를 새 주문으로 읽어요. 맞지 않으면 파일 아래 칸에서 고쳐 주세요.`, false, 10000);
  });
  $('#btnClearBook').addEventListener('click', () => { store.del(STORE.book); renderBookInfo(); toast('기억한 손님 주소를 모두 지웠어요.'); if (!$('#secReview').hidden) renderRows(); });
  // 지난 엑셀 가져오기: 그동안 택배사에 올렸던 엑셀을 여러 개 골라 단골 주소록을 채운다
  $('#btnBookImport').addEventListener('click', () => $('#bookInput').click());
  $('#bookInput').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    $('#bookInfo').textContent = `엑셀 ${files.length}개를 읽는 중이에요...`;
    const r = await importPastExcel(files);
    renderBookInfo();
    if (r.full) { toast('브라우저 저장 공간이 모자라서 기억하지 못했어요. 엑셀 파일 수를 줄여서 최근 것만 넣어 보세요.', true, 10000); return; }
    if (!r.nRows) {
      toast('엑셀에서 받는 분 전화번호와 주소 칸을 찾지 못했어요. 택배사에 올렸던 엑셀이 맞는지 봐 주세요.', true, 9000);
      return;
    }
    toast(`엑셀 ${r.nFiles}개에서 ${r.nRows}줄을 읽어 손님 ${r.people}명의 주소를 기억했어요.`
      + (r.nSkipped ? ` 번호나 주소가 없는 ${r.nSkipped}줄은 건너뛰었어요.` : '')
      + (r.unreadable.length ? ` 읽지 못한 파일 ${r.unreadable.length}개: ${r.unreadable.slice(0, 3).join(', ')}` : '')
      + (r.filled ? ` 지금 화면의 ${r.filled}줄에 주소를 채웠어요.` : ''), false, 12000);
  });
  $('#btnClearHeld').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const label = '받아 둔 주문 모두 지우기';
    if (state.demo) { toast('예시 화면에서는 지울 수 없어요.', true); return; }
    const saved = (r) => !r.exported && r.status !== 'drop' && (r.source === 'held' || r.status === 'hold' || r.wasHeld);
    const all = state.rows.filter(saved);
    if (!all.length) { toast('지울 주문이 없어요.'); return; }
    // 처음 누르면 몇 건이 지워지는지 단추에 보여주고, 한 번 더 눌러야 지운다
    if (btn.dataset.armed !== '1') {
      const nUp = all.filter((r) => r.status === 'today').length;
      btn.dataset.armed = '1';
      btn.textContent = `${all.length}건${nUp ? `(오늘 보낼 ${nUp}건 포함)` : ''}을 지워요. 한 번 더 누르세요`;
      setTimeout(() => { btn.dataset.armed = ''; btn.textContent = label; }, 6000);
      return;
    }
    btn.dataset.armed = ''; btn.textContent = label;
    state.rows = state.rows.filter((r) => !saved(r));
    store.set(STORE.held, '[]' + HELD_MARK); // 비웠다는 것도 이 판의 표시와 함께 적는다
    state.heldSeen = new Set();
    clearBulk();
    if (!$('#secReview').hidden) showReview();
    toast(`받아 둔 주문 ${all.length}건을 모두 지웠어요. 문자에서 다시 읽으려면 파일을 올리고 그 아래 시각을 앞으로 당기세요. 이미 보낸 주문이 섞여 나올 수 있으니 확인하고 내보내세요.`, false, 12000);
  });

  // 붙여넣기, 예시, 원문 창
  $('#btnPaste').addEventListener('click', () => { renderReadDay(); $('#dlgPaste').showModal(); renderPending(); });
  $('#btnPasteClose').addEventListener('click', () => $('#dlgPaste').close());
  $('#btnPasteRead').addEventListener('click', readPasted);
  // 캡처 사진 고르기, 창에 끌어다 놓기, 복사한 사진 붙여넣기
  $('#btnShotPick').addEventListener('click', () => $('#shotInput').click());
  $('#shotInput').addEventListener('change', (e) => { addShots(e.target.files, true); e.target.value = ''; });
  $('#dlgPaste').addEventListener('close', renderPending);
  $('#btnPendingRead').addEventListener('click', () => {
    if (!clean(store.get(STORE.key))) { openSettings(); toast('먼저 API 키를 넣어 주세요.', true); return; }
    if (!state.cutoff) state.cutoff = new Date(Date.now() - 1000);
    readShots('');
  });
  $('#btnPendingOpen').addEventListener('click', () => { renderReadDay(); $('#dlgPaste').showModal(); renderPending(); });
  $('#dlgPaste').addEventListener('drop', (e) => { e.preventDefault(); addShots(e.dataTransfer.files); });
  $('#dlgPaste').addEventListener('paste', (e) => {
    const files = [...(e.clipboardData ? e.clipboardData.files : [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); addShots(files); }
  });
  $('#btnDemo').addEventListener('click', loadDemo);
  $('#btnThreadClose').addEventListener('click', () => $('#dlgThread').close());
  $('#dlgBusy').addEventListener('cancel', (e) => e.preventDefault()); // 읽는 중에는 창을 닫지 못하게 한다

  // 내보내지 않은 주문이 있는데 창을 닫으려 하면 한 번 물어본다
  window.addEventListener('beforeunload', (e) => {
    if (!state.demo && state.rows.some((r) => r.source === 'ai' && !r.exported && r.status === 'today')) { e.preventDefault(); e.returnValue = ''; }
  });

  // 지난번에 받아 둔 주문이 있으면 바로 보여준다
  if (state.rows.length) { autoTab(); showReview(); }
}

document.addEventListener('DOMContentLoaded', init);
