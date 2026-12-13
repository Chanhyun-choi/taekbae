// 쪼개져 온 긴 문자를 다시 하나로 잇는다.
//
// 2026-12-13에 직접 확인한 것: 아이폰에서 보낸 긴 문자가 한 통으로 오지 않고
// 짧은 문자 두 건으로 쪼개져 1초 간격으로 들어왔다. 문장 중간에서 잘렸다.
// 잇지 않고 읽으면 주소와 이름이 서로 다른 주문으로 갈리거나 주소 중간에 빈칸이 끼어든다.
//
// 규칙 (네 가지가 모두 맞아야 잇는다)
//   1. 같은 번호에서 온 문자다.
//   2. 둘 다 짧은 문자(sms)다. 긴 문자(lms)와 사진 문자(mms)는 쪼개지지 않는다.
//   3. 업체가 적어 준 시각의 차이가 몇 초 안이다. 도착한 순서가 아니라 적힌 시각으로 줄을 세운다.
//      (업체는 전달에 실패하면 5분 뒤에 다시 보내는데, 그때도 처음 시각을 그대로 적는다)
//   4. 앞 조각이 '꽉 찬 길이'다. 쪼개진 문자는 마지막 조각만 짧다.
//      이 조건 덕분에 손님이 짧은 문자 두 통을 연달아 보낸 것은 붙이지 않는다.
//
// 아직 확인하지 못한 것: 조각 하나의 실제 길이, 조각 끝의 빈칸이 떼어져 오는지, 안드로이드와 다른 통신사의 모양.
// 아래 숫자는 어림이다. 업체 API로 받은 문자 원본을 본 뒤에 맞춘다.
//
// 어림은 '잇는 쪽'으로 기울여 잡았다. 두 가지로 틀릴 수 있는데 무게가 다르다.
//   잘못 이음: 손님이 따로 보낸 두 통이 빈칸 없이 붙는다. 원문 조각은 화면에 그대로 남고, 글도 대개 그대로 읽힌다.
//   못 이음:   주소가 두 통으로 갈려 "…도" / "로면 …"처럼 읽힌다. 주소 중간에 빈칸이 끼거나 다른 주문으로 갈린다. 이쪽이 더 나쁘다.

// 기본 설정
export const STITCH_DEFAULTS = {
  gapMs: 10000,   // 조각 사이 시각 차이가 이 안이어야 한다
  fullBytes: 70,  // 한글 2, 영문·숫자 1로 센 길이가 이 이상이면 꽉 찬 조각으로 본다
  fullChars: 40,  // 또는 글자 수가 이 이상이면 꽉 찬 조각으로 본다
};

// 문자 길이를 옛 문자 규격처럼 센다: 영문·숫자·기호는 1, 한글 같은 나머지 글자는 2
export function smsBytes(text) {
  let n = 0;
  for (const ch of String(text || '')) n += ch.codePointAt(0) < 0x80 ? 1 : 2;
  return n;
}

// 꽉 찬 조각인지 (뒤에 이어지는 조각이 있을 만한 길이인지)
export function looksFull(text, cfg = STITCH_DEFAULTS) {
  const t = String(text || '');
  return smsBytes(t) >= cfg.fullBytes || [...t].length >= cfg.fullChars;
}

// 이을 수 있는 종류인지: 짧은 문자이고 사진이 없다
const joinable = (m) => (m.type || 'sms') === 'sms' && !(m.media && m.media.length);

// 문자 목록을 받아, 쪼개져 온 것을 이어 붙인 목록으로 돌려준다.
// 받는 값: [{ id, from, at(밀리초), type, body, media, seq(도착 순서) }]
// 돌려주는 값: [{ id, ids, from, at, lastAt, type, body, media, parts, joined, unsure }]
//   parts  이어 붙이기 전의 조각들 (화면에 원문 그대로 보여 주려고 남긴다)
//   joined 두 조각 이상을 이었으면 true
//   unsure 조각 순서가 확실하지 않으면 true (사람이 확인해야 한다)
export function stitch(messages, cfg = STITCH_DEFAULTS) {
  // 번호별로 나눠서 적힌 시각 순서로 줄을 세운다. 시각이 같으면 도착한 순서를 따른다.
  const bySender = new Map();
  for (const m of messages) {
    if (!bySender.has(m.from)) bySender.set(m.from, []);
    bySender.get(m.from).push(m);
  }
  const out = [];
  for (const list of bySender.values()) {
    list.sort((a, b) => a.at - b.at || (a.seq || 0) - (b.seq || 0));
    let group = [];
    // 묶음 하나는 문자 한 통이 될 수도 있고 여러 통으로 다시 갈릴 수도 있다
    const flush = () => { if (group.length) out.push(...[].concat(makeOne(group, cfg))); group = []; };
    for (const m of list) {
      const prev = group[group.length - 1];
      // 앞 문자와 이을 수 있는지: 둘 다 짧은 문자이고 시각이 가깝다
      const near = prev && joinable(prev) && joinable(m) && m.at - prev.at <= cfg.gapMs;
      if (!near) flush();
      group.push(m);
    }
    flush();
  }
  // 전체를 다시 시각 순서로
  out.sort((a, b) => a.at - b.at || a.seq - b.seq);
  return out;
}

// 시각이 가까운 짧은 문자 묶음 하나를 받아, 이어야 할 것은 잇고 아닌 것은 따로 둔다.
// 묶음 안에서 '꽉 찬 조각 … 꽉 찬 조각, 마지막 조각' 모양이면 한 통이다.
function makeOne(group, cfg) {
  if (group.length === 1) return single(group[0]);
  const full = group.map((m) => looksFull(m.body, cfg));
  // 꽉 찬 조각이 하나도 없으면 손님이 짧은 문자를 연달아 보낸 것이다. 붙이지 않는다.
  if (!full.some(Boolean)) return splitAll(group);
  // 바른 모양: 마지막만 빼고 전부 꽉 찼다
  const allButLastFull = full.slice(0, -1).every(Boolean);
  if (allButLastFull) return joined(group, false);
  // 두 조각인데 짧은 것이 앞에 있다: 업체가 적은 시각이 뒤바뀐 것으로 보고 순서를 바꿔 잇는다.
  // 확실하지 않으니 표시를 남겨 사람이 보게 한다.
  if (group.length === 2 && !full[0] && full[1]) return joined([group[1], group[0]], true);
  // 그 밖의 모양(중간에 짧은 조각이 낀 것)은 짧은 조각에서 끊는다
  const pieces = [];
  let run = [];
  group.forEach((m, i) => {
    run.push(m);
    if (!full[i]) { pieces.push(run.length > 1 ? joined(run, false) : single(run[0])); run = []; }
  });
  if (run.length) pieces.push(run.length > 1 ? joined(run, false) : single(run[0]));
  return pieces;
}

// 묶음을 풀어 한 통씩 따로 돌려준다
const splitAll = (group) => group.map(single);

// 조각 하나짜리 문자
function single(m) {
  return {
    id: m.id, ids: [m.id], from: m.from, at: m.at, lastAt: m.at, seq: m.seq || 0,
    type: m.type || 'sms', subject: m.subject || '', body: m.body || '', media: m.media || [],
    parts: [{ id: m.id, at: m.at, body: m.body || '' }], joined: false, unsure: false,
  };
}

// 여러 조각을 빈칸 없이 이어 붙인 문자
function joined(parts, unsure) {
  const first = parts[0];
  return {
    id: first.id, ids: parts.map((p) => p.id), from: first.from,
    at: Math.min(...parts.map((p) => p.at)), lastAt: Math.max(...parts.map((p) => p.at)),
    seq: Math.min(...parts.map((p) => p.seq || 0)),
    type: 'sms', subject: '', body: parts.map((p) => p.body || '').join(''), media: [],
    parts: parts.map((p) => ({ id: p.id, at: p.at, body: p.body || '' })), joined: true, unsure,
  };
}

// 이어 붙인 자리에 걸친 글자 (빈칸을 뺀 뒤, 앞 조각의 끝 2글자 + 뒷조각의 첫 1글자, 그리고 끝 1글자 + 첫 2글자).
// 이 글자가 주소 칸에 들어 있으면 이음 자리가 주소 안에 있는 것이라, 주소에 확인 표시를 붙인다.
// (업체나 통신사가 조각 끝의 빈칸을 떼고 보냈다면 "12 301호"가 "12301호"로 붙을 수 있다.
//  손님이 따로 보낸 두 통이 잘못 붙었을 때도 "…로 15" + "2층이에요"가 "152층"이 된다)
// 세 글자만 보는 까닭: 이음 자리가 주소의 맨 앞이나 맨 끝 가까이에 있어도 잡으려는 것이다.
// 길게 보면 "…아파트 3" + "01호입니다"처럼 주소가 이음 자리 바로 뒤에서 끝날 때 놓친다.
export const seamKeys = (msg) => seamsOf(msg).flatMap((s) => s.keys);

// 이은 문자의 이음 자리들. 자리마다 { keys(이음 자리에 걸친 글자들), before(앞 조각의 글), after(뒤 조각의 글) }
// 화면이 "어느 자리에서 나뉘었는지"를 보여 줄 때 before와 after를 쓴다.
export function seamsOf(msg) {
  const out = [];
  if (!msg.joined) return out;
  for (let i = 0; i < msg.parts.length - 1; i++) {
    const a = [...msg.parts[i].body.replace(/\s/g, '')];
    const b = [...msg.parts[i + 1].body.replace(/\s/g, '')];
    const keys = [];
    if (a.length >= 2 && b.length >= 1) keys.push(a.slice(-2).join('') + b[0]);
    if (a.length >= 1 && b.length >= 2) keys.push(a[a.length - 1] + b.slice(0, 2).join(''));
    out.push({ keys, before: msg.parts[i].body, after: msg.parts[i + 1].body });
  }
  return out;
}
