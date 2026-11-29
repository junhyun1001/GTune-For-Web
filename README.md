# GTune For Web

[![CI Verification](https://github.com/junhyun1001/GTune-For-Web/actions/workflows/ci.yml/badge.svg)](https://github.com/junhyun1001/GTune-For-Web/actions/workflows/ci.yml)
[![Deploy to GitHub Pages](https://github.com/junhyun1001/GTune-For-Web/actions/workflows/deploy.yml/badge.svg)](https://github.com/junhyun1001/GTune-For-Web/actions/workflows/deploy.yml)

> **한성 GK868B/GK888B/GK893B/GK898B/GK998B 호환 비공식 웹 튜너**  
> ⚠️ **한성 무접점 블루투스 5.0(BT 5.0) 모델 전용**입니다. (비블루투스 구형 모델 및 타 펌웨어 시리즈 미지원)

별도의 데스크톱 프로그램 설치 없이 브라우저의 **WebHID API**를 이용해 한성 무접점 블루투스 5.0 키보드의 키 매핑, 타건 횟수, 백라이트 상태를 조회하고 커스텀 매핑을 저장할 수 있는 웹 애플리케이션입니다.

- **웹 바로 사용하기 (GitHub Pages)**: https://junhyun1001.github.io/GTune-For-Web/

![GTune For Web 실행 화면](./docs/images/preview-keymap.jpg)

---

## ⚠️ 사용 전 필수 주의사항

1. **WIN 모드 전환 필수 (MAC 모드 인식 불가)**
   - 소프트웨어 실행 시 **MAC 모드로 변경되어 있는 경우 장치 인식 실패로 실행되지 않기 때문에**, 반드시 **WIN 모드**로 변경 후 사용해 주시기 바랍니다.
   - 전환 방법: 키보드에서 **`Fn + 왼쪽 Alt`를 3초간** 길게 눌러 LED가 1회 깜빡이면 Windows 모드로 전환됩니다.
2. **사용자(커스텀) 모드 전용**
   - **일반(표준) 모드에서는 커스텀 매핑이 작동하지 않으며, 사용자(커스텀) 모드에서만 매핑이 작동하고 저장된 설정 확인(`0xF2`)이 정상 동작합니다.**
   - 모델별 사용자 모드 전환 키 (일반 모드에서 저장한 경우에도 아래 키로 사용자 모드를 켠 뒤 `[다시 읽기]`를 누르면 반영된 키가 확인됩니다):
     - **GK868B**: `Fn + Insert`를 **2초간** 누르기
     - **GK888B**: `Fn + Delete`를 **2초간** 누르기
     - **GK893B**: `Fn + Pause(Ⓜ)`를 **한 번** 누르기
     - **GK898B**: `Fn + Ⓜ(사용자 모드)`를 **한 번** 누르기
     - **GK998B**: `Fn + Cal(Ⓜ)`를 **한 번** 누르기
3. **USB 유선 연결 필수**
   - 본 툴은 **블루투스 5.0 모델 전용**이지만, WebHID 통신 및 설정 저장은 **USB 유선 연결 상태**에서만 동작합니다.

---

## 비공식 프로젝트 및 저작권 안내

- 본 프로젝트는 **한성컴퓨터(Hansung)와 무관한 비공식 오픈소스 프로젝트**입니다.
- 공식 소프트웨어의 실행 파일, DLL, 이미지 등 어떠한 원본 저작물도 포함하고 있지 않으며, 웹 환경에서 호환 동작하도록 독자적으로 구현한 클라이언트 코드로 구성되어 있습니다.
- 키보드 플래시 메모리 쓰기 작업은 사용자 본인의 책임하에 진행해 주세요. 사용 전 `.pro 백업` 기능으로 현재 설정을 미리 저장하는 것을 권장합니다.

---

## 지원 기기 (블루투스 5.0 전용)

| 모델명 | 배열 규격 | 키 수 |
| --- | --- | --- |
| **GK868B** | 68% 미니배열 | 68키 |
| **GK888B** | 75% 미니배열 | 82키 |
| **GK893B** | 텐키리스 (TKL) | 87키 |
| **GK898B** | 풀배열 | 108키 |
| **GK998B** | 풀배열 (방수/Pro) | 108키 |

*(USB Vendor ID `0x0483`, Config UsagePage `0x008C`, Usage `0x0001` 기준)*

---

## 주요 기능

- **키보드 설정 조회 및 플래시 저장**: 펌웨어 버전(`0xF9`), 전체 키 매핑(`0xF2`) 읽기 및 변경 사항 키보드 MCU 저장(`0xF1` / `0xF0` / `0xF6`)
- **듀얼 레이어 키 매핑 편집**: 일반 입력(`TopLayer`) 및 `FN` 조합 레이어(`FnLayer`)별 단일 키, 동시 입력(Combo), 에뮬레이트(지연시간 설정), 비활성(입력 없음), 기본값 복원 지원 *(기존 매크로 슬롯 데이터 보존)*
- **시각화 모드**:
  - **키 매핑**: 현재 설정된 키 및 커스텀 변경 여부 표시
  - **타건 횟수 히트맵**: 키보드 MCU 누적 스위치 타건 카운터(`0xE3`) 시각화
  - **RGB 상태**: 개별 백라이트 RGB 상태(`0xE2`, RGB 지원 모델 한정)
- **실시간 키 테스트**: 브라우저에서 눌린 키와 확인된 키를 실시간으로 점검
- **macOS / Windows 키캡 표기 전환** 및 **`.pro` XML 프로필 백업/불러오기**
- **실시간 64B WebHID 패킷 인스펙터** 및 **오프라인 배열 미리보기**

---

## 사용 방법 및 요구 환경

### 1. 지원 브라우저
WebHID API(`navigator.hid`)를 지원하는 Chromium 계열 **데스크톱 브라우저**에서만 동작합니다.
- 지원: **Google Chrome, Microsoft Edge, Arc, Brave**
- 미지원: Safari, Firefox, 모바일 브라우저

### 2. 연결 및 매핑 적용 순서
1. 키보드를 **USB 유선 모드**로 PC/Mac에 연결합니다.
2. 키보드가 MAC 모드라면 **`Fn + 왼쪽 Alt`를 3초간** 눌러 **WIN 모드**로 전환합니다.
3. 웹 페이지 상단의 **USB 키보드 연결 (WebHID)** 버튼을 눌러 키보드를 선택합니다.
4. 키 매핑을 수정한 뒤 **키보드에 저장** 버튼을 눌러 MCU 플래시에 기록합니다.
5. 키보드가 **사용자(커스텀) 모드**(모델별 전환 키로 LED 점등)인지 확인한 뒤 사용합니다. *(일반 모드에서는 작동하지 않습니다.)*

---

## 로컬 실행 및 빌드

```bash
# 의존성 설치
npm install

# 개발 서버 실행 (http://localhost:5173)
npm run dev

# 타입 체크
npm run typecheck

# 프로덕션 빌드 (dist/)
npm run build

# 빌드 결과 미리보기
npm run preview
```

---

## 기술 스택 & 라이선스

- **Frontend**: React 18, TypeScript, Vite
- **Hardware I/O**: Browser WebHID API (`@types/w3c-web-hid`)
- **License**: [MIT License](./LICENSE)
