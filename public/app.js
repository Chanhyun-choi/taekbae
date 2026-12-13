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
  if (!got) location.href = auto.href;
}
