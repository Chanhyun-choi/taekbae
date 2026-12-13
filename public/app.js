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
const SHOT_MAX_SIDE = 1568;
async function shrinkShot(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, SHOT_MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff'; // 비치는 바탕은 흰색으로 채운다
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.85));
  if (!blob) throw new Error('줄이지 못함');
  return new File([blob], 'capture.jpg', { type: 'image/jpeg' });
}
document.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-shrink]');
  if (!form || form.dataset.shrunk) return;
  const input = form.querySelector('input[type=file]');
  if (!input || !input.files.length || !window.createImageBitmap || !window.DataTransfer) return;
  // 줄인 사진으로 바꿔 끼운 다음에 폼을 보낸다
  e.preventDefault();
  form.dataset.shrunk = '1';
  (async () => {
    try {
      const bag = new DataTransfer();
      for (const f of input.files) bag.items.add(await shrinkShot(f));
      input.files = bag.files;
    } catch (err) { /* 고른 그대로 올린다 */ }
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
    if (e.clipboardData && addShots(e.clipboardData.files)) e.preventDefault();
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
