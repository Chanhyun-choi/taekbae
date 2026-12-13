# taekbae

문자로 택배 주문을 받는 작은 가게를 위한 프로그램의 새 판이다. 가게의 주문 번호로 온 문자를 서버가 받아 쌓고, 사장이 하루 한 번 마감할 때 확인한 뒤 대한통운 접수용 엑셀을 받는다. 만드는 중이고, 계획과 상태는 `CLAUDE.md`에 있다.

지금 쓰이고 있는 판은 `gh-pages` 가지에 있고 이 가지와 따로 돈다.

## 시험

Node 22 이상이 필요하다.

```bash
npm test
```

시험 문자 묶음(`tests/cases`)을 가짜 AI 답으로 돌려, 주문이 빠지거나 두 번 나가지 않는지 본다. 키도 설치도 필요 없다. 시험 자료의 손님, 전화번호, 주소는 전부 지어낸 것이다.

```bash
npm install
```

설치한 뒤에 `npm test`를 돌리면 서버 시험(`tests/worker`)도 같이 돈다. 로컬 DB를 띄워 문자 받기, 로그인, 문자함 화면, 예약 실행을 본다. 진짜 Cloudflare와 통신 업체에는 닿지 않는다.

```bash
npm run grade
```

같은 문자 묶음을 진짜 AI에게 읽혀 채점한다. 기본으로 세 번 돌리고, 세 번 다 통과해야 끝 기준 통과다. 환경 값 `ANTHROPIC_API_KEY`가 있어야 하고 돈이 든다. 옵션은 `tools/grade.js` 맨 위에 적혀 있다.

## 서버

Cloudflare Workers 하나가 문자 받기(웹훅), 화면, 예약 실행을 맡는다. DB는 D1, 사진은 R2다. 코드는 `src/worker`, 설정은 `wrangler.jsonc`에 있다. 비밀 값은 저장소에 없고 Cloudflare의 Worker 설정에 넣는다. 배포 순서는 `CLAUDE.md`에 있다.
