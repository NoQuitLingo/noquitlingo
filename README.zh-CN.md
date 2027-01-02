<div align="center">

[English](README.md) · **简体中文** · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md) · [Español](README.es-419.md) · [Português](README.pt-BR.md) · [Русский](README.ru-RU.md)

# <img src="apps/web/public/noquitlingo-icon-bubble.svg" alt="" width="56" height="56" align="middle" /> NoQuitLingo

**沉浸于你喜欢的内容，在真实语境中习得语言**

[**下载客户端**](#选择客户端) · [自托管](#搭建自己的服务端) · [Chrome 扩展](https://noquitlingo.com/extension) · [官网](https://noquitlingo.com/)

</div>

## 产品演示

https://github.com/user-attachments/assets/c568cdc0-def6-45c3-8be7-404d5d4f50ee

从 **0:40** 开始，看看如何用 [NoQuitLingo Chrome 扩展](https://noquitlingo.com/extension)在网页和 YouTube 字幕中查词。[查看扩展安装说明](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation)。

## 安装

已有服务器地址？[直接选择客户端](#选择客户端)。

### 搭建自己的服务端

准备一台 Linux 服务器（x86-64 或 ARM64），安装好 `curl`、Docker Engine 和 Docker Compose 2.30 或更高版本。可以与其他应用共用服务器。以下两种安装方式**任选一种**即可。

#### 方式一：Docker Compose

适合自行管理反向代理或想在本机试用的用户。请使用 Docker Engine 28 或更高版本，确保映射的端口仅限本机访问。

进入一个空目录，下载 [compose.yml](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml)，启动服务器并创建管理员账号：

```bash
curl -fLo compose.yml https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml &&
  docker compose up -d --wait &&
  docker compose exec app python scripts/user_admin.py setup-admin
```

在服务器本机打开 `http://127.0.0.1:8080` 并登录。只有网关会映射端口到宿主机，默认关闭公开注册。

如需更改以下设置，在 `compose.yml` 所在目录创建 `.env` 文件：

- **更换端口**：设置 `NOQUITLINGO_PORT=8081` 即可改用 8081 端口。
- **从其他设备访问**：设置 `NOQUITLINGO_DOMAIN=learn.example.com`（替换为你的域名）。在宿主机上用 Nginx 或 Caddy 配置 HTTPS，保留 Host 请求头，将所有路径和 WebSocket 升级请求转发到 `http://127.0.0.1:8080`（或你设置的端口）。

修改 `.env` 后，再运行一次 `docker compose up -d --wait`。

#### 方式二：安装向导

如果希望由安装工具协助配置 HTTPS、备份和更新，请选择此方式。[查看 HTTPS 配置要求](deploy/self-host/README.md#guided-install-with-a-signed-release-source)。

在服务器上进入有写入权限的目录，下载安装脚本：

```bash
curl --fail --location --output noquitlingo-install.sh \
  https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/noquitlingo-install.sh
```

下载成功后，先检查 `noquitlingo-install.sh` 的内容，然后运行安装脚本并启动配置向导：

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. 按提示配置 HTTPS。如果需要指定端口，输入一个空闲端口，或直接按回车键让 NoQuitLingo 自动选择。请在防火墙中放行该端口。
2. 复制 `Server address:` 后显示的完整 HTTPS 地址。
3. 输入邮箱地址，再输入两次新密码，创建首个管理员账号。如果跳过这一步，稍后可运行 `sudo noquitlingo setup-admin`。

### 选择客户端

从 GitHub 下载时，请打开最新稳定版，在 **Assets** 中找到适合你设备的文件。

| 平台                          | 客户端                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| iPhone 或 iPad                | [TestFlight](https://testflight.apple.com/join/xwaJBgDu)（推荐） · [未签名的 `.ipa`][mobile-releases] |
| Android                       | [Google Play 测试版](#加入-android-测试) · [下载 APK][mobile-releases]                                |
| Windows（x64）                | [未签名的 Windows 安装程序（`.exe`）][desktop-releases]                                               |
| macOS（Apple 芯片）           | [磁盘映像（`.dmg`）][desktop-releases]                                                                |
| Linux（Debian/Ubuntu，amd64） | [Debian 安装包（`.deb`）][desktop-releases]                                                           |
| 浏览器                        | [直接连接服务器](#连接服务器)，无需下载                                                               |

> 安装 `.ipa` 前，请先给应用和分享扩展签名。

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

#### 加入 Android 测试

在 Android 设备上用 Chrome 打开前两个链接，并使用与 Play 商店相同的 Google 账号登录。

1. 打开 [NoQuitLingo Beta 群组](https://groups.google.com/g/noquitlingo-beta/about)，点按「加入群组」。
2. 打开[测试邀请](https://play.google.com/apps/testing/com.noquitlingo.practice)，确认成为测试员。
3. 打开 [NoQuitLingo 的 Google Play 页面](https://play.google.com/store/apps/details?id=com.noquitlingo.practice)，点按「安装」。

> 如果找不到应用，请确认 Play 商店当前使用的是同一个账号，几小时后再试。

### 连接服务器

使用完整的 HTTPS 地址，例如 `https://learn.example.com:23456`。请保留地址中的端口号（如有），末尾不要加 `/api`。

- **浏览器**：打开服务器地址，选择「登录」。
- **桌面端**：在初始设置中，将地址粘贴到「服务器地址」，选择「连接我的服务器」。
- **Android、iPhone 或 iPad**：点按「登录选项 → 自托管服务器」，粘贴地址，然后点按「保存服务器」。

使用该服务器上的账号登录。如果是自己搭建的服务器，使用刚创建的管理员邮箱和密码即可。

### 更新服务器

- **Docker Compose**：先备份数据卷，在原目录中用[最新文件](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml)替换 `compose.yml`。依次运行 `docker compose pull`、`docker compose down` 和 `docker compose up -d --wait`。不要给 `down` 加 `-v`，否则会删除数据和凭据。
- **安装向导**：如果用的是旧版安装脚本（包括 v1.0.1 和 v1.0.2），请在包含 Runtime 1.0.35 或更高版本的安装脚本发布后，[更新一次 Runtime](deploy/self-host/README.md#guided-updates)。这样，服务器就能独立检查更新，不再依赖 GitHub 的 **Latest** 标记。请运行 `sudo noquitlingo update`，不要重新运行 `install`。另请参阅[备份与回滚](deploy/self-host/README.md#rollback-backup-and-restore)。
- **源码构建**：[使用本地安装包更新](deploy/self-host/README.md#update-from-a-local-release)。

## 主要功能

- **阅读**：在 EPUB 中查词，结合上下文逐句精读。书库也支持 PDF 和漫画。
- **听力**：订阅播客，反复精听某个片段，或从上次停下的地方继续听有声书。
- **练习**：通过语音对话练习口语，用间隔复习记牢单词和句子。

## 从源码开发

按照[开发入门指南](docs/guides/developer-onboarding.md)配置本地数据库、启动 Web 应用和 API 服务，或查找其他客户端的启动命令。

有关如何反馈问题和提交拉取请求，请参阅[贡献指南](CONTRIBUTING.md)。

## 文档

- [支持上传的文件格式](docs/playbooks/content-upload.md#contract)和[内容存储位置](docs/playbooks/environment-configuration.md#content-storage-root)。
- [词典配置](docs/playbooks/dictionary-runtime.md#environment-and-runtime-profiles)和[文字识别（OCR）](docs/playbooks/content-ocr-runtime.md#provider-modes)。
- 其他指南和操作手册见[文档索引](docs/README.md)。

## 路线图

- **v1.x（当前版本）**：我们将集中解决性能问题，适配更多设备，改进移动端和桌面端的界面与交互体验。v1.x 不再新增重大功能。
- **v2.0**：计划正式推出漫画阅读和 AI 语音助手。这两项功能目前都在测试中。

## 致谢

感谢 [LINUX DO](https://linux.do/) 社区。

## 许可证

除非另有说明，NoQuitLingo 的原创源代码仅采用 GNU Affero 通用公共许可证第 3 版（`AGPL-3.0-only`）授权。详见 [`LICENSE`](LICENSE)。

如需单独的商业授权，可向著作权人咨询。第三方依赖、模型、数据、字体及其他随附资源仍受各自许可证约束，不因本仓库采用 AGPL 而改用该许可证。
