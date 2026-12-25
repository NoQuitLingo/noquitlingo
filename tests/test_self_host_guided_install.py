"""Guided installer contracts on Linux, without starting services or contacting a CA."""

from datetime import datetime, timedelta, timezone
from ipaddress import IPv4Address
import os
from pathlib import Path
import re
import shlex
import subprocess

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
import pytest


RUNTIME = Path("deploy/self-host").resolve()
pytestmark = pytest.mark.skipif(os.name == "nt", reason="The Runtime targets Linux.")


@pytest.fixture
def guided_shell(tmp_path):
    library = tmp_path / "noquitlingo-library"
    cli = (RUNTIME / "noquitlingo").read_text(encoding="utf-8")
    library.write_text(cli.rsplit('\nmain "$@"', 1)[0] + "\n", encoding="utf-8")
    host = tmp_path / "host"
    cron = tmp_path / "cron"
    host.mkdir()

    def run(script, *, input_text="", terminal=False, **extra):
        command = [
            "bash",
            "-c",
            'source "$1"; source "$RUNTIME_ROOT/scripts/guided-install.sh"\n' + script,
            "guided-test",
            str(library),
        ]
        if terminal:
            command = ["script", "-qec", shlex.join(command), "/dev/null"]
        return subprocess.run(
            command,
            cwd=tmp_path,
            env=os.environ
            | {
                "NOQUITLINGO_ROOT": str(host),
                "NOQUITLINGO_RUNTIME_ROOT": str(RUNTIME),
                "NOQUITLINGO_BIN_PATH": str(tmp_path / "bin" / "noquitlingo"),
                "NOQUITLINGO_CRON_ROOT": str(cron),
            }
            | extra,
            input=input_text,
            capture_output=True,
            text=True,
            timeout=20,
        )

    return run, host, cron


def test_conflict_check_includes_tcp_publications_without_a_docker_proxy(guided_shell):
    run, _, _ = guided_shell
    result = run("""
        ss() { if [[ "$2" == 'sport = :80' ]]; then echo 'a listening socket'; fi; }
        docker() {
          [[ "$*" == "ps --format {{.Ports}}" ]] || fail 'unexpected Docker call'
          echo '0.0.0.0:20002-20004->9700-9702/tcp, [::]:20008->9000/tcp, 20009/tcp, 0.0.0.0:20010->80/udp'
        }
        for occupied in 80 20002 20003 20004 20008; do
          ! setup_port_free "$occupied" || fail "missed conflict: $occupied"
        done
        setup_port_free 20009
        setup_port_free 20010
    """)
    assert result.returncode == 0, result.stderr


def test_automatic_setup_does_not_run_certbot_on_a_busy_port_without_a_route(
    guided_shell,
):
    run, host, _ = guided_shell
    result = run(
        """
        ss() { echo 'port 80 owned by another service'; }
        pgrep() { return 0; }
        certbot() { fail 'must not run Certbot'; }
        timeout() { fail 'must not run Certbot'; }
        choose_guided_https
    """,
        input_text="1\nlearn.example.test\n1\nn\nq\n",
    )
    assert result.returncode == 1
    assert "NoQuitLingo will not stop or edit that service" in result.stderr
    assert "Setup canceled before App installation" in result.stderr
    assert not (host / "shared").exists()
    assert not (host / "current").exists()
    assert not (host / "connection").exists()


def test_certbot_defaults_reject_operator_service_hooks(guided_shell, tmp_path):
    run, _, _ = guided_shell
    (tmp_path / "cli.ini").write_text(
        "# Comment\nmax-log-backups = 10\n", encoding="utf-8"
    )
    result = run("""
        safe_certbot_defaults cli.ini
        printf '%s\\n' 'pre-hook = systemctl stop nginx' >> cli.ini
        ! safe_certbot_defaults cli.ini || fail 'accepted an operator hook'
    """)
    assert result.returncode == 0, result.stderr


@pytest.fixture
def certs(tmp_path):
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Guided Test CA")])
    now = datetime.now(timezone.utc)

    def builder(subject, key, *, is_ca):
        return (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(ca_name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=1))
            .not_valid_after(now + timedelta(days=1))
            .add_extension(x509.BasicConstraints(is_ca, None), critical=True)
        )

    ca = builder(ca_name, ca_key, is_ca=True).sign(ca_key, hashes.SHA256())
    trust = tmp_path / "ca.pem"
    trust.write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    for name in ("original", "rotated"):
        key = ec.generate_private_key(ec.SECP256R1())
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
        cert = (
            builder(subject, key, is_ca=False)
            .add_extension(
                x509.SubjectAlternativeName(
                    [
                        x509.IPAddress(IPv4Address("45.32.123.45")),
                        x509.DNSName("learn.example.test"),
                    ]
                ),
                critical=False,
            )
            .add_extension(
                x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False
            )
            .sign(ca_key, hashes.SHA256())
        )
        (tmp_path / f"{name}.pem").write_bytes(
            cert.public_bytes(serialization.Encoding.PEM)
        )
        (tmp_path / f"{name}.key").write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
        )
    return trust


def test_public_ip_issuance_rehearses_renewal_and_reloads_only_when_rotated(
    guided_shell, certs
):
    run, host, cron = guided_shell
    result = run(
        """
        safe_certbot_defaults() { return 0; }  # Never read the test runner's Certbot config.
        docker() { [[ "$1" == ps ]] || fail 'unexpected Docker call'; }
        ss() { :; }
        pgrep() { return 0; }
        certbot() {
          [[ "$1" == --version ]] || fail 'unexpected Certbot call'
          echo 'Dependency warning' >&2
          echo 'certbot 5.4.0'
        }
        curl() { echo '45.32.123.45'; }
        timeout() {
          printf '%s\\n' "$*" >> certbot.log
          if [[ " $* " == *' certonly '* ]]; then
            local live="$GUIDED_ROOT/acme/$GUIDED_HOST/config/live/noquitlingo"
            mkdir -p "$live"
            cp original.pem "$live/fullchain.pem"
            cp original.key "$live/privkey.pem"
          fi
        }
        choose_guided_connection
        mkdir -p "$SHARED_ROOT" "$RELEASES_ROOT/v1.0.0"
        ln -s "$RELEASES_ROOT/v1.0.0" "$CURRENT_LINK"
        generate_install_env "$USER_ENV"
        prepare_guided_env "$USER_ENV"
        save_guided_pending
        install_guided_renewal_job
        cmd_reload_tls() { echo 'Gateway only' >> reload.log; }
        cmd_renew_tls
        test ! -e reload.log
        cp rotated.pem "$GUIDED_ROOT/acme/$GUIDED_HOST/config/live/noquitlingo/fullchain.pem"
        cp rotated.key "$GUIDED_ROOT/acme/$GUIDED_HOST/config/live/noquitlingo/privkey.pem"
        cmd_renew_tls
        cmd_renew_tls
    """,
        input_text="2\n\n1\noperator@example.test\ny\n80\n24567\n",
        DOCKER_HOST="unix:///var/run/docker.sock",
        DOCKER_CONTEXT="",
        SSL_CERT_FILE=str(certs),
    )
    assert result.returncode == 0, result.stderr
    assert "TCP 80 must remain available for automatic certificate validation" in (
        result.stderr
    )
    settings = (host / "shared/.env").read_text().splitlines()
    assert "AUTH_EMAIL_VERIFICATION_ENABLED=false" in settings
    assert "HTTPS_PORT=24567" in settings
    assert "NOQUITLINGO_GUIDED_PUBLISH=24567:443" in settings
    assert "NOQUITLINGO_GUIDED_AUTHORITY=45.32.123.45:24567" in settings
    commands = (certs.parent / "certbot.log").read_text().splitlines()
    assert "--ip-address 45.32.123.45 --required-profile shortlived" in commands[0]
    assert " renew --cert-name noquitlingo --dry-run " in commands[1]
    assert all(" --cert-name noquitlingo " in line for line in commands)
    assert all("--standalone --preferred-challenges http" in line for line in commands)
    assert (certs.parent / "reload.log").read_text() == "Gateway only\n"
    (job,) = cron.iterdir()
    project = next(
        line.split("=", 1)[1]
        for line in settings
        if line.startswith("COMPOSE_PROJECT_NAME=")
    )
    assert re.fullmatch(r"noquitlingo-[a-f0-9]{16}", project)
    assert job.name == f"{project}-tls"
    line = job.read_text().splitlines()[-1]
    assert line.startswith("23 */6 * * * root ") and line.endswith(
        "/bin/noquitlingo renew-tls"
    )
    assert (host / "connection/tls/current/privkey.pem").stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize("port_input", ["\n", "0\n65536\ninvalid\n24567\n443\n"])
def test_direct_https_port_selection(guided_shell, certs, port_input):
    run, host, _ = guided_shell
    result = run(
        """
        ss() { :; }
        docker() {
          [[ "$*" == "ps --format {{.Ports}}" ]] || fail 'unexpected Docker call'
          echo '0.0.0.0:24567->443/tcp'
        }
        choose_guided_connection
        mkdir -p "$SHARED_ROOT"
        generate_install_env "$USER_ENV"
        prepare_guided_env "$USER_ENV"
    """,
        input_text=f"1\nlearn.example.test\n2\noriginal.pem\noriginal.key\n{port_input}",
        DOCKER_HOST="unix:///var/run/docker.sock",
        DOCKER_CONTEXT="",
        SSL_CERT_FILE=str(certs),
    )
    assert result.returncode == 0, result.stderr
    settings = dict(
        line.split("=", 1)
        for line in (host / "shared/.env").read_text().splitlines()
        if line and not line.startswith("#") and "=" in line
    )
    port = int(settings["HTTPS_PORT"])
    if port_input == "\n":
        assert 20000 <= port <= 29999 and port != 24567
        authority = f"learn.example.test:{port}"
    else:
        assert "Enter a TCP port from 1 to 65535." in result.stderr
        assert "TCP 24567 is already in use." in result.stderr
        assert port == 443
        authority = "learn.example.test"
    assert settings["NOQUITLINGO_GUIDED_PUBLISH"] == f"{port}:443"
    assert settings["NOQUITLINGO_GUIDED_AUTHORITY"] == authority
    assert settings["CORS_ALLOWED_ORIGINS"] == f"'[\"https://{authority}\"]'"


def test_supplied_certificate_checks_literal_ip_and_key(guided_shell, certs):
    run, _, _ = guided_shell
    result = run(
        """
        guided_certificate_matches 45.32.123.45 original.pem original.key
        guided_certificate_matches learn.example.test original.pem original.key
        ! guided_certificate_matches 45.32.123.46 original.pem original.key || fail 'accepted another IP'
        ! guided_certificate_matches 45.32.123.45 original.pem rotated.key || fail 'accepted another key'
    """,
        SSL_CERT_FILE=str(certs),
    )
    assert result.returncode == 0, result.stderr


def test_interactive_install_shows_the_guide_after_skipping_admin(guided_shell):
    run, _, _ = guided_shell
    result = run(
        """
        cmd_install() { echo 'Installed NoQuitLingo.'; }
        cmd_setup_admin() { echo 'Skipped admin setup. Run sudo noquitlingo setup-admin to finish later.'; }
        main install
        """,
        terminal=True,
    )
    assert result.returncode == 0, result.stdout
    guide = run("main guide")
    assert guide.returncode == 0, guide.stderr
    assert "NoQuitLingo is ready!" not in guide.stdout
    assert result.stdout.count(guide.stdout) == 1
    assert (
        result.stdout.index("sudo noquitlingo setup-admin")
        < result.stdout.index("✓ NoQuitLingo is ready!")
        < result.stdout.index(guide.stdout)
        < result.stdout.index("sudo noquitlingo guide")
    )


@pytest.mark.parametrize(
    ("probe", "diagnostic"),
    [
        ("dns", "Could not resolve"),
        ("refused", "Could not connect"),
        ("trust", "Trusted HTTPS failed"),
        ("route", "returned HTTP 308"),
        ("other-instance", "did not return this NoQuitLingo instance"),
        ("valid", None),
        ("interactive", None),
    ],
)
def test_bare_install_only_retries_a_verified_local_install(
    guided_shell, probe, diagnostic
):
    run, host, _ = guided_shell
    result = run(
        """
        release="$RELEASES_ROOT/v1.0.0"
        mkdir -p "$release" "$SHARED_ROOT"
        touch "$release/release-manifest.json" "$release/release-bootstrap.env"
        ln -s "$release" "$CURRENT_LINK"
        printf '%s\\n' NOQUITLINGO_GUIDED_MODE=proxy NOQUITLINGO_GUIDED_AUTHORITY=learn.example.test \\
          NOQUITLINGO_GUIDED_PUBLISH=127.0.0.1:27111:80 > "$USER_ENV"
        GUIDED_MODE=proxy save_guided_pending
        prepare_common_tools() { :; }
        docker() { fail 'resume must not call Docker directly'; }
        compose_for() {
          if [[ "$*" == "$release exec app python /app/scripts/user_admin.py setup-admin" ]]; then
            [[ ! -e "$GUIDED_INSTALL_STATE" ]] || fail 'connection not verified'
            echo 'admin prompt'
            return
          fi
          [[ "$*" == "$release exec -T app curl --disable -fsS --max-time 5 --include http://127.0.0.1:8000/readyz" ]] || \\
            fail 'resume must not mutate the stack'
          printf 'HTTP/1.1 200 OK\\r\\nX-NoQuitLingo-Instance: ours\\r\\n\\r\\n{"status":"ready","db_connected":true}'
        }
        curl() {
          [[ "${!#}" == https://learn.example.test/health ]] || fail 'unexpected origin'
          case "$PROBE" in
            dns) return 6 ;;
            refused) return 7 ;;
            trust) return 60 ;;
            route) printf 'HTTP/1.1 308 Permanent Redirect\\r\\n\\r\\n\\n308'; return ;;
            other-instance) instance=theirs ;;
            valid|interactive) instance=ours ;;
          esac
          printf 'HTTP/1.1 200 OK\\r\\nx-noquitlingo-instance: %s\\r\\n\\r\\n{"status":"ready","db_connected":true}\\n200' "$instance"
        }
        main install
    """,
        PROBE=probe,
        terminal=probe == "interactive",
    )
    marker = host / "connection/pending.sha256"
    if probe != "interactive":
        assert "Optional AI Features" not in result.stdout
    if diagnostic:
        assert result.returncode == 4, result.stderr
        assert diagnostic in result.stderr
        assert "Connection setup is pending" in result.stderr
        assert "Server address:" not in result.stdout
        assert marker.is_file()
    else:
        assert result.returncode == 0, result.stderr
        assert "Server address: https://learn.example.test" in result.stdout
        assert "verified from this host" in result.stdout
        if probe == "interactive":
            assert result.stdout.count("Optional AI Features") == 1
            assert (
                result.stdout.index("Server address:")
                < result.stdout.index("admin prompt")
                < result.stdout.index("Optional AI Features")
            )
        else:
            assert "admin prompt" not in result.stdout
            assert "sudo noquitlingo setup-admin" in result.stdout
        assert not marker.exists()


def test_selected_release_without_local_health_is_not_pending(guided_shell):
    run, host, _ = guided_shell
    selected = host / "releases/v1.0.0"
    selected.mkdir(parents=True)
    (host / "current").symlink_to(selected)
    result = run("main install", terminal=True)
    assert result.returncode == 1
    assert "already installed; use update" in result.stdout
    assert "pending" not in result.stdout
    assert "Optional AI Features" not in result.stdout
    assert not (host / "shared").exists()
