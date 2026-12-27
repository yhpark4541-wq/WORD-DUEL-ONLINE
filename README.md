# WORD DUEL ONLINE

## 포함 파일
- `server.js`: 온라인 방, 실시간 턴, 타이머, 단어 검증
- `public/index.html`: 게임 화면
- `.env.example`: 우리말샘 API 키 설정 예시

## 1. 우리말샘 인증키
우리말샘 Open API는 인증키가 필요합니다.
https://opendict.korean.go.kr/service/openApiInfo 에서 신청 후 발급받으세요.

## 2. 로컬 실행
Node.js 설치 후 프로젝트 폴더에서 터미널을 열고:

```bash
npm install
```

`.env.example`을 복사해 `.env`로 이름을 바꾸고 인증키를 입력합니다.

```env
PORT=3000
URIMALSAM_API_KEY=발급받은_인증키
```

실행:

```bash
npm start
```

브라우저에서 `http://localhost:3000` 접속.

## 3. Render 배포
GitHub에 이 폴더의 파일을 올린 뒤 Render에서 New Web Service로 저장소를 연결합니다.
- Build Command: `npm install`
- Start Command: `npm start`

Render의 Environment 탭에 다음 환경변수를 추가합니다.
- `URIMALSAM_API_KEY`: 발급받은 우리말샘 인증키

## 참고
현재 버전은 방 생성/방 코드 참가 기반 온라인 1대1 MVP입니다. 서버 메모리에 방 상태를 저장하므로 서버 재시작 시 진행 중인 방은 초기화됩니다. 사전 확인은 서버가 우리말샘 공식 API에 요청합니다. 첫 단어의 한방 여부는 마지막 글자로 시작하는 다른 표제어가 검색되는지 확인합니다.
