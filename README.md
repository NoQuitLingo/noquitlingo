# NoQuitLingo

English · [简体中文](README.zh-CN.md)

NoQuitLingo helps you learn English with your own books, podcasts, and audiobooks. Look up words as you read, study sentences in context, and review what you've learned.

## Demo

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

The [NoQuitLingo Chrome extension](https://noquitlingo.com/extension) walkthrough starts at **0:40**. [Install the extension from GitHub](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation).

## Installation

Already have a server address? [Choose a client](#choose-a-client).

### Run your own server

Use a clean Linux server (x86-64 or ARM64) with `curl`, Docker Engine, and Docker Compose 2.30 or newer. [Check the HTTPS requirements](deploy/self-host/README.md#guided-install-with-a-signed-release-source).

On the server, switch to a writable directory and download the installer:

```bash
curl --fail --output noquitlingo-install.sh \
  https://raw.githubusercontent.com/NoQuitLingo/noquitlingo/refs/heads/self-host-downloads/install.sh
```

After the download succeeds, review `noquitlingo-install.sh`. Then run the installer and start guided setup:

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. Follow the HTTPS prompts. If asked for a port, enter a free one or press Enter to let NoQuitLingo choose. Allow that port through your firewall.
2. When you see `Server address:`, copy the full HTTPS address.
3. To create the first admin account, enter your email and type a new password twice. If you skip this step, run `sudo noquitlingo setup-admin` later.

### Choose a client

Follow the link for your device, open the latest stable release on GitHub, and download the file listed below under **Assets**.

| Platform                     | Client                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| Browser                      | [Connect to your server](#connect-to-your-server) — no download needed                      |
| Windows (x64)                | [Unsigned Windows installer (`.exe`)][desktop-releases]                                     |
| macOS (Apple silicon)        | [Disk image (`.dmg`)][desktop-releases]                                                     |
| Linux (Debian/Ubuntu, amd64) | [Debian package (`.deb`)][desktop-releases]                                                 |
| Android                      | [Android app (`.apk`)][mobile-releases]                                                     |
| iPhone or iPad               | [Unsigned `.ipa`][mobile-releases] — sign the app and its Share extension before installing |

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

### Connect to your server

Use the full HTTPS address, for example `https://learn.example.com:23456`. Keep the port if shown and don't add `/api`.

- **Browser:** Open the address and select **Sign in**.
- **Desktop:** During setup, paste the address into **Server address** and select **Connect to my server**.
- **Android, iPhone, or iPad:** Tap **Sign-in options → Self-hosted server**, paste the address, and tap **Save server**.

Sign in with your account on that server. If you just installed the server, use the admin email and password from setup.

### Update your server

If you used the installer above, run `sudo noquitlingo update` on the server. For source builds, [update from a local release](deploy/self-host/README.md#update-from-a-local-release). See also [backups and rollback](deploy/self-host/README.md#rollback-backup-and-restore).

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

## License

Unless otherwise noted, NoQuitLingo's original source code is licensed under
the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See
[`LICENSE`](LICENSE).

A separate commercial license may be available from the copyright holder.
Third-party dependencies, models, data, fonts, and other bundled resources
remain subject to their own licenses and are not relicensed by this
repository's AGPL license.
