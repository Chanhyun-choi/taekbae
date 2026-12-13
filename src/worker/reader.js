// 손님 문자를 AI에게 읽혀 주문 줄을 만드는 일을 서버에서 돌리는 부분.
//
// 읽기는 두 군데서 시작된다.
//   예약 실행(10분마다): 그동안 온 문자를 미리 읽어 둔다. 사장이 마감하러 열었을 때 미리보기가 이미 정리돼 있게.
//   주문 화면의 "지금 읽기": 방금 온 문자처럼 아직 못 읽은 것이 남아 있을 때.
// AI의 답은 몇 초씩 걸린다. 그 사이에 가게 자료를 붙잡고 있지 않는다.
// 먼저 묻고(askAll), 답이 다 온 뒤에 그때의 자료를 새로 꺼내 반영한다(applyAnswers). 규칙은 src/core/shop.js에 있다.
//
// AI에는 그 손님의 문자만 보낸다. AI 키는 서버의 비밀 값(ANTHROPIC_API_KEY)이고 화면으로 내려가지 않는다.

import { askAll, applyAnswers, pendingThreads, pendingSplit, enteredKeys } from '../core/shop.js';
import { makeClaude } from '../ai/claude.js';
import { loadShop, mutate } from './store.js';
import { shotImages } from './shots.js';

// 고를 수 있는 모델. 채점으로 고른다: 하이쿠가 끝 기준을 통과하면 하이쿠, 아니면 소넷.
export const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5'];
export const DEFAULT_MODEL = MODELS[0];
export const modelOf = (shop) => (MODELS.includes(shop.model) ? shop.model : DEFAULT_MODEL);

// 예약 실행이 실패한 문자를 다시 묻는 규칙: 세 번까지, 지난번 실패에서 20분은 지나야 한다.
// (AI가 거절하는 문자를 10분마다 끝없이 다시 물으면 돈만 나간다. 세 번 실패하면 사장이 화면에서 직접 본다)
const AUTO_TRIES = 3;
const AUTO_WAIT_MS = 20 * 60 * 1000;
export const autoRetry = (now) => (thread, last) => !last || !last.failed || ((last.tries || 0) < AUTO_TRIES && now - (last.at || 0) >= AUTO_WAIT_MS);

// 예약 실행이 읽을 것이 있는 가게를 질의 한 번으로 찾는다. 기다린 지 오래된 가게부터 돌려준다.
// (가게마다 자료를 꺼내 확인하면 가게 수만큼 질의가 든다. 무료 요금제는 요청 하나에 DB 질의가 50번까지다)
// 읽을 것: 마감 전 문자 가운데 그 손님의 읽기 기록이 없거나, 읽은 뒤에 온 문자거나, 실패했는데 다시 물을 차례인 것.
// (붙여 넣은 글과 캡처는 넣는 그 요청에서 바로 읽혀서 받은 시각과 읽은 시각이 같다. 같은 시각이면 읽은 것으로 친다.
//  문자는 같은 시각이어도 읽을 것으로 친다. 읽은 바로 그 순간에 도착한 문자를 놓치지 않으려는 것이다)
export async function shopsToRead(env, now) {
  const rows = (await env.DB.prepare(
    `SELECT m.shop_id, MIN(m.received_at) AS first FROM messages m
     LEFT JOIN reads r ON r.shop_id = m.shop_id AND r.thread_key = m.from_no
     WHERE m.settled = 0 AND (r.thread_key IS NULL
       OR r.at < m.received_at OR (r.at = m.received_at AND m.source NOT IN ('paste', 'shot'))
       OR (r.failed <> '' AND r.tries < ? AND r.at <= ?))
     GROUP BY m.shop_id ORDER BY first`,
  ).bind(AUTO_TRIES, now - AUTO_WAIT_MS).all()).results;
  return rows.map((r) => r.shop_id);
}

// AI 키가 서버에 들어 있는지 (화면에 '읽을 수 없어요'를 미리 알리는 데 쓴다)
export const hasAI = (env) => !!(env.AI_CALL || env.ANTHROPIC_API_KEY);

// AI를 부르는 함수를 고른다. 시험에서는 env.AI_CALL에 가짜를 끼운다. 키가 없으면 null.
function aiOf(env, shop) {
  if (env.AI_CALL) return env.AI_CALL;
  if (!env.ANTHROPIC_API_KEY) return null;
  // 다시 보내기는 한 번만, 기다리는 시간은 40초까지 (무료 요금제는 요청 하나에 바깥 호출이 50번까지다)
  return makeClaude({ model: modelOf(shop), apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeoutMs: 40000 });
}

// 가게의 아직 안 읽은 손님 문자를 읽는다.
//   limit     한 번에 읽을 손님 수 (남은 손님은 다음에 읽는다)
//   parallel  동시에 몇 명씩 물을지
//   only      읽을 손님을 고르는 함수 (예약 실행은 autoRetry를 넣는다. 화면에서 누른 읽기는 넣지 않아 전부 다시 읽는다)
//   have      방금 올린 캡처 사진들 (문자 id → 사진들). 올린 바로 뒤에 읽을 때 R2에서 다시 꺼내지 않게 넘긴다.
//   skipEntered  사장이 문자를 보면서 이미 주문을 넣어 둔 손님은 건너뛸지. 여러 손님을 한꺼번에 읽을 때(예약 실행, 지금 읽기) 켠다.
//             그런 손님은 남은 손님 수(left)에도 넣지 않는다. 사장이 '다 넣었어요'를 눌러 끝낸다.
// 돌려주는 값: { asked(AI에게 물은 손님 수), read(읽은 손님 수), failed(못 읽은 손님 수), stale(그사이 새 문자가 와서 버린 답),
//               rows(새로 생긴 주문 줄 수), left(아직 안 읽은 손님 수), nokey(AI 키가 없음), badkey(AI 키가 거절됨) }
export async function readPending(env, shopId, now, { limit = 12, parallel = 5, only, have, skipEntered = false } = {}) {
  const loaded = await loadShop(env, shopId, now);
  if (!loaded) return null;
  const waiting = pendingThreads(loaded.state).length;
  const none = { asked: 0, read: 0, failed: 0, stale: 0, rows: 0 };
  if (!waiting) return { ...none, left: 0 };
  // 아직 안 읽은 손님 수 (사장이 손으로 넣어 둔 손님은 건너뛸 때는 세지 않는다)
  const leftOf = (state) => { const ent = skipEntered ? enteredKeys(state) : new Set(); return pendingSplit(state).unread.filter((t) => !ent.has(t.key)).length; };
  const entered = skipEntered ? enteredKeys(loaded.state) : new Set();
  const pick = (t, last) => !entered.has(t.key) && (!only || only(t, last));
  const ai = aiOf(env, loaded.shop);
  // 키가 없으면 읽지 않고 그대로 둔다. '읽지 못한 문자'로 적어 버리면 키를 넣은 뒤에도 실패 표시가 남는다.
  if (!ai) return { ...none, left: leftOf(loaded.state), nokey: true };
  // 1. 묻는다. 가게 자료는 건드리지 않는다.
  // 올린 캡처는 사진을 같이 보여 준다
  const answers = await askAll(loaded.state, now, ai, { limit, parallel, only: pick, images: shotImages(env, shopId, have) });
  if (!answers.length) return { ...none, left: leftOf(loaded.state) };
  // 키가 틀렸거나 권한이 없어서 실패한 답은 반영하지 않는다 (문자의 잘못이 아니다. 키를 고치면 그대로 다시 읽힌다)
  const usable = answers.filter((a) => a.code !== 'auth');
  const badkey = usable.length < answers.length;
  if (badkey) console.log(`읽기: AI 키가 거절됨 (가게 ${String(shopId).slice(0, 6)})`);
  // 2. 그때의 자료를 새로 꺼내 반영한다. 묻는 사이에 새 문자가 온 손님의 답은 버려지고 다음에 다시 읽힌다.
  const done = await mutate(env, shopId, now, (state) => {
    const res = applyAnswers(state, usable, now);
    return { read: res.read, failed: res.failed, stale: res.stale, rows: res.added.length, left: leftOf(state) };
  });
  return done ? { asked: answers.length, ...done.out, ...(badkey ? { badkey: true } : {}) } : null;
}
