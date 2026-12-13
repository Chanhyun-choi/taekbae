// 문자 받기(웹훅) 시험.
// 지킬 것: 서명이 맞는 요청만 받는다, 같은 문자는 한 번만 쌓인다, 원문을 한 글자도 바꾸지 않는다.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, sign, ORIGIN } from '../lib/server.js';
import { signatureBase } from '../../src/worker/hook.js';

const server = await startServer();
const opts = { skip: server ? false : 'wrangler가 없어 건너뜀 (npm install 뒤에 돈다)' };
let shop, other;

before(async () => {
  if (!server) return;
  shop = await server.makeShop('바다상회');
  other = await server.makeShop('다른가게');
});
after(() => server && server.stop());

test('서명할 글자는 주소 뒤에 파라미터를 키 사전순으로 이어 붙인 것이다', () => {
  // 업체 문서의 방식. 대문자가 소문자보다 앞선다(글자 코드 순서).
  assert.equal(signatureBase('https://a.test/hook/x', { b: '2', a: '1', B: '3' }), 'https://a.test/hook/xB3a1b2');
});

test('맞는 서명의 문자는 받아서 원문 그대로 쌓는다', opts, async () => {
  const body = '갈치 2박스요\n  주소는 <b>가나시</b> 다라로 12 & "301호" 😀  ';
  const { res, params } = await shop.hook({ Body: body, From: '+821000000011' });
  assert.equal(res.status, 204);
  const row = (await shop.stored()).find((m) => m.id === params.MessageId);
  assert.ok(row, '문자가 쌓이지 않았다');
  assert.equal(row.body, body, '본문이 바뀌었다');
  assert.equal(row.from_no, '01000000011');
  assert.equal(row.at, Date.parse(params.Timestamp));
  assert.equal(row.source, 'hook');
});

test('서명이 없으면 거절하고 쌓지 않는다', opts, async () => {
  const before = (await shop.stored()).length;
  const { res } = await shop.hook({}, { signature: null });
  assert.equal(res.status, 401);
  assert.equal((await shop.stored()).length, before);
});

test('서명이 틀리면 거절한다 (다른 비밀 값, 빈 서명, 엉뚱한 글자)', opts, async () => {
  const before = (await shop.stored()).length;
  assert.equal((await shop.hook({}, { secret: 'wrong-secret' })).res.status, 401);
  assert.equal((await shop.hook({}, { signature: '' })).res.status, 401);
  assert.equal((await shop.hook({}, { signature: 'AAAA' })).res.status, 401);
  assert.equal((await shop.stored()).length, before);
});

test('서명한 뒤에 내용을 바꾼 요청은 거절한다', opts, async () => {
  const params = shop.hookParams({ Body: '전복 1박스' });
  const signature = sign(shop.hookUrl, params, shop.signing);
  // 본문, 보낸 번호, 시각을 하나씩 바꿔 본다
  for (const change of [{ Body: '전복 100박스' }, { From: '+821000000099' }, { Timestamp: new Date(Date.now() - 1000).toISOString() }, { Extra: '1' }]) {
    const { res } = await shop.hook({}, { signature, sendParams: { ...params, ...change } });
    assert.equal(res.status, 401, `${Object.keys(change)[0]}을 바꿨는데 받았다`);
  }
  assert.equal((await shop.stored()).some((m) => m.id === params.MessageId), false);
});

test('다른 가게의 비밀 값으로 서명했거나 다른 가게 주소로 서명한 요청은 거절한다', opts, async () => {
  // 다른 가게의 비밀 값으로 이 가게 주소에 보낸다
  assert.equal((await shop.hook({}, { secret: other.signing })).res.status, 401);
  // 이 가게의 맞는 요청을 그대로 다른 가게 주소로 보낸다 (주소가 서명에 들어 있어 통하지 않는다)
  const r = await shop.hook({}, { path: `/hook/${other.id}` });
  assert.equal(r.res.status, 401);
  assert.equal((await other.stored()).length, 0);
});

test('서명 비밀 값을 아직 넣지 않은 가게는 아무것도 받지 않는다', opts, async () => {
  const bare = await server.makeShop('빈가게', { provider: false, login: false });
  for (const o of [{ signature: null }, { signature: '' }, { secret: '' }, {}]) {
    const { res } = await bare.hook({}, o);
    assert.equal(res.status, 401);
  }
  assert.equal((await bare.stored()).length, 0);
});

test('같은 문자가 두 번 와도 한 건만 쌓인다', opts, async () => {
  const id = 'msg-twice';
  const first = await shop.hook({ MessageId: id, Body: '고등어 3손' });
  // 업체가 전달에 실패했다고 보고 같은 문자를 다시 보낸다
  const again = await shop.hook({ MessageId: id, Body: '고등어 3손', Timestamp: first.params.Timestamp });
  assert.equal(first.res.status, 204);
  assert.equal(again.res.status, 204);
  assert.equal((await shop.stored()).filter((m) => m.id === id).length, 1);
});

test('같은 문자 번호라도 가게가 다르면 따로 쌓인다', opts, async () => {
  await shop.hook({ MessageId: 'msg-same-id', Body: '이 가게 문자' });
  await other.hook({ MessageId: 'msg-same-id', Body: '다른 가게 문자' });
  assert.equal((await shop.stored()).find((m) => m.id === 'msg-same-id').body, '이 가게 문자');
  assert.equal((await other.stored()).find((m) => m.id === 'msg-same-id').body, '다른 가게 문자');
});

test('너무 오래됐거나 앞선 시각의 요청은 쌓지 않는다 (가로챈 옛 요청을 다시 보내는 것을 막는다)', opts, async () => {
  const old = await shop.hook({ Timestamp: new Date(Date.now() - 25 * 3600 * 1000).toISOString() });
  const ahead = await shop.hook({ Timestamp: new Date(Date.now() + 10 * 60 * 1000).toISOString() });
  // 거절하면 업체가 계속 다시 보내므로 받았다고는 답한다
  assert.equal(old.res.status, 204);
  assert.equal(ahead.res.status, 204);
  const ids = (await shop.stored()).map((m) => m.id);
  assert.equal(ids.includes(old.params.MessageId), false);
  assert.equal(ids.includes(ahead.params.MessageId), false);
  // 업체가 5분 뒤, 몇 시간 뒤에 다시 보낸 것은 받는다
  const late = await shop.hook({ Timestamp: new Date(Date.now() - 6 * 3600 * 1000).toISOString() });
  assert.equal((await shop.stored()).some((m) => m.id === late.params.MessageId), true);
});

test('시각이 없거나 읽을 수 없으면 받지 않는다', opts, async () => {
  assert.equal((await shop.hook({ Timestamp: '' })).res.status, 400);
  assert.equal((await shop.hook({ Timestamp: '어제' })).res.status, 400);
});

test('다른 계정의 요청은 거절한다', opts, async () => {
  const { res, params } = await shop.hook({ AccountId: 'acct-someone-else' });
  assert.equal(res.status, 401);
  assert.equal((await shop.stored()).some((m) => m.id === params.MessageId), false);
});

test('받은 문자가 아닌 알림(보낸 문자의 결과 등)은 쌓지 않는다', opts, async () => {
  const a = await shop.hook({ Direction: 'outbound', Status: 'delivered' });
  const b = await shop.hook({ Status: 'failed' });
  assert.equal(a.res.status, 204);
  assert.equal(b.res.status, 204);
  const ids = (await shop.stored()).map((m) => m.id);
  assert.equal(ids.includes(a.params.MessageId) || ids.includes(b.params.MessageId), false);
});

test('없는 가게 주소와 GET 요청은 받지 않는다', opts, async () => {
  assert.equal((await shop.hook({}, { path: '/hook/no-such-shop' })).res.status, 404);
  assert.equal((await server.fetch(`/hook/${shop.id}`)).status, 405);
});

test('문자 한 건을 받는 데 DB 질의가 몇 번 안 든다 (무료 한도 50번)', opts, async () => {
  server.counter.db = 0;
  await shop.hook({ Body: '한도 확인' });
  assert.ok(server.counter.db <= 6, `질의 ${server.counter.db}번`);
});

test('웹훅 응답에는 쿠키도 본문도 없다', opts, async () => {
  const { res } = await shop.hook();
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(await res.text(), '');
  assert.ok(ORIGIN);
});
