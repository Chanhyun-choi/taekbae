# 택배 주문 변환

문자 백업 파일이나 문자 화면 캡처를 올리면 주문을 읽어서 대한통운 접수용 엑셀로 바꿔 주는 도구.

- 여는 곳: https://chanhyun-choi.github.io/taekbae/
- API 키와 주문 정보는 이 저장소에 없다. 쓰는 사람의 브라우저에만 저장된다.

## 파일

- `index.html` 실제로 열리는 프로그램 (아래 조각들을 합친 결과)
- `src/app.js` 동작 코드, `src/app.css` 모양, `src/index.template.html` 화면 틀
- `vendor/xlsx.full.min.js` 엑셀 파일을 만드는 공개 라이브러리 SheetJS (Apache-2.0)
- `build.py` 조각들을 `index.html`로 합치는 스크립트 (`python3 build.py`)
