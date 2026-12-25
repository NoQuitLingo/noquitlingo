# NoQuitLingo

[English](README.md) · 简体中文

用自己喜欢的书、播客和有声书学英语。在 NoQuitLingo 里，你可以边读边查词，结合上下文读懂难句，再通过间隔复习巩固学过的内容。

## 产品演示

https://github.com/user-attachments/assets/c568cdc0-def6-45c3-8be7-404d5d4f50ee

从 **0:40** 开始，看看如何用 [NoQuitLingo Chrome 扩展](https://noquitlingo.com/extension)在网页和 YouTube 字幕中查词。[查看扩展安装说明](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation)。

## 安装

### 搭建自己的服务器

在 Linux 服务器上安装 Docker Engine 和 Docker Compose（2.30 或更高版本）。详见[服务器要求与 HTTPS 配置](deploy/self-host/README.md)。

**1. 下载安装脚本。** 在服务器上进入有写入权限的目录，从 GitHub 下载[安装脚本](https://github.com/NoQuitLingo/noquitlingo/blob/self-host-downloads/install.sh)：

```bash
curl --fail --output noquitlingo-install.sh \
  https://raw.githubusercontent.com/NoQuitLingo/noquitlingo/refs/heads/self-host-downloads/install.sh
```

**2. 安装 `noquitlingo` 命令。** 下载完成后，可以先查看 `noquitlingo-install.sh` 的内容，然后在同一目录下运行：

```bash
sudo bash noquitlingo-install.sh
```

**3. 启动 NoQuitLingo。** 在同一台服务器上运行以下命令，按提示配置 HTTPS：

```bash
sudo noquitlingo install
```

如果提示输入 HTTPS 端口，请填写一个空闲端口，或直接按回车键让 `noquitlingo` 自动选择。在防火墙中放行该端口。复制 `Server address:` 后显示的完整 HTTPS 地址，包括端口号（如有）。

**4. 创建管理员账号。** 输入邮箱地址，再输入两次新密码。默认不需要验证邮箱，创建后即可登录。若要跳过这一步，在提示输入邮箱时直接按回车键，稍后再运行 `sudo noquitlingo setup-admin`。

### 连接服务器

使用服务器的 HTTPS 地址，末尾不要加 `/api`。用创建管理员账号时填写的邮箱和密码登录。

- **浏览器**：打开服务器地址，选择「登录」。
- **桌面端**：在初始设置中选择「连接我的服务器」。
- **Android 或 iPhone**：选择「登录选项 → 自托管服务器」，输入地址，然后点按「保存服务器」。

### 更新服务器

在服务器上运行 `sudo noquitlingo update`。该命令会检查是否有已签名的稳定版本，如有新版本则自动安装。

服务器指南还介绍了如何[备份与回滚](deploy/self-host/README.md#rollback-backup-and-restore)，以及如何[手动或离线安装](deploy/self-host/README.md#manual-offline-and-unattended-installs)。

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
