# NoQuitLingo

[English](README.md) · 简体中文

用自己喜欢的书、播客和有声书学英语。在 NoQuitLingo 里，你可以边读边查词，结合上下文读懂难句，再通过间隔复习巩固学过的内容。

## 产品演示

https://github.com/user-attachments/assets/c568cdc0-def6-45c3-8be7-404d5d4f50ee

从 **0:40** 开始，看看如何用 [NoQuitLingo Chrome 扩展](https://noquitlingo.com/extension)在网页和 YouTube 字幕中查词。[查看扩展安装说明](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation)。

## 安装

已有服务器地址？[直接选择客户端](#选择客户端)。

### 搭建自己的服务器

准备一台全新的 Linux 服务器（x86-64 或 ARM64），安装好 `curl`、Docker Engine 和 Docker Compose 2.30 或更高版本。[查看 HTTPS 配置要求](deploy/self-host/README.md#guided-install-with-a-signed-release-source)。

在服务器上进入有写入权限的目录，下载安装脚本：

```bash
curl --fail --output noquitlingo-install.sh \
  https://raw.githubusercontent.com/NoQuitLingo/noquitlingo/refs/heads/self-host-downloads/install.sh
```

下载成功后，先检查 `noquitlingo-install.sh` 的内容，然后运行安装脚本并启动配置向导：

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. 按提示配置 HTTPS。如果需要指定端口，输入一个空闲端口，或直接按回车键让 NoQuitLingo 自动选择。请在防火墙中放行该端口。
2. 复制 `Server address:` 后显示的完整 HTTPS 地址。
3. 输入邮箱地址，再输入两次新密码，创建首个管理员账号。如果跳过这一步，稍后可运行 `sudo noquitlingo setup-admin`。

### 选择客户端

点击设备对应的链接，在 GitHub 上打开最新稳定版，然后在 **Assets** 中下载表中所列的文件。

| 平台                          | 客户端                                                               |
| ----------------------------- | -------------------------------------------------------------------- |
| 浏览器                        | [直接连接服务器](#连接服务器)，无需下载                              |
| Windows（x64）                | [未签名的 Windows 安装程序（`.exe`）][desktop-releases]              |
| macOS（Apple 芯片）           | [磁盘映像（`.dmg`）][desktop-releases]                               |
| Linux（Debian/Ubuntu，amd64） | [Debian 安装包（`.deb`）][desktop-releases]                          |
| Android                       | [Android 安装包（`.apk`）][mobile-releases]                          |
| iPhone 或 iPad                | [未签名的 `.ipa`][mobile-releases]，安装前需自行给应用和分享扩展签名 |

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

### 连接服务器

使用完整的 HTTPS 地址，例如 `https://learn.example.com:23456`。请保留地址中的端口号（如有），末尾不要加 `/api`。

- **浏览器**：打开服务器地址，选择「登录」。
- **桌面端**：在初始设置中，将地址粘贴到「服务器地址」，选择「连接我的服务器」。
- **Android、iPhone 或 iPad**：点按「登录选项 → 自托管服务器」，粘贴地址，然后点按「保存服务器」。

使用该服务器上的账号登录。如果是自己搭建的服务器，使用刚创建的管理员邮箱和密码即可。

### 更新服务器

如果使用上面的安装脚本，请在服务器上运行 `sudo noquitlingo update`。如果从源码构建，请[使用本地安装包更新](deploy/self-host/README.md#update-from-a-local-release)。另请参阅[备份与回滚](deploy/self-host/README.md#rollback-backup-and-restore)。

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

## 许可证

除非另有说明，NoQuitLingo 的原创源代码仅采用 GNU Affero 通用公共许可证第 3 版（`AGPL-3.0-only`）授权。详见 [`LICENSE`](LICENSE)。

如需单独的商业授权，可向著作权人咨询。第三方依赖、模型、数据、字体及其他随附资源仍受各自许可证约束，不因本仓库采用 AGPL 而改用该许可证。
