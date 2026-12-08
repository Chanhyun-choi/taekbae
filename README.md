# 택배 주문 변환

문자 백업 파일이나 문자 화면 캡처를 올리면 주문을 읽어서 대한통운 접수용 엑셀로 바꿔 주는 도구.

- 여는 곳: https://chanhyun-choi.github.io/taekbae/
- API 키와 주문 정보는 이 저장소에 없다. 쓰는 사람의 브라우저에만 저장된다.

## 파일

- `index.html` 실제로 열리는 프로그램 (아래 조각들을 합친 결과)
- `src/app.js` 동작 코드, `src/app.css` 모양, `src/index.template.html` 화면 틀
- `vendor/xlsx.full.min.js` 엑셀 파일을 만드는 공개 라이브러리 SheetJS (Apache-2.0)
- `build.py` 조각들을 `index.html`로 합치는 스크립트 (`python3 build.py`)
- `version.json` 지금 올라가 있는 버전. `build.py`가 같이 만든다. 화면은 열릴 때 이 파일을 보고, 예전에 받아 둔 화면이면 알아서 새 화면을 받아 온다

## 관리 설정 (config.json)

프로그램이 열릴 때마다 이 파일을 읽어서 모든 기기에 똑같이 적용한다. 고치고 10분쯤 지나면 반영된다.

- `model` 읽는 모델. `claude-sonnet-5-5`(더 꼼꼼함) 또는 `claude-haiku-5-5`(빠르고 저렴함)
- `products` 품목 표기 목록. 한 줄에 하나씩 따옴표로 감싸 적는다. 예: `["배오징어 800g 1개는 '배오징어 800-1'로 적는다"]`

API 키는 이 파일에 넣지 않는다. 공개 저장소라 누구나 볼 수 있다.
