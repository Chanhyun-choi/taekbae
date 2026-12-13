// 흐름 시험: 시험 상황 파일을 하나씩 가짜 AI로 돌려, 주문이 빠지거나 두 번 나가지 않는지 본다.
// AI 키 없이 돈다. 코드를 고칠 때마다 전부 다시 돌린다 (npm test).
//
// 가짜 AI는 정답을 그대로 답한다. 그래서 여기서 보는 것은 AI의 읽기 실력이 아니라 프로그램의 흐름이다:
// 조각 잇기, 보낸 번호와 주소록으로 채우기, 확인 표시, 겹친 주문 가리기, 보류와 출고일, 마감 조건.
// AI의 읽기 실력은 진짜 AI로 따로 잰다 (npm run grade).

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCases, runCase } from './lib/run.js';

for (const c of loadCases()) {
  // todo가 적힌 상황은 아직 자리만 잡아 둔 것이다
  test(`${c.id}: ${c.title}`, { skip: c.todo || false }, async () => {
    const { problems } = await runCase(c);
    assert.deepEqual(problems, [], `\n  ${problems.join('\n  ')}\n`);
    // 빨간 확인 표시가 남은 줄을 막는 설정(서버의 기본)으로도 똑같이 흘러가야 한다.
    // 상황은 어느 쪽 설정에서도 맞게 적는다: 사장이 고치거나, 표시를 눌러 확인하거나, 보류한 뒤에 마감한다.
    const strict = await runCase(c, { cfg: { strictMarks: true } });
    assert.deepEqual(strict.problems, [], `\n  (빨간 표시 막기를 켰을 때)\n  ${strict.problems.join('\n  ')}\n`);
  });
}
