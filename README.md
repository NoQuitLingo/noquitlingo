# NoQuitLingo

English · [简体中文](README.zh-CN.md)

NoQuitLingo helps you learn English with your own books, podcasts, and audiobooks. Look up words as you read, study sentences in context, and review what you've learned.

## Demo

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

The [NoQuitLingo Chrome extension](https://noquitlingo.com/extension) walkthrough starts at **0:40**. [Install the extension from GitHub](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation).

## Installation

### Run your own server

The standalone installer is not publicly available. To install from source, you need a trusted Git checkout of this repository and a [clean Linux server](deploy/self-host/README.md) with Docker Engine and Docker Compose 2.30 or newer.

**1. [Build a local release](deploy/self-host/README.md#build-a-local-release).** Use PowerShell, `uv`, and Docker Buildx to build the images and release files for your server’s architecture.

**2. [Install the Runtime](deploy/self-host/README.md#install-runtime).** Copy the complete `deploy/self-host/` directory and the release you built to the server. Review the Runtime files before installing the `noquitlingo` command.

**3. [Install the local release](deploy/self-host/README.md#manual-offline-and-unattended-installs).** Prepare your configuration, then pass the release manifest, image archive, and configuration file to `noquitlingo install`. Local installs skip the HTTPS wizard, so [configure HTTPS manually](deploy/self-host/README.md#https) before connecting from other devices.

**4. Create your admin account.** Enter your email and type your new password twice. Email verification is off by default, so you can sign in immediately. To skip, press Enter at the email prompt and run `sudo noquitlingo setup-admin` later.

### Connect to your server

Use your HTTPS server address without `/api`. Sign in with the email and password you entered during setup.

- **Browser:** Open the server address and choose **Sign in**.
- **Desktop:** Choose **Connect to my server** during setup.
- **Android or iPhone:** Choose **Sign-in options → Self-hosted server**, enter the address, and tap **Save server**.

### Update your server

Build a higher version using `-PreviousManifest` with the installed release’s `release-manifest.json` instead of `-InitialBaseline`. Follow the server guide to [apply the local update](deploy/self-host/README.md#update-from-a-local-release) or [back up and roll back](deploy/self-host/README.md#rollback-backup-and-restore).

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
