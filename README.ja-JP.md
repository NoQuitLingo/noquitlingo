<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · **日本語** · [한국어](README.ko-KR.md) · [Español](README.es-419.md) · [Português](README.pt-BR.md) · [Русский](README.ru-RU.md)

# <img src="apps/web/public/noquitlingo-icon-bubble.svg" alt="" width="56" height="56" align="middle" /> NoQuitLingo

**好きなコンテンツに浸りながら、文脈の中で言語を学ぼう**

[**ダウンロード**](#クライアントを選ぶ) · [セルフホスト](#自分のサーバーで運用する) · [Chrome 拡張機能](https://noquitlingo.com/extension) · [公式サイト](https://noquitlingo.com/)

</div>

## デモ動画（英語）

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

[NoQuitLingo の Chrome 拡張機能](https://noquitlingo.com/extension)の紹介は **0:40** からです。[GitHub でインストール手順を見る](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation)

## インストール

すでにサーバーアドレスをお持ちの方は、[クライアントの選択](#クライアントを選ぶ)に進んでください。

### 自分のサーバーで運用する

Linux サーバー（x86-64 または ARM64）に `curl`、Docker Engine、Docker Compose 2.30 以降を用意します。同じサーバーでほかのアプリを動かしていてもかまいません。次の方法から**どちらか一つ**を選んでください。

#### 方法 1：Docker Compose

ローカルで使う場合や、リバースプロキシを自分で管理する場合に適しています。公開ポートへのアクセスをホスト内に限定するため、Docker Engine 28 以降を使用してください。

空のディレクトリで次のコマンドを実行し、[compose.yml](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml) のダウンロード、サーバーの起動、管理者アカウントの作成を行います。

```bash
curl -fLo compose.yml https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml &&
  docker compose up -d --wait &&
  docker compose exec app python scripts/user_admin.py setup-admin
```

サーバー上で `http://127.0.0.1:8080` を開き、ログインします。ホストにポートを公開するのはゲートウェイだけです。一般ユーザーの新規登録はデフォルトで無効です。

必要に応じて、`compose.yml` と同じディレクトリに `.env` ファイルを作成し、次の項目を設定します。

- **ポートを変更する：** 8081 番ポートを使うには `NOQUITLINGO_PORT=8081` と設定します。
- **ほかの端末から接続する：** `NOQUITLINGO_DOMAIN=learn.example.com` のドメイン名を自分のものに置き換えます。ホスト上の Nginx または Caddy で HTTPS を設定し、Host ヘッダーを保持したまま、すべてのパスと WebSocket のアップグレード要求を `http://127.0.0.1:8080`（または変更後のポート）に転送してください。

`.env` を変更したら、もう一度 `docker compose up -d --wait` を実行します。

#### 方法 2：対話式インストーラー

HTTPS、バックアップ、更新の設定を案内に沿って進めたい場合に適しています。[HTTPS の要件を確認する](deploy/self-host/README.md#guided-install-with-a-signed-release-source)

サーバー上で書き込み可能なディレクトリに移動し、インストーラーをダウンロードします。

```bash
curl --fail --location --output noquitlingo-install.sh \
  https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/noquitlingo-install.sh
```

ダウンロードが完了したら `noquitlingo-install.sh` の内容を確認し、次のコマンドでセットアップを開始します。

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. 画面の案内に沿って HTTPS を設定します。ポートの指定を求められたら、空いているポート番号を入力するか、Enter キーを押して自動選択します。ファイアウォールでそのポートへの接続を許可してください。
2. `Server address:` に続く HTTPS アドレスを省略せずにコピーします。
3. メールアドレスと新しいパスワードを入力し、確認のためパスワードをもう一度入力すると、最初の管理者アカウントが作成されます。スキップした場合は、後で `sudo noquitlingo setup-admin` を実行してください。

### クライアントを選ぶ

GitHub からダウンロードする場合は、最新の安定版を開き、**Assets** からお使いの端末に対応するファイルを選んでください。

| プラットフォーム              | クライアント                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| iPhone または iPad            | [TestFlight](https://testflight.apple.com/join/xwaJBgDu)（推奨） · [未署名の `.ipa`][mobile-releases] |
| Android                       | [Google Play ベータ版](#android-ベータ版に参加する) · [APK をダウンロード][mobile-releases]           |
| Windows（x64）                | [未署名の Windows インストーラー（`.exe`）][desktop-releases]                                         |
| macOS（Apple シリコン）       | [ディスクイメージ（`.dmg`）][desktop-releases]                                                        |
| Linux（Debian/Ubuntu、amd64） | [Debian パッケージ（`.deb`）][desktop-releases]                                                       |
| ブラウザー                    | [サーバーに接続する](#サーバーに接続する)（ダウンロード不要）                                         |

> `.ipa` をインストールする前に、アプリ本体と共有拡張機能の両方に署名してください。

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

#### Android ベータ版に参加する

Android 端末の Chrome で最初の 2 つのリンクを開き、Play ストアと同じ Google アカウントでログインしてください。

1. [NoQuitLingo Beta グループ](https://groups.google.com/g/noquitlingo-beta/about)を開き、「グループに参加」をタップします。
2. [テストへの招待ページ](https://play.google.com/apps/testing/com.noquitlingo.practice)を開き、テスターとして参加します。
3. [Google Play の NoQuitLingo ページ](https://play.google.com/store/apps/details?id=com.noquitlingo.practice)を開き、「インストール」をタップします。

> アプリが見つからない場合は、Play ストアで同じアカウントを使っていることを確認し、数時間後にもう一度お試しください。

### サーバーに接続する

`https://learn.example.com:23456` のように、HTTPS アドレス全体を使用します。ポート番号がある場合はそのまま残し、末尾に `/api` を付けないでください。

- **ブラウザー：** アドレスを開いて「ログイン」を選択します。
- **デスクトップ：** 初回設定で「サーバーアドレス」にアドレスを貼り付け、「自分のサーバーに接続」を選択します。
- **Android、iPhone、iPad：** 「ログイン方法」→「セルフホスト型サーバー」をタップし、アドレスを貼り付けて「サーバーを保存」をタップします。

そのサーバーのアカウントでログインします。自分でサーバーをセットアップした場合は、設定時に登録した管理者のメールアドレスとパスワードを使用してください。

### サーバーを更新する

- **Docker Compose：** ボリュームをバックアップし、同じディレクトリの `compose.yml` を[最新版](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml)に置き換えます。`docker compose pull`、`docker compose down`、`docker compose up -d --wait` の順に実行します。`down` に `-v` を付けるとデータと認証情報が削除されるため、付けないでください。
- **対話式インストーラー：** 旧版のインストーラー（v1.0.1、v1.0.2 など）を使った場合は、Runtime 1.0.35 以降を含むインストーラーが公開されたら、[Runtime を一度だけ更新](deploy/self-host/README.md#guided-updates)してください。GitHub の **Latest** ラベルに頼らずにサーバーの更新を確認できるようになります。`install` ではなく `sudo noquitlingo update` を実行してください。[バックアップとロールバック](deploy/self-host/README.md#rollback-backup-and-restore)もご覧ください。
- **ソースからビルドした場合：** [ローカルでビルドしたリリースから更新する](deploy/self-host/README.md#update-from-a-local-release)

## 主な機能

- **読む：** EPUB を読みながら単語を調べたり、前後の文脈を確認しながら難しい文をじっくり読んだりできます。ライブラリには PDF やマンガも追加できます。
- **聴く：** ポッドキャストをフォローしたり、聞き取りにくい箇所を繰り返し再生したり、オーディオブックを前回の続きから聴いたりできます。
- **練習する：** 音声で会話を練習したり、間隔を空けて単語や文を復習したりできます。

## ソースコードから開発環境を構築する

ローカルデータベースの設定、Web アプリと API の起動、その他のクライアントの実行コマンドについては、[開発者向けスタートガイド](docs/guides/developer-onboarding.md)をご覧ください。

問題の報告やプルリクエストの作成方法は[コントリビューションガイド](CONTRIBUTING.md)をご覧ください。

## ドキュメント

- [アップロード可能なファイル形式](docs/playbooks/content-upload.md#contract)と[コンテンツの保存先](docs/playbooks/environment-configuration.md#content-storage-root)
- [辞書の設定](docs/playbooks/dictionary-runtime.md#environment-and-runtime-profiles)と[文字認識（OCR）](docs/playbooks/content-ocr-runtime.md#provider-modes)
- その他のガイドや運用手順は[ドキュメント一覧](docs/README.md)をご覧ください。

## ロードマップ

- **v1.x（現行バージョン）：** パフォーマンスの改善、対応機種の拡大、モバイル版とデスクトップ版の画面や操作性の改善に取り組みます。v1.x では今後、大きな機能追加は予定していません。
- **v2.0：** 現在ベータ版のマンガ閲覧機能とライブアシスタントを正式にリリースする予定です。

## 謝辞

[LINUX DO](https://linux.do/) のコミュニティに感謝します。

## ライセンス

特に記載がない限り、NoQuitLingo 独自のソースコードには GNU Affero General Public License バージョン 3.0 のみ（`AGPL-3.0-only`）が適用されます。詳しくは [`LICENSE`](LICENSE) をご覧ください。

著作権者から別途商用ライセンスを取得できる場合があります。サードパーティの依存ライブラリ、モデル、データ、フォント、その他の同梱リソースには、それぞれのライセンスが引き続き適用されます。このリポジトリの AGPL がそれらに改めて適用されることはありません。
