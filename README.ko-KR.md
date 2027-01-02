<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · **한국어** · [Español](README.es-419.md) · [Português](README.pt-BR.md) · [Русский](README.ru-RU.md)

# <img src="apps/web/public/noquitlingo-icon-bubble.svg" alt="" width="56" height="56" align="middle" /> NoQuitLingo

**좋아하는 콘텐츠에 빠져들며 문맥 속에서 언어를 익혀 보세요**

[**다운로드**](#클라이언트-선택) · [직접 호스팅](#서버-직접-운영하기) · [Chrome 확장 프로그램](https://noquitlingo.com/extension) · [공식 사이트](https://noquitlingo.com/)

</div>

## 소개 영상(영어)

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

[NoQuitLingo Chrome 확장 프로그램](https://noquitlingo.com/extension) 사용법은 **0:40**부터 나옵니다. [GitHub에서 확장 프로그램 설치 방법 보기](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation)

## 설치

이미 서버 주소가 있나요? [클라이언트 선택](#클라이언트-선택)으로 바로 이동하세요.

### 서버 직접 운영하기

Linux 서버(x86-64 또는 ARM64)에 `curl`, Docker Engine, Docker Compose 2.30 이상을 설치하세요. 같은 서버에서 다른 앱을 함께 실행해도 됩니다. 다음 두 방법 중 **하나만** 선택하세요.

#### 방법 1: Docker Compose

로컬에서 사용하거나 리버스 프록시를 직접 관리할 때 적합합니다. 호스트에서만 포트에 접근할 수 있도록 Docker Engine 28 이상을 사용하세요.

빈 디렉터리에서 다음 명령을 실행해 [compose.yml](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml)을 다운로드하고 서버를 시작한 다음 관리자 계정을 만드세요.

```bash
curl -fLo compose.yml https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml &&
  docker compose up -d --wait &&
  docker compose exec app python scripts/user_admin.py setup-admin
```

서버에서 `http://127.0.0.1:8080`을 열고 로그인하세요. 게이트웨이 포트만 호스트에 연결되며, 기본적으로 일반 사용자의 회원 가입은 비활성화되어 있습니다.

필요한 경우 `compose.yml`과 같은 디렉터리에 `.env` 파일을 만들고 다음 항목을 설정하세요.

- **포트 변경:** `NOQUITLINGO_PORT=8081`로 설정하면 8081번 포트를 사용합니다.
- **다른 기기에서 접속:** `NOQUITLINGO_DOMAIN=learn.example.com`에서 예시 도메인을 사용할 도메인으로 바꾸세요. 호스트의 Nginx 또는 Caddy에서 HTTPS를 설정하고, Host 헤더를 유지한 채 모든 경로의 요청과 WebSocket 업그레이드 요청을 `http://127.0.0.1:8080`(또는 직접 지정한 포트)으로 전달하세요.

`.env`를 수정한 후 `docker compose up -d --wait`를 다시 실행하세요.

#### 방법 2: 설치 마법사

안내에 따라 HTTPS, 백업, 업데이트를 설정하려면 이 방법을 선택하세요. [HTTPS 요구 사항 확인](deploy/self-host/README.md#guided-install-with-a-signed-release-source)

서버에서 쓰기 권한이 있는 디렉터리로 이동한 후 설치 스크립트를 다운로드하세요.

```bash
curl --fail --location --output noquitlingo-install.sh \
  https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/noquitlingo-install.sh
```

다운로드가 완료되면 `noquitlingo-install.sh`의 내용을 확인한 후 다음 명령으로 설치 마법사를 시작하세요.

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. 안내에 따라 HTTPS를 설정하세요. 포트를 지정하라는 메시지가 나오면 사용하지 않는 포트 번호를 입력하거나 Enter 키를 눌러 자동으로 선택하세요. 방화벽에서 해당 포트를 허용하세요.
2. `Server address:` 뒤에 표시된 HTTPS 주소 전체를 복사하세요.
3. 이메일 주소를 입력하고 새 비밀번호를 두 번 입력해 첫 번째 관리자 계정을 만드세요. 이 단계를 건너뛰었다면 나중에 `sudo noquitlingo setup-admin`을 실행하세요.

### 클라이언트 선택

GitHub에서 다운로드할 때는 최신 안정 버전을 열고 **Assets**에서 기기에 맞는 파일을 선택하세요.

| 플랫폼                      | 클라이언트                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------- |
| iPhone 또는 iPad            | [TestFlight](https://testflight.apple.com/join/xwaJBgDu)(권장) · [서명되지 않은 `.ipa`][mobile-releases] |
| Android                     | [Google Play 베타](#android-베타-테스트-참여) · [APK 다운로드][mobile-releases]                          |
| Windows(x64)                | [서명되지 않은 Windows 설치 파일(`.exe`)][desktop-releases]                                              |
| macOS(Apple Silicon)        | [디스크 이미지(`.dmg`)][desktop-releases]                                                                |
| Linux(Debian/Ubuntu, amd64) | [Debian 패키지(`.deb`)][desktop-releases]                                                                |
| 브라우저                    | [서버에 바로 연결](#서버에-연결하기) — 다운로드 필요 없음                                                |

> `.ipa` 파일을 설치하기 전에 앱과 공유 확장 프로그램에 모두 서명하세요.

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

#### Android 베타 테스트 참여

Android 기기에서 처음 두 링크는 Chrome으로 열고 Play 스토어에서 사용하는 Google 계정으로 로그인하세요.

1. [NoQuitLingo Beta 그룹](https://groups.google.com/g/noquitlingo-beta/about)을 열고 **그룹 가입**을 누르세요.
2. [테스트 초대 페이지](https://play.google.com/apps/testing/com.noquitlingo.practice)를 열고 테스터로 참여하세요.
3. [Google Play의 NoQuitLingo 페이지](https://play.google.com/store/apps/details?id=com.noquitlingo.practice)를 열고 **설치**를 누르세요.

> 앱을 찾을 수 없다면 Play 스토어에서 같은 계정을 사용 중인지 확인하고 몇 시간 후에 다시 시도하세요.

### 서버에 연결하기

`https://learn.example.com:23456`과 같이 HTTPS 주소 전체를 사용하세요. 포트 번호가 표시되면 그대로 두고 끝에 `/api`를 추가하지 마세요.

- **브라우저:** 서버 주소를 열고 **로그인**을 선택하세요.
- **데스크톱:** 초기 설정에서 **서버 주소**에 주소를 붙여 넣고 **내 서버에 연결**을 선택하세요.
- **Android, iPhone 또는 iPad:** **로그인 옵션 → 자체 호스팅 서버**를 누르고 주소를 붙여 넣은 다음 **서버 저장**을 누르세요.

해당 서버의 계정으로 로그인하세요. 서버를 직접 설치했다면 설정할 때 등록한 관리자 이메일 주소와 비밀번호를 사용하세요.

### 서버 업데이트

- **Docker Compose:** 볼륨을 백업한 후 기존 디렉터리의 `compose.yml`을 [최신 파일](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml)로 교체하세요. `docker compose pull`, `docker compose down`, `docker compose up -d --wait`를 순서대로 실행하세요. `down`에 `-v`를 붙이면 데이터와 인증 정보가 삭제되므로 절대 사용하지 마세요.
- **설치 마법사:** v1.0.1, v1.0.2 등 이전 버전의 설치 프로그램을 사용한 경우, Runtime 1.0.35 이상이 포함된 새 설치 프로그램이 나오면 [Runtime을 한 번만 업데이트하세요](deploy/self-host/README.md#guided-updates). 그러면 GitHub의 **Latest** 표시와 관계없이 서버 업데이트를 확인할 수 있습니다. `install` 대신 `sudo noquitlingo update`를 실행하세요. [백업 및 롤백](deploy/self-host/README.md#rollback-backup-and-restore)도 참고하세요.
- **소스에서 빌드한 경우:** [로컬 릴리스로 업데이트하기](deploy/self-host/README.md#update-from-a-local-release)

## 주요 기능

- **읽기:** EPUB을 읽으면서 단어의 뜻을 찾아보고 어려운 문장은 앞뒤 문맥과 함께 공부하세요. 서재에 PDF와 만화도 추가할 수 있습니다.
- **듣기:** 팟캐스트를 구독하고, 잘 들리지 않는 구간을 반복해서 듣거나, 오디오북을 마지막으로 들었던 지점부터 이어 들으세요.
- **연습:** 음성으로 대화를 나누거나 간격을 두고 단어와 문장을 복습하세요.

## 소스 코드로 개발 환경 구성하기

[개발자 시작 가이드](docs/guides/developer-onboarding.md)에서 로컬 데이터베이스 설정 방법, 웹 앱과 API 실행 방법, 다른 클라이언트의 실행 명령을 확인할 수 있습니다.

문제를 제보하거나 풀 리퀘스트를 작성하는 방법은 [기여 가이드](CONTRIBUTING.md)를 참고하세요.

## 문서

- [업로드 가능한 파일 형식](docs/playbooks/content-upload.md#contract)과 [콘텐츠 저장 위치](docs/playbooks/environment-configuration.md#content-storage-root)
- [사전 설정](docs/playbooks/dictionary-runtime.md#environment-and-runtime-profiles)과 [문자 인식(OCR)](docs/playbooks/content-ocr-runtime.md#provider-modes)
- 그 밖의 가이드와 운영 절차는 [문서 목록](docs/README.md)에서 확인하세요.

## 로드맵

- **v1.x(현재 버전):** 성능 문제를 해결하고 지원 기기를 늘리며 모바일 앱과 데스크톱 앱의 화면 구성과 사용성을 개선합니다. v1.x에서는 더 이상 대규모 기능을 추가할 계획이 없습니다.
- **v2.0:** 현재 베타 버전인 만화 읽기 기능과 실시간 어시스턴트를 정식으로 출시할 예정입니다.

## 감사의 말

[LINUX DO](https://linux.do/) 커뮤니티에 감사드립니다.

## 라이선스

별도 명시가 없는 한 NoQuitLingo가 자체 작성한 소스 코드에는 GNU Affero General Public License 버전 3.0만 적용됩니다(`AGPL-3.0-only`). 자세한 내용은 [`LICENSE`](LICENSE)를 참고하세요.

저작권자로부터 별도의 상용 라이선스를 받을 수 있습니다. 함께 배포되는 제3자의 의존성 패키지, 모델, 데이터, 글꼴 및 기타 리소스에는 각각의 라이선스가 계속 적용되며, 이 저장소의 AGPL로 라이선스가 변경되지 않습니다.
