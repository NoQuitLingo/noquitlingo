<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md) · [Español](README.es-419.md) · **Português** · [Русский](README.ru-RU.md)

# <img src="apps/web/public/noquitlingo-icon-bubble.svg" alt="" width="56" height="56" align="middle" /> NoQuitLingo

**Mergulhe no que você ama. Aprenda idiomas em contexto**

[**Baixar**](#escolha-um-cliente) · [Hospedar no seu servidor](#instale-o-noquitlingo-no-seu-servidor) · [Extensão do Chrome](https://noquitlingo.com/extension) · [Site oficial](https://noquitlingo.com/)

</div>

## Demonstração em inglês

https://github.com/user-attachments/assets/9cb30180-c8ac-4469-8b15-bf1cbf0aa8ac

A demonstração da [extensão do NoQuitLingo para Chrome](https://noquitlingo.com/extension) começa em **0:40**. [Veja como instalar a extensão pelo GitHub](https://github.com/NoQuitLingo/noquitlingo-browser-extension#installation).

## Instalação

Já tem o endereço de um servidor? [Escolha um cliente](#escolha-um-cliente).

### Instale o NoQuitLingo no seu servidor

Você precisa de um servidor Linux (x86-64 ou ARM64) com `curl`, Docker Engine e Docker Compose 2.30 ou superior. Outros aplicativos podem rodar no mesmo servidor. **Escolha apenas um** dos métodos a seguir.

#### Opção 1: Docker Compose

Use esta opção se quiser rodar o NoQuitLingo localmente ou se já gerencia seu próprio proxy reverso. Use o Docker Engine 28 ou superior para que a porta publicada só possa ser acessada a partir do próprio servidor.

Em um diretório vazio, execute os comandos abaixo para baixar o arquivo [compose.yml](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml), iniciar o servidor e criar sua conta de administrador:

```bash
curl -fLo compose.yml https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml &&
  docker compose up -d --wait &&
  docker compose exec app python scripts/user_admin.py setup-admin
```

No próprio servidor, abra `http://127.0.0.1:8080` e entre na sua conta. Somente o gateway publica uma porta. O cadastro público vem desativado por padrão.

Para ajustar as configurações opcionais, crie um arquivo `.env` no mesmo diretório de `compose.yml`:

- **Alterar a porta:** Defina `NOQUITLINGO_PORT=8081` para usar a porta 8081.
- **Acessar de outros dispositivos:** Adicione `NOQUITLINGO_DOMAIN=learn.example.com` e substitua o domínio de exemplo pelo seu. Configure o Nginx ou o Caddy no servidor para aceitar conexões HTTPS, preservar o cabeçalho Host e encaminhar todas as rotas e solicitações de upgrade para WebSocket ao endereço `http://127.0.0.1:8080` (ou à porta que você escolheu).

Depois de editar o arquivo `.env`, execute `docker compose up -d --wait` novamente.

#### Opção 2: Instalador guiado

Escolha esta opção se quiser ajuda para configurar o HTTPS, os backups e as atualizações. [Confira os requisitos de HTTPS](deploy/self-host/README.md#guided-install-with-a-signed-release-source).

No servidor, acesse um diretório em que você tenha permissão de gravação e baixe o instalador:

```bash
curl --fail --location --output noquitlingo-install.sh \
  https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/noquitlingo-install.sh
```

Quando o download terminar, confira o conteúdo de `noquitlingo-install.sh`. Em seguida, execute o instalador para iniciar a configuração guiada:

```bash
sudo bash ./noquitlingo-install.sh && sudo noquitlingo install
```

1. Siga as instruções para configurar o HTTPS. Se o instalador solicitar uma porta, informe uma que esteja livre ou pressione Enter para que o NoQuitLingo escolha uma automaticamente. Libere essa porta no firewall.
2. Copie o endereço HTTPS completo que aparece após `Server address:`.
3. Para criar a primeira conta de administrador, informe seu e-mail e digite a nova senha duas vezes. Se pular essa etapa, execute `sudo noquitlingo setup-admin` mais tarde.

### Escolha um cliente

Para baixar pelo GitHub, abra a versão estável mais recente e procure o arquivo para seu dispositivo em **Assets**.

| Plataforma                   | Cliente                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| iPhone ou iPad               | [TestFlight](https://testflight.apple.com/join/xwaJBgDu) (recomendado) · [Arquivo `.ipa` sem assinatura][mobile-releases] |
| Android                      | [Beta do Google Play](#participe-do-teste-beta-no-android) · [Baixar APK][mobile-releases]                                |
| Windows (x64)                | [Instalador do Windows sem assinatura digital (`.exe`)][desktop-releases]                                                 |
| macOS (Apple Silicon)        | [Imagem de disco (`.dmg`)][desktop-releases]                                                                              |
| Linux (Debian/Ubuntu, amd64) | [Pacote Debian (`.deb`)][desktop-releases]                                                                                |
| Navegador                    | [Conecte-se ao seu servidor](#conecte-se-ao-seu-servidor) sem baixar nada                                                 |

> Antes de instalar o arquivo `.ipa`, assine o aplicativo e a extensão de compartilhamento.

[desktop-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=desktop
[mobile-releases]: https://github.com/NoQuitLingo/noquitlingo/releases?q=mobile

#### Participe do teste beta no Android

No seu dispositivo Android, abra os dois primeiros links no Chrome e faça login com a mesma Conta do Google que você usa na Play Store.

1. Abra o [grupo NoQuitLingo Beta](https://groups.google.com/g/noquitlingo-beta/about) e toque em **Participar do grupo**.
2. Abra o [convite para o teste](https://play.google.com/apps/testing/com.noquitlingo.practice) e confirme sua participação.
3. Abra [NoQuitLingo no Google Play](https://play.google.com/store/apps/details?id=com.noquitlingo.practice) e toque em **Instalar**.

> Se não encontrar o aplicativo, verifique se está usando a mesma conta na Play Store e tente novamente em algumas horas.

### Conecte-se ao seu servidor

Use o endereço HTTPS completo, por exemplo, `https://learn.example.com:23456`. Mantenha o número da porta, se houver, e não acrescente `/api` ao final.

- **Navegador:** Abra o endereço e selecione **Entrar**.
- **Aplicativo para computador:** Durante a configuração inicial, cole o endereço em **Endereço do servidor** e selecione **Conectar ao meu servidor**.
- **Android, iPhone ou iPad:** Toque em **Opções de entrada → Servidor auto-hospedado**, cole o endereço e toque em **Salvar servidor**.

Entre com sua conta nesse servidor. Se acabou de instalar o servidor, use o e-mail e a senha de administrador que você definiu durante a configuração.

### Atualize seu servidor

- **Docker Compose:** Faça um backup dos volumes e substitua o arquivo `compose.yml` pela [versão mais recente](https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.4/compose.yml) no mesmo diretório. Execute `docker compose pull`, `docker compose down` e `docker compose up -d --wait`, nessa ordem. Nunca adicione `-v` ao comando `down`: isso apaga seus dados e suas credenciais.
- **Instalador guiado:** Se você usou um instalador anterior (como o das versões v1.0.1 e v1.0.2), [atualize o Runtime uma única vez](deploy/self-host/README.md#guided-updates) quando o instalador incluir o Runtime 1.0.35 ou superior. Assim, o servidor poderá buscar atualizações sem depender do selo **Latest** do GitHub. Execute `sudo noquitlingo update`, não `install`. Consulte as instruções de [backup e reversão de atualizações](deploy/self-host/README.md#rollback-backup-and-restore).
- **Instalação a partir do código-fonte:** [Atualize o servidor com uma versão compilada localmente](deploy/self-host/README.md#update-from-a-local-release).

## O que você pode fazer

- **Ler:** Consulte uma palavra em um EPUB ou estude uma frase difícil no contexto em que ela aparece. Você também pode adicionar PDFs e quadrinhos à sua biblioteca.
- **Ouvir:** Acompanhe um podcast, repita um trecho para treinar a compreensão oral ou continue um audiolivro de onde parou.
- **Praticar:** Converse por voz ou revise palavras e frases com repetição espaçada.

## Desenvolvimento a partir do código-fonte

Consulte o [guia para desenvolvedores](docs/guides/developer-onboarding.md) para configurar um banco de dados local, iniciar o aplicativo web e a API ou encontrar os comandos para executar os outros clientes.

O [guia de contribuição](CONTRIBUTING.md) explica como relatar problemas e abrir pull requests.

## Documentação

- [Formatos de arquivo aceitos para envio](docs/playbooks/content-upload.md#contract) e [onde o conteúdo é armazenado](docs/playbooks/environment-configuration.md#content-storage-root).
- [Configuração do dicionário](docs/playbooks/dictionary-runtime.md#environment-and-runtime-profiles) e [reconhecimento de texto (OCR)](docs/playbooks/content-ocr-runtime.md#provider-modes).
- [Índice da documentação](docs/README.md) com os demais guias e procedimentos.

## Planos para as próximas versões

- **v1.x (versão atual):** Nosso foco é melhorar o desempenho, oferecer suporte a mais dispositivos e simplificar a interface dos aplicativos para celular e computador. Não planejamos adicionar novos recursos de grande porte na série v1.x.
- **v2.0:** Planejamos lançar as versões estáveis do leitor de quadrinhos e do Assistente em tempo real, ambos em fase beta.

## Agradecimentos

Agradecemos à comunidade do [LINUX DO](https://linux.do/).

## Licença

Salvo indicação em contrário, o código-fonte original do NoQuitLingo é licenciado exclusivamente sob a versão 3.0 da GNU Affero General Public License (`AGPL-3.0-only`). Consulte o arquivo [`LICENSE`](LICENSE).

O titular dos direitos autorais pode oferecer uma licença comercial separada. As dependências, os modelos, os dados, as fontes tipográficas e os demais recursos de terceiros incluídos continuam sujeitos às respectivas licenças. A licença AGPL deste repositório não substitui essas licenças.
