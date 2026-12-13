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
