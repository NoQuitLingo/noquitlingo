<div align="center">

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md) · [Español](README.es-419.md) · [Português](README.pt-BR.md) · [Русский](README.ru-RU.md)

# <img src="apps/web/public/noquitlingo-icon-bubble.svg" alt="" width="56" height="56" align="middle" /> NoQuitLingo

**Immerse yourself in what you love. Learn languages in context**

[**Download**](#choose-a-client) · [Self-host](#run-your-own-server) · [Chrome extension](https://noquitlingo.com/extension) · [Website](https://noquitlingo.com/)

</div>

## Demo

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

The [NoQuitLingo Chrome extension](https://noquitlingo.com/extension) walkthrough starts at **0:40**. [Install the extension from GitHub](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation).

## Installation

Already have a server address? [Choose a client](#choose-a-client).

### Run your own server

Use a Linux server (x86-64 or ARM64) with `curl`, Docker Engine, and Docker Compose 2.30 or newer. Other apps can run on the same server. **Choose one** of the following methods.

#### Option 1: Docker Compose

Choose this for local use or if you manage your own reverse proxy. Docker Engine 28 or newer keeps the published port private to the host.

In an empty directory, download [compose.yml](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml), start the server, and create your admin account:

```bash
curl -fLo compose.yml https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml &&
  docker compose up -d --wait &&
  docker compose exec app python scripts/user_admin.py setup-admin
```

Open `http://127.0.0.1:8080` on the server and sign in. Only the gateway publishes a port. Public registration is off by default.

Optional settings go in a `.env` file next to `compose.yml`:

- **Change the port:** Set `NOQUITLINGO_PORT=8081` to use port 8081 instead.
- **Connect from other devices:** Set `NOQUITLINGO_DOMAIN=learn.example.com` using your own domain. Configure Nginx or Caddy on the host to serve HTTPS, preserve the Host header, and forward all paths and WebSocket upgrades to `http://127.0.0.1:8080` (or your chosen port).

Run `docker compose up -d --wait` again after changing `.env`.

#### Option 2: Guided installer

Use this if you want help setting up HTTPS, backups, and updates. [Check the HTTPS requirements](deploy/self-host/README.md#guided-install-with-a-signed-release-source).

On the server, switch to a writable directory and download the installer:

```bash
curl --fail --location --output noquitlingo-install.sh \
  https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/noquitlingo-install.sh
```

After the download succeeds, review `noquitlingo-install.sh`. Then run the installer and start guided setup:

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. Follow the HTTPS prompts. If asked for a port, enter a free one or press Enter to let NoQuitLingo choose. Allow that port through your firewall.
2. When you see `Server address:`, copy the full HTTPS address.
3. To create the first admin account, enter your email and type a new password twice. If you skip this step, run `sudo noquitlingo setup-admin` later.

### Choose a client

For GitHub downloads, open the latest stable release and find the file for your device under **Assets**.

| Platform                     | Client                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| iPhone or iPad               | [TestFlight](https://testflight.apple.com/join/xwaJBgDu) (Recommended) · [Unsigned `.ipa`][mobile-releases] |
| Android                      | [Google Play Beta](#join-the-android-beta) · [Download APK][mobile-releases]                                |
| Windows (x64)                | [Unsigned Windows installer (`.exe`)][desktop-releases]                                                     |
| macOS (Apple silicon)        | [Disk image (`.dmg`)][desktop-releases]                                                                     |
| Linux (Debian/Ubuntu, amd64) | [Debian package (`.deb`)][desktop-releases]                                                                 |
| Browser                      | [Connect to your server](#connect-to-your-server) — no download needed                                      |

> Before installing the `.ipa`, sign both the app and its Share extension.

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

#### Join the Android beta

On your Android device, open the first two links in Chrome. Sign in to Google with the same account you use in the Play Store.

1. Open the [NoQuitLingo Beta group](https://groups.google.com/g/noquitlingo-beta/about) and tap **Join group**.
2. Open the [test invitation](https://play.google.com/apps/testing/com.noquitlingo.practice) and tap **Become a tester**.
3. Open [NoQuitLingo on Google Play](https://play.google.com/store/apps/details?id=com.noquitlingo.practice) and tap **Install**.

> If you can’t find the app, check the active account in the Play Store and try again in a few hours.

### Connect to your server

Use the full HTTPS address, for example `https://learn.example.com:23456`. Keep the port if shown and don't add `/api`.

- **Browser:** Open the address and select **Sign in**.
- **Desktop:** During setup, paste the address into **Server address** and select **Connect to my server**.
- **Android, iPhone, or iPad:** Tap **Sign-in options → Self-hosted server**, paste the address, and tap **Save server**.

Sign in with your account on that server. If you just installed the server, use the admin email and password from setup.

### Update your server

- **Docker Compose:** Back up your volumes, then replace `compose.yml` with the [latest file](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml) in the same directory. Run `docker compose pull`, `docker compose down`, then `docker compose up -d --wait`. Never add `-v` to `down`: it deletes your data and credentials.
- **Guided installer:** If you used an older installer (including v1.0.1 or v1.0.2), [refresh the Runtime once](deploy/self-host/README.md#guided-updates) when an installer with Runtime 1.0.35 or later becomes available. The server can then find updates without relying on GitHub’s **Latest** label. Run `sudo noquitlingo update`, not `install`. See [backups and rollback](deploy/self-host/README.md#rollback-backup-and-restore).
- **Source build:** [Update from a local release](deploy/self-host/README.md#update-from-a-local-release).

## What you can do

- **Read:** Look up a word in an EPUB or study a difficult sentence in context. Your library can also hold PDFs and comics.
- **Listen:** Follow a podcast, replay a passage for listening practice, or resume an audiobook where you left off.
- **Practice:** Have a voice conversation or revisit words and sentences in spaced review.

## Develop from Source

Follow [Developer onboarding](docs/guides/developer-onboarding.md) to set up a local database, start the web app and API, or find commands for the other clients.

See the [Contributing guide](CONTRIBUTING.md) for how to report issues and open pull requests.

## Documentation

- [File formats you can upload](docs/playbooks/content-upload.md#contract) and [where content is stored](docs/playbooks/environment-configuration.md#content-storage-root).
- [Dictionary setup](docs/playbooks/dictionary-runtime.md#environment-and-runtime-profiles) and [text recognition (OCR)](docs/playbooks/content-ocr-runtime.md#provider-modes).
- [Documentation index](docs/README.md) for the remaining guides and playbooks.

## Roadmap

- **v1.x (current):** We’re fixing performance issues, adding support for more devices, and making the interface easier to use on mobile and desktop. No major new features are planned for v1.x.
- **v2.0:** We plan to bring Comics and Live Assistant out of beta.

## Acknowledgments

Thanks to the [LINUX DO](https://linux.do/) community.

## License

Unless otherwise noted, NoQuitLingo's original source code is licensed under
the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See
[`LICENSE`](LICENSE).

A separate commercial license may be available from the copyright holder.
Third-party dependencies, models, data, fonts, and other bundled resources
remain subject to their own licenses and are not relicensed by this
repository's AGPL license.
