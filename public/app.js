// 화면에서 도는 코드는 이것뿐이다. 키나 손님 자료를 다루지 않는다.

// '번호 복사', '링크 복사' 단추: 단추에 적힌 값을 복사하고 잠깐 알려 준다
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const value = b.dataset.copy;
  const label = b.dataset.label || b.textContent;
  b.dataset.label = label;
  const done = (text) => { b.textContent = text; setTimeout(() => { b.textContent = label; }, 1500); };
  // 복사가 막힌 브라우저에서는 값을 단추에 그대로 보여 준다
  if (!navigator.clipboard) { b.textContent = value; return; }
  navigator.clipboard.writeText(value).then(() => done('복사했어요'), () => { b.textContent = value; });
});

// 오늘 문자함을 켜 둔 채 다른 앱(문자, 전화)에 다녀오면 새 문자를 다시 읽는다
if (document.querySelector('[data-live]')) {
  let leftAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leftAt = Date.now();
    else if (leftAt && Date.now() - leftAt > 30000) location.reload();
  });
}

// 캡처 사진 올리기: 올리기 전에 사진을 줄인다 (긴 쪽 1568점, JPEG). 글자는 읽히고 올리는 양은 크게 준다.
// 줄이지 못하는 브라우저나 사진이면 고른 그대로 올린다 (크기와 종류는 서버가 다시 본다).
// 길게 이어 찍은 캡처(스크롤 캡처)는 통째로 줄이면 글자가 뭉개져서 AI도 사람도 읽을 수 없다 (12-14 검증에서 찾음).
// 세로가 가로의 2.7배를 넘으면 위에서부터 같은 높이로 잘라 여러 장으로 만든다. 한 장은 가로의 2배를 넘지 않는다.
// 잘린 자리에 걸친 글이 한쪽에서는 온전히 보이게, 이웃한 장을 조금씩 겹쳐 자른다.
// 겹치는 높이는 장수와 상관없이 같다. 전에는 한 장을 늘 가로의 2배로 잘라서, 두 장으로 나뉠 때는 절반 넘게 겹쳤다.
// 그러면 겹친 자리의 주문이 두 번 읽히기 쉽다 (12-14 세 번째 검증에서 찾음. 두 번 읽힌 줄은 서버가 표시를 붙여 막는다).
const SHOT_MAX_SIDE = 1568;
const SHOT_TALL = 2.7;      // 세로가 가로의 이 배수를 넘으면 나눈다 (서버는 3.2배를 넘는 사진을 받지 않는다)
const SHOT_PIECE = 2;       // 나눈 한 장의 높이는 이것을 넘지 않는다 (가로의 몇 배)
const SHOT_OVERLAP = 0.4;   // 이웃한 장이 겹치는 높이 (가로의 몇 배). 주문 한 건의 말풍선이 한쪽에 온전히 들어갈 만큼 잡았다 (어림)
// 사진 하나를 줄인다. 길게 이어 찍은 캡처면 여러 장으로 나눈다. 돌려주는 값은 파일들의 배열이다.
async function shrinkShot(file) {
  const bmp = await createImageBitmap(file);
  const w = bmp.width, h = bmp.height;
  // 자를 자리들: [위에서 몇 점, 높이]
  const cuts = [];
  if (h > w * SHOT_TALL) {
    const most = Math.round(w * SHOT_PIECE), over = Math.round(w * SHOT_OVERLAP);
    // 장수를 먼저 정하고, 겹치는 높이는 그대로 둔 채 모든 장의 높이를 똑같이 맞춘다. 마지막 장은 사진의 맨 아래에 맞춘다.
    const n = Math.ceil((h - over) / (most - over));
    const piece = Math.ceil((h + over * (n - 1)) / n);
    for (let i = 0; i < n; i++) cuts.push([i === n - 1 ? h - piece : i * (piece - over), piece]);
  } else cuts.push([0, h]);
  const out = [];
  for (const [top, high] of cuts) {
    const scale = Math.min(1, SHOT_MAX_SIDE / Math.max(w, high));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(high * scale));
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff'; // 비치는 바탕은 흰색으로 채운다
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(bmp, 0, top, w, high, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) throw new Error('줄이지 못함');
    out.push(new File([blob], `capture${out.length + 1}.jpg`, { type: 'image/jpeg' }));
  }
  return out;
}
document.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-shrink]');
  if (!form || form.dataset.shrunk) return;
  const input = form.querySelector('input[type=file]');
  if (!input || !input.files.length || !window.createImageBitmap || !window.DataTransfer) return;
  // 줄인 사진으로 바꿔 끼운 다음에 폼을 보낸다
  e.preventDefault();
  form.dataset.shrunk = '1';
  // 단추의 글은 바로 아래의 '시간이 걸리는 단추' 코드가 곧 바꾼다. 올리지 않고 멈출 때 되돌리려고 적어 둔다.
  const button = form.querySelector('button[type=submit]');
  const label = button ? button.textContent : '';
  (async () => {
    let bag = null;
    try {
      bag = new DataTransfer();
      for (const f of input.files) {
        // 줄이지 못한 사진(깨졌거나 브라우저가 모르는 종류)만 고른 그대로 올린다. 나머지는 줄이고, 긴 캡처는 나눈다.
        // (전에는 한 장만 못 줄여도 전부 고른 그대로 올려서, 같이 고른 긴 캡처가 나뉘지 못한 채 서버에서 거절됐다)
        let pieces;
        try { pieces = await shrinkShot(f); } catch (err) { pieces = [f]; }
        for (const piece of pieces) bag.items.add(piece);
      }
    } catch (err) { bag = null; /* 고른 그대로 올린다 */ }
    // 긴 캡처를 나눴더니 한 번에 올릴 수 있는 장수를 넘으면, 올리지 않고 까닭을 알린다
    const max = Number(form.dataset.max) || 10;
    if (bag && bag.files.length > max && bag.files.length > input.files.length) {
      const picked = form.querySelector('[data-picked]');
      if (picked) picked.textContent = `길게 이어 찍은 캡처는 여러 장으로 나눠서 올라가요. 나누면 ${bag.files.length}장이라 한 번에 올릴 수 있는 ${max}장을 넘어요. 사진을 몇 장씩 나눠서 올리거나, 더 짧게 캡처해 주세요.`;
      delete form.dataset.shrunk;
      delete form.dataset.sent;
      if (button) button.textContent = label;
      return;
    }
    if (bag) input.files = bag.files;
    form.submit();
  })();
});

// PC에서 캡처를 파일로 저장하지 않고 넣기: 복사한 캡처를 화면에 붙여 넣거나(Ctrl+V) 사진 파일을 끌어다 놓으면
// 사진 고르기 칸에 담긴다. 올라가는 것은 단추를 눌렀을 때다. 글을 붙여 넣는 것은 건드리지 않는다.
const shotForm = document.querySelector('form[data-shrink]');
if (shotForm && window.DataTransfer) {
  const input = shotForm.querySelector('input[type=file]');
  const picked = shotForm.querySelector('[data-picked]');
  const max = Number(shotForm.dataset.max) || 10;
  const tell = (text) => { if (picked) picked.textContent = text; };
  // 지금 담긴 사진 수를 알려 준다. 한도를 넘으면 올리기 전에 알려 준다.
  const count = (verb) => {
    const n = input.files.length;
    if (!n) return '';
    return n > max ? `사진이 ${n}장이에요. 한 번에 ${max}장까지만 올릴 수 있어요. 사진을 다시 골라 주세요.` : `사진 ${n}장을 ${verb}. 아래 단추를 누르면 올라가요.`;
  };
  // 이미 골라 둔 사진 뒤에 새 사진을 더한다
  const addShots = (files) => {
    const images = [...files].filter((f) => (f.type || '').startsWith('image/'));
    if (!images.length) return false;
    const bag = new DataTransfer();
    for (const f of input.files) bag.items.add(f);
    for (const f of images) bag.items.add(f);
    input.files = bag.files;
    tell(count('담았어요'));
    return true;
  };
  input.addEventListener('change', () => tell(count('골랐어요')));
  document.addEventListener('paste', (e) => {
    const clip = e.clipboardData;
    if (!clip) return;
    // 글이 같이 실려 있으면 글 붙여 넣기로 보고 건드리지 않는다.
    // (엑셀 칸처럼 글과 그림이 같이 실리는 복사가 있다. 그림만 담고 글을 버리면 글 칸에 아무것도 안 들어간다. 12-14 검증에서 찾음)
    if ((clip.getData('text/plain') || '').trim()) {
      // 글 칸이 아닌 곳에 붙여 넣었으면 아무 일도 일어나지 않는다. 그림이 같이 실려 있었으면 까닭을 알려 준다.
      const box = document.activeElement;
      const typing = box && (box.tagName === 'TEXTAREA' || (box.tagName === 'INPUT' && box.type !== 'file'));
      if (!typing && [...clip.files].some((f) => (f.type || '').startsWith('image/'))) {
        tell('글과 그림이 같이 복사돼 있어서 담지 않았어요. 글을 넣으려면 위의 글 칸을 누른 뒤에 붙여 넣고, 캡처를 넣으려면 그림만 복사해서 붙여 넣어 주세요.');
      }
      return;
    }
    if (addShots(clip.files)) e.preventDefault();
  });
  // 끌어다 놓은 파일을 브라우저가 새 화면으로 열어 버리지 않게 막고 사진만 담는다
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (!addShots(e.dataTransfer.files)) tell(`사진 파일만 담을 수 있어요.${input.files.length ? ` 지금 담긴 사진은 ${input.files.length}장이에요.` : ''}`);
  });
}

// 시간이 걸리는 단추(지금 읽기, 파일 만들기): 누르면 글을 바꾸고, 끝나기 전에 또 눌리지 않게 한다
document.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-wait]');
  if (!form) return;
  if (form.dataset.sent) { e.preventDefault(); return; }
  form.dataset.sent = '1';
  const b = form.querySelector('button[type=submit]');
  if (b) b.textContent = form.dataset.wait;
});
// 뒤로 가기로 돌아왔을 때는 단추를 다시 누를 수 있게 되돌린다
window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

// 파일을 만든 바로 뒤의 화면: 파일을 한 번 저절로 내려받는다. 같은 화면을 다시 열어도 또 받지 않는다.
const auto = document.querySelector('a[data-auto-download]');
if (auto) {
  const key = `got:${auto.getAttribute('href')}`;
  let got = false;
  try { got = !!sessionStorage.getItem(key); sessionStorage.setItem(key, '1'); } catch (err) { got = false; }
  // 주소에서 "방금 만들었다"는 꼬리(?new=1)를 뗀다. 이 화면을 새로 읽거나 같은 주소를 다시 열어도 같은 파일이 또 받아지지 않는다.
  // (폰은 다른 앱에 다녀오면 화면을 새로 읽는 일이 잦다. 위의 기억은 탭이 새로 열리면 사라진다)
  try { history.replaceState(null, '', location.pathname); } catch (err) { /* 못 떼어도 위의 기억이 한 번은 막는다 */ }
  if (!got) location.href = auto.href;
}

// 접어 둔 칸(주문이 없다고 읽은 문자 같은 것)으로 가는 링크를 누르면 그 칸을 펼친다
// 가리키는 것이 접어 둔 칸 안에 들어 있어도(그 칸 안의 문자 하나나 주문 하나) 바깥 칸을 펼치고 그 자리로 간다
function openTarget() {
  const el = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
  let opened = false;
  for (let box = el; box; box = box.parentElement) {
    if (box.tagName === 'DETAILS' && !box.open) { box.open = true; opened = true; }
  }
  // 접혀 있을 때는 브라우저가 그 자리로 가지 못했다. 펼친 뒤에 다시 간다.
  if (opened && el !== null && el.tagName !== 'DETAILS') el.scrollIntoView();
}
window.addEventListener('hashchange', openTarget);
openTarget();
