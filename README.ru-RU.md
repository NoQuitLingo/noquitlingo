<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md) · [Español](README.es-419.md) · [Português](README.pt-BR.md) · **Русский**

# <img src="apps/web/public/noquitlingo-icon-bubble.svg" alt="" width="56" height="56" align="middle" /> NoQuitLingo

**Погрузитесь в то, что любите. Учите языки в контексте**

[**Скачать**](#выбор-клиента) · [Свой сервер](#установка-на-свой-сервер) · [Расширение для Chrome](https://noquitlingo.com/extension) · [Сайт](https://noquitlingo.com/)

</div>

## Демонстрация на английском языке

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

Обзор [расширения NoQuitLingo для Chrome](https://noquitlingo.com/extension) начинается с отметки **0:40**. [Инструкция по установке на GitHub](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation).

## Установка

У вас уже есть адрес сервера? [Перейдите к выбору клиента](#выбор-клиента).

### Установка на свой сервер

Вам понадобится сервер под управлением Linux (x86-64 или ARM64) с установленными `curl`, Docker Engine и Docker Compose версии 2.30 или новее. На этом же сервере могут работать и другие приложения. **Выберите один** из двух способов установки.

#### Способ 1. Docker Compose

Этот способ подойдёт, если вы хотите запустить NoQuitLingo локально или самостоятельно настраиваете обратный прокси-сервер. Используйте Docker Engine версии 28 или новее, чтобы опубликованный порт был доступен только с самого сервера.

В пустом каталоге выполните следующие команды, чтобы скачать [compose.yml](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.3/compose.yml), запустить сервер и создать учётную запись администратора:

```bash
curl -fLo compose.yml https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.3/compose.yml &&
  docker compose up -d --wait &&
  docker compose exec app python scripts/user_admin.py setup-admin
```

На самом сервере откройте `http://127.0.0.1:8080` и войдите в систему. Только шлюз публикует порт на хосте. По умолчанию открытая регистрация отключена.

При необходимости создайте файл `.env` рядом с `compose.yml` и укажите в нём нужные параметры:

- **Изменить порт:** Чтобы использовать порт 8081, добавьте строку `NOQUITLINGO_PORT=8081`.
- **Подключаться с других устройств:** Добавьте строку `NOQUITLINGO_DOMAIN=learn.example.com`, заменив домен в примере на свой. Настройте Nginx или Caddy на хосте так, чтобы он принимал HTTPS-соединения, сохранял заголовок Host и перенаправлял запросы по всем путям, включая запросы на переход к протоколу WebSocket, на `http://127.0.0.1:8080` (или на выбранный вами порт).

После изменения `.env` снова выполните `docker compose up -d --wait`.

#### Способ 2. Мастер установки

Выберите этот способ, если вам нужна помощь с настройкой HTTPS, резервного копирования и обновлений. [Проверьте требования для HTTPS](deploy/self-host/README.md#guided-install-with-a-signed-release-source).

На сервере перейдите в каталог, в который у вас есть права на запись, и скачайте установочный скрипт:

```bash
curl --fail --location --output noquitlingo-install.sh \
  https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.3/noquitlingo-install.sh
```

После загрузки проверьте содержимое файла `noquitlingo-install.sh`. Затем выполните команду, чтобы запустить скрипт и перейти к пошаговой настройке:

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. Следуйте подсказкам по настройке HTTPS. Если потребуется указать порт, введите номер свободного порта или нажмите Enter, чтобы NoQuitLingo выбрал его автоматически. Разрешите подключения к этому порту в настройках межсетевого экрана.
2. Скопируйте полный HTTPS-адрес после надписи `Server address:`.
3. Чтобы создать первую учётную запись администратора, укажите адрес электронной почты и дважды введите новый пароль. Если вы пропустили этот шаг, позже выполните `sudo noquitlingo setup-admin`.

### Выбор клиента

При скачивании с GitHub откройте последнюю стабильную версию и найдите файл для своего устройства в разделе **Assets**.

| Платформа                    | Клиент                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| iPhone или iPad              | [TestFlight](https://testflight.apple.com/join/xwaJBgDu) (рекомендуется) · [Файл `.ipa` без подписи][mobile-releases] |
| Android                      | [Бета-версия в Google Play](#бета-тестирование-на-android) · [Скачать APK][mobile-releases]                           |
| Windows (x64)                | [Установщик для Windows без цифровой подписи (`.exe`)][desktop-releases]                                              |
| macOS (Apple Silicon)        | [Образ диска (`.dmg`)][desktop-releases]                                                                              |
| Linux (Debian/Ubuntu, amd64) | [Пакет Debian (`.deb`)][desktop-releases]                                                                             |
| Браузер                      | [Подключитесь к серверу](#подключение-к-серверу) — скачивать ничего не нужно                                          |

> Перед установкой файла `.ipa` подпишите приложение и его расширение для меню «Поделиться».

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

#### Бета-тестирование на Android

На устройстве Android откройте первые две ссылки в Chrome. Войдите в тот же аккаунт Google, который используете в Google Play.

1. Откройте [группу NoQuitLingo Beta](https://groups.google.com/g/noquitlingo-beta/about) и нажмите «Вступить в группу».
2. Откройте [приглашение на тестирование](https://play.google.com/apps/testing/com.noquitlingo.practice) и подтвердите участие.
3. Откройте [страницу NoQuitLingo в Google Play](https://play.google.com/store/apps/details?id=com.noquitlingo.practice) и нажмите «Установить».

> Если приложение не найдено, проверьте, что в Google Play выбран тот же аккаунт, и повторите попытку через несколько часов.

### Подключение к серверу

Используйте полный HTTPS-адрес, например `https://learn.example.com:23456`. Если в адресе указан порт, оставьте его. Не добавляйте `/api` в конце.

- **Браузер:** Откройте адрес сервера и нажмите «Войти».
- **Приложение для компьютера:** При первом запуске вставьте адрес в поле «Адрес сервера» и нажмите «Подключиться к моему серверу».
- **Android, iPhone или iPad:** Выберите «Варианты входа» → «Собственный сервер», вставьте адрес и нажмите «Сохранить сервер».

Войдите в свою учётную запись на этом сервере. Если вы только что установили сервер, используйте адрес электронной почты и пароль администратора, которые вы указали при настройке.

### Обновление сервера

- **Docker Compose:** Сделайте резервную копию томов и замените `compose.yml` в том же каталоге на [последнюю версию файла](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.3/compose.yml). По очереди выполните `docker compose pull`, `docker compose down` и `docker compose up -d --wait`. Никогда не добавляйте параметр `-v` к команде `down`: он удалит данные и учётные сведения.
- **Мастер установки:** Если вы использовали старый установщик (например, v1.0.1 или v1.0.2), [один раз обновите Runtime](deploy/self-host/README.md#guided-updates), когда станет доступен установщик с Runtime 1.0.35 или новее. Тогда сервер сможет находить обновления независимо от метки **Latest** на GitHub. Выполните `sudo noquitlingo update`, а не `install`. См. также [резервное копирование и откат](deploy/self-host/README.md#rollback-backup-and-restore).
- **Сборка из исходного кода:** [Обновление с помощью локальной сборки](deploy/self-host/README.md#update-from-a-local-release).

## Возможности

- **Чтение:** Узнавайте значение слов в книгах EPUB и разбирайте сложные предложения в контексте. В библиотеку также можно добавлять PDF-файлы и комиксы.
- **Аудирование:** Подписывайтесь на подкасты, повторно прослушивайте сложные фрагменты или продолжайте слушать аудиокнигу с места, на котором остановились.
- **Практика:** Тренируйте разговорную речь в голосовом чате или повторяйте слова и предложения через определённые интервалы.

## Разработка из исходного кода

В [руководстве для разработчиков](docs/guides/developer-onboarding.md) описано, как настроить локальную базу данных, запустить веб-приложение и API. Там же приведены команды для запуска других клиентов.

О том, как сообщить о проблеме или создать pull request, читайте в [руководстве для участников проекта](CONTRIBUTING.md).

## Документация

- [Поддерживаемые форматы файлов](docs/playbooks/content-upload.md#contract) и [место хранения материалов](docs/playbooks/environment-configuration.md#content-storage-root).
- [Настройка словарей](docs/playbooks/dictionary-runtime.md#environment-and-runtime-profiles) и [распознавание текста (OCR)](docs/playbooks/content-ocr-runtime.md#provider-modes).
- [Указатель документации](docs/README.md) со всеми остальными руководствами и инструкциями.

## Благодарности

Спасибо сообществу [LINUX DO](https://linux.do/).

## Лицензия

Если не указано иное, оригинальный исходный код NoQuitLingo распространяется на условиях GNU Affero General Public License исключительно версии 3.0 (`AGPL-3.0-only`). См. файл [`LICENSE`](LICENSE).

Правообладатель может предоставить отдельную коммерческую лицензию. На сторонние зависимости, модели, данные, шрифты и другие ресурсы, входящие в поставку, по-прежнему распространяются их собственные лицензии. Лицензия AGPL этого репозитория их не заменяет.
