// 진짜 AI(Claude)를 부르는 부분. Anthropic 공식 SDK를 쓴다.
// 흐름 시험은 이 파일을 쓰지 않는다(가짜 답으로 돈다). 읽기 채점과 서버가 쓴다.
// API 키는 여기에 적지 않는다. 환경의 비밀 값(ANTHROPIC_API_KEY)에서 SDK가 직접 읽는다.

import Anthropic from '@anthropic-ai/sdk';
import { ReadError } from '../core/read.js';

// 모델별 값 (달러, 토큰 백만 개당). 2026-11 기준이고 바뀔 수 있다. 채점표의 '건당 값'은 이 표로 낸 어림이다.
// cacheRead는 캐시에서 읽은 입력, cacheWrite는 캐시에 새로 쓴 입력의 값이다.
export const PRICES = {
  'claude-haiku-5-5': { in: 0.10, out: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { in: 2.00, out: 10.00, cacheRead: 0.10, cacheWrite: 2.50 },
};

// 답 하나에 든 토큰 수로 값을 어림한다 (달러)
export function costOf(model, usage) {
  const p = PRICES[model];
  if (!p || !usage) return 0;
  return ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out
    + (usage.cache_read_input_tokens || 0) * p.cacheRead + (usage.cache_creation_input_tokens || 0) * p.cacheWrite) / 1e6;
}

// AI를 부르는 함수를 만든다. 돌려주는 함수는 (요청 내용) → AI의 답.
//   model   읽는 모델. 채점으로 고른다: 하이쿠(claude-haiku-5-5)가 끝 기준을 통과하면 하이쿠, 아니면 소넷(claude-sonnet-5-5).
//   effort  생각 깊이(low, medium, high). 모델마다 기본값이 달라서 항상 적어 보낸다.
//   baseURL AI 서버 주소. 따로 주지 않으면 Anthropic의 공식 주소로 못 박는다.
//           (SDK는 환경 값 ANTHROPIC_BASE_URL이 있으면 그 주소로 보낸다. 작업 환경에 다른 용도의 주소가 잡혀 있어도 따라가지 않게 하려는 것이다)
//   maxRetries, timeoutMs  서버에서 쓸 때 줄여 잡는다 (요청 하나가 쓸 수 있는 바깥 호출 수와 기다리는 시간에 한도가 있다)
export function makeClaude({ model, effort = 'medium', apiKey, baseURL = 'https://api.anthropic.com', maxRetries, timeoutMs } = {}) {
  // 키를 따로 주지 않으면 SDK가 환경에서 찾는다. 잠깐 밀린 요청(429, 5xx)은 SDK가 알아서 두 번까지 다시 보낸다.
  const opts = apiKey ? { apiKey, baseURL } : { baseURL };
  if (maxRetries != null) opts.maxRetries = maxRetries;
  if (timeoutMs != null) opts.timeout = timeoutMs;
  const client = new Anthropic(opts);
  return async function callClaude(payload) {
    try {
      // 양식(도구)을 강제로 쓰게 하는 설정(tool_choice)은 넣지 않는다. 새 모델은 그 설정을 거절한다.
      // 대신 양식에 strict를 켜 두었고, 지시문에서 양식을 쓰라고 시킨다.
      // 안전 장치가 답을 거절했을 때 다른 모델로 넘기는 기능(fallbacks)은 켜지 않았다.
      // 채점은 그 모델 자체를 재야 하고, 거절된 문자는 '읽지 못한 대화'로 남아 사람이 직접 본다.
      return await client.messages.create({ model, ...payload, output_config: { effort } });
    } catch (e) {
      // 실패한 이유에 맞는 안내를 붙인다. 가장 좁은 종류부터 가린다.
      if (e instanceof Anthropic.AuthenticationError) throw new ReadError('auth', 'API 키가 맞지 않아요.');
      if (e instanceof Anthropic.PermissionDeniedError) throw new ReadError('auth', '이 키로는 쓸 수 없는 모델이거나 권한이 없어요.');
      if (e instanceof Anthropic.NotFoundError) throw new ReadError('auth', `모델 이름이 맞지 않아요 (${model}).`);
      if (e instanceof Anthropic.RateLimitError) throw new ReadError('retry', '요청이 잠깐 밀렸어요. 조금 뒤에 다시 읽어 주세요.');
      if (e instanceof Anthropic.APIConnectionError) throw new ReadError('network', 'AI에 연결하지 못했어요.');
      // AI 쪽이 잠깐 고장 났거나 너무 바쁜 것(500번대)은 문자의 잘못이 아니다. 조금 뒤에 다시 읽으면 된다.
      if (e instanceof Anthropic.APIError && e.status >= 500) throw new ReadError('retry', 'AI가 잠깐 답하지 못했어요. 조금 뒤에 다시 읽어 주세요.');
      // 그 밖의 거절. AI가 보낸 영어 설명은 화면에 내지 않고 번호만 적는다 (자세한 것은 서버 기록으로 남긴다. 손님 글은 들어 있지 않다)
      if (e instanceof Anthropic.APIError) {
        console.log(`AI 요청이 거절됨 (${e.status}): ${String(e.message || '').slice(0, 200)}`);
        throw new ReadError('api', `AI가 이 요청을 받지 않았어요 (오류 번호 ${e.status}). 계속되면 관리자에게 알려 주세요.`);
      }
      throw e;
    }
  };
}
