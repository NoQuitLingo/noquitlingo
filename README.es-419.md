<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md) · **Español** · [Português](README.pt-BR.md) · [Русский](README.ru-RU.md)

# <img src="apps/web/public/noquitlingo-icon-bubble.svg" alt="" width="56" height="56" align="middle" /> NoQuitLingo

**Sumérgete en lo que te apasiona. Aprende idiomas en contexto**

[**Descargar**](#elige-un-cliente) · [Usar tu propio servidor](#instala-noquitlingo-en-tu-servidor) · [Extensión de Chrome](https://noquitlingo.com/extension) · [Sitio web](https://noquitlingo.com/)

</div>

## Demostración en inglés

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

La demostración de la [extensión de NoQuitLingo para Chrome](https://noquitlingo.com/extension) empieza en el minuto **0:40**. [Consulta las instrucciones de instalación en GitHub](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation).

## Instalación

¿Ya tienes la dirección de un servidor? [Elige un cliente](#elige-un-cliente).

### Instala NoQuitLingo en tu servidor

Necesitas un servidor Linux (x86-64 o ARM64) con `curl`, Docker Engine y Docker Compose 2.30 o una versión posterior. Puedes ejecutar otras aplicaciones en el mismo servidor. **Elige uno** de los siguientes métodos.

#### Opción 1: Docker Compose

Elige esta opción si vas a usar NoQuitLingo de forma local o si administras tu propio proxy inverso. Usa Docker Engine 28 o una versión posterior para que solo se pueda acceder al puerto publicado desde el propio servidor.

En un directorio vacío, ejecuta estos comandos para descargar [compose.yml](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml), iniciar el servidor y crear tu cuenta de administrador:

```bash
curl -fLo compose.yml https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml &&
  docker compose up -d --wait &&
  docker compose exec app python scripts/user_admin.py setup-admin
```

Abre `http://127.0.0.1:8080` en el servidor e inicia sesión. Solo la puerta de enlace publica un puerto. El registro público está desactivado de forma predeterminada.

Para cambiar la configuración, crea un archivo `.env` en el mismo directorio que `compose.yml`:

- **Cambiar el puerto:** Usa `NOQUITLINGO_PORT=8081` para cambiar al puerto 8081.
- **Conectarte desde otros dispositivos:** Agrega `NOQUITLINGO_DOMAIN=learn.example.com` y sustituye el dominio de ejemplo por el tuyo. Configura Nginx o Caddy en el servidor para que gestione HTTPS, conserve el encabezado Host y reenvíe todas las rutas y solicitudes de cambio de protocolo a WebSocket a `http://127.0.0.1:8080` (o al puerto que hayas elegido).

Después de modificar `.env`, vuelve a ejecutar `docker compose up -d --wait`.

#### Opción 2: Instalador guiado

Elige esta opción si quieres ayuda para configurar HTTPS, las copias de seguridad y las actualizaciones. [Consulta los requisitos de HTTPS](deploy/self-host/README.md#guided-install-with-a-signed-release-source).

En el servidor, entra en un directorio donde tengas permiso de escritura y descarga el instalador:

```bash
curl --fail --location --output noquitlingo-install.sh \
  https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/noquitlingo-install.sh
```

Cuando termine la descarga, revisa el contenido de `noquitlingo-install.sh`. Luego ejecuta el instalador para iniciar la configuración guiada:

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. Sigue las instrucciones para configurar HTTPS. Si se te solicita un puerto, ingresa uno que esté libre o presiona Enter para que NoQuitLingo lo elija. Permite el tráfico por ese puerto en el firewall.
2. Cuando aparezca `Server address:`, copia la dirección HTTPS completa que figura a continuación.
3. Para crear la primera cuenta de administrador, ingresa tu correo electrónico y escribe dos veces una contraseña nueva. Si omites este paso, ejecuta `sudo noquitlingo setup-admin` más adelante.

### Elige un cliente

Para descargar desde GitHub, abre la última versión estable y busca el archivo para tu dispositivo en **Assets**.

| Plataforma                   | Cliente                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| iPhone o iPad                | [TestFlight](https://testflight.apple.com/join/xwaJBgDu) (recomendado) · [Archivo `.ipa` sin firma][mobile-releases] |
| Android                      | [Beta de Google Play](#únete-a-la-beta-de-android) · [Descargar APK][mobile-releases]                                |
| Windows (x64)                | [Instalador de Windows sin firma (`.exe`)][desktop-releases]                                                         |
| macOS (Apple Silicon)        | [Imagen de disco (`.dmg`)][desktop-releases]                                                                         |
| Linux (Debian/Ubuntu, amd64) | [Paquete de Debian (`.deb`)][desktop-releases]                                                                       |
| Navegador                    | [Conéctate a tu servidor](#conéctate-a-tu-servidor) sin descargar nada                                               |

> Antes de instalar el archivo `.ipa`, firma tanto la aplicación como su extensión para compartir.

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

#### Únete a la beta de Android

En tu dispositivo Android, abre los dos primeros enlaces en Chrome e inicia sesión con la misma cuenta de Google que usas en Play Store.

1. Abre el [grupo NoQuitLingo Beta](https://groups.google.com/g/noquitlingo-beta/about) y toca **Unirse al grupo**.
2. Abre la [invitación a la prueba](https://play.google.com/apps/testing/com.noquitlingo.practice) y confirma tu participación.
3. Abre [NoQuitLingo en Google Play](https://play.google.com/store/apps/details?id=com.noquitlingo.practice) y toca **Instalar**.

> Si no encuentras la aplicación, verifica que estés usando la misma cuenta en Play Store y vuelve a intentarlo en unas horas.

### Conéctate a tu servidor

Usa la dirección HTTPS completa, por ejemplo, `https://learn.example.com:23456`. Si incluye un puerto, consérvalo. No agregues `/api` al final.

- **Navegador:** Abre la dirección y selecciona **Iniciar sesión**.
- **Aplicación de escritorio:** Durante la configuración inicial, pega la dirección en **Dirección del servidor** y selecciona **Conectarme a mi servidor**.
- **Android, iPhone o iPad:** Toca **Opciones de inicio de sesión → Servidor autohospedado**, pega la dirección y toca **Guardar servidor**.

Inicia sesión con tu cuenta de ese servidor. Si acabas de instalarlo, usa el correo electrónico y la contraseña de administrador que elegiste durante la configuración.

### Actualiza tu servidor

- **Docker Compose:** Haz una copia de seguridad de los volúmenes y reemplaza `compose.yml` por la [versión más reciente](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml) en el mismo directorio. Ejecuta `docker compose pull`, `docker compose down` y `docker compose up -d --wait`, en ese orden. Nunca agregues `-v` a `down`: se eliminarían tus datos y credenciales.
- **Instalador guiado:** Si usaste un instalador anterior (como el de v1.0.1 o v1.0.2), [actualiza el Runtime una sola vez](deploy/self-host/README.md#guided-updates) cuando el instalador incluya el Runtime 1.0.35 o posterior. Así, el servidor podrá buscar actualizaciones sin depender de la etiqueta **Latest** de GitHub. Ejecuta `sudo noquitlingo update`, no `install`. Consulta la guía de [copias de seguridad y restauración de versiones anteriores](deploy/self-host/README.md#rollback-backup-and-restore).
- **Instalación desde el código fuente:** [Actualiza el servidor con una versión compilada localmente](deploy/self-host/README.md#update-from-a-local-release).

## Qué puedes hacer

- **Leer:** Consulta el significado de una palabra en un EPUB o estudia una frase difícil en contexto. También puedes agregar archivos PDF y cómics a tu biblioteca.
- **Escuchar:** Sigue un podcast, repite un fragmento para practicar la comprensión auditiva o retoma un audiolibro donde lo dejaste.
- **Practicar:** Conversa por voz o repasa palabras y frases a intervalos espaciados.

## Desarrollo a partir del código fuente

Consulta la [guía para desarrolladores](docs/guides/developer-onboarding.md) para configurar una base de datos local, iniciar la aplicación web y la API o encontrar los comandos para ejecutar los demás clientes.

La [guía de contribución](CONTRIBUTING.md) explica cómo reportar problemas y abrir solicitudes de incorporación de cambios (pull requests).

## Documentación

- [Formatos de archivo que puedes subir](docs/playbooks/content-upload.md#contract) y [dónde se guarda el contenido](docs/playbooks/environment-configuration.md#content-storage-root).
- [Configuración del diccionario](docs/playbooks/dictionary-runtime.md#environment-and-runtime-profiles) y [reconocimiento de texto (OCR)](docs/playbooks/content-ocr-runtime.md#provider-modes).
- [Índice de documentación](docs/README.md) con las demás guías y procedimientos.

## Hoja de ruta

- **v1.x (versión actual):** Nos enfocamos en mejorar el rendimiento, ofrecer soporte para más dispositivos y facilitar el uso de las aplicaciones móviles y de escritorio. No tenemos previsto añadir nuevas funciones importantes en v1.x.
- **v2.0:** Planeamos lanzar las versiones estables del lector de cómics y del Asistente en tiempo real, ambos en fase beta.

## Agradecimientos

Gracias a la comunidad de [LINUX DO](https://linux.do/).

## Licencia

Salvo que se indique lo contrario, el código fuente original de NoQuitLingo se distribuye únicamente bajo la versión 3.0 de la GNU Affero General Public License (`AGPL-3.0-only`). Consulta el archivo [`LICENSE`](LICENSE).

Es posible que el titular de los derechos de autor ofrezca una licencia comercial por separado. Las dependencias, los modelos, los datos, las fuentes tipográficas y los demás recursos de terceros incluidos conservan sus propias licencias. La licencia AGPL de este repositorio no sustituye esas licencias.
