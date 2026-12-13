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
