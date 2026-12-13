// 지금 판과 새 판을 겨룰 때만 쓰는 서버 들머리. 진짜 서버(src/worker/index.js)에 가짜 AI와 가짜 통신 업체를 끼운다.
// 가짜 AI의 답은 scenario.json에서 온다. 진짜 AI와 통신 업체에는 닿지 않는다. 배포에는 쓰지 않는다.
import worker from '../../src/worker/index.js';
import scenario from './scenario.json';

// 답 양식의 빈 줄 (scenario.json에는 채운 칸만 적는다)
const blank = { recipient_name: '', recipient_phone: '', address: '', items: '', box_count: 1, nickname: '', ship_date: '', ship_note: '', flags: [], reason: '' };
// 다가오는 목요일의 한국 날짜 (날짜를 지정한 주문의 출고일로 쓴다. 지금 판 쪽 가짜 AI도 같은 날을 쓴다)
const thursday = () => { const d = new Date(Date.now() + 9 * 3600000); do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== 4); return d.toISOString().slice(0, 10); };

// 가짜 AI: 손님 번호별로 정해 둔 답을 한다. fail이면 읽기를 거절한 것처럼 실패한다.
const fakeAI = async (payload, thread) => {
  await new Promise((r) => setTimeout(r, 200));
  const a = scenario.answers[thread.key];
  if (!a) return { content: [{ type: 'tool_use', input: { orders: [], summary: '', attention: '' } }] };
  if (a.fail) throw Object.assign(new Error('AI가 이 문자의 읽기를 거절했어요. 직접 확인해 주세요.'), { code: 'refusal' });
  const orders = a.orders.map((o) => ({ ...blank, ...o, ship_date: o.ship_date === 'THURSDAY' ? thursday() : (o.ship_date || '') }));
  return { content: [{ type: 'tool_use', input: { orders, summary: a.summary || '', attention: a.attention || '' } }] };
};
// 가짜 통신 업체: 무엇을 물어도 빈 목록을 답한다
const fakeOut = async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const wrap = (env) => { const e = Object.create(env); e.AI_CALL = fakeAI; e.OUT_FETCH = fakeOut; return e; };

// 예약 실행(scheduled)은 내보내지 않는다. 화면과 웹훅만 받는다.
export default { fetch: (request, env, ctx) => worker.fetch(request, wrap(env), ctx) };
