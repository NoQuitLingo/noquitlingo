import asyncio
import base64
import datetime as dt
import ipaddress
import socket
import ssl
from contextlib import suppress

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from app.config import settings

from app.services.content.podcast import podcast_outbound as outbound
from app.services.content.podcast.url_policy import (
    PinnedPodcastTarget,
    ResolvedPodcastUrl,
    UnsafePodcastUrlError,
    normalize_podcast_url_identity,
    resolve_podcast_url,
    validate_podcast_url,
)


PUBLIC = "93.184.216.34"
PRIVATE = "10.0.0.7"
LOOPBACK = "127.0.0.1"
LINK_LOCAL = "169.254.169.254"
FAKE_IP = "198.18.0.7"


def _dns(*addresses):
    return [
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (address, 0))
        for address in addresses
    ]


def test_url_validation_removes_fragment_and_normalizes_identity():
    validated = validate_podcast_url(
        "HTTPS://Feeds.Example.com:443/show.xml?x=1#tracking"
    )

    assert validated.value == "https://Feeds.Example.com:443/show.xml?x=1"
    assert validated.identity == "https://feeds.example.com/show.xml?x=1"
    assert (
        normalize_podcast_url_identity("https://feeds.example.com/show.xml?x=1")
        == validated.identity
    )


@pytest.mark.parametrize(
    "value",
    [
        "ftp://feeds.example.com/show.xml",
        "https://user:pass@feeds.example.com/show.xml",
        "https://localhost/show.xml",
        "https://metadata.internal/show.xml",
        "https://127.0.0.1/show.xml",
        "https://198.18.0.7/show.xml",
    ],
)
def test_url_validation_rejects_unsafe_literal_and_authority_forms(value):
    with pytest.raises(UnsafePodcastUrlError):
        validate_podcast_url(value)


@pytest.mark.asyncio
async def test_dns_pinning_returns_ip_connect_url_but_logical_host_identity():
    resolved = await resolve_podcast_url(
        "https://Feeds.Example.com:8443/show.xml",
        resolver=lambda hostname: _dns(PUBLIC),
    )

    assert resolved.validated.identity == "https://feeds.example.com:8443/show.xml"
    assert resolved.targets == (
        PinnedPodcastTarget(
            address=PUBLIC,
            connect_url="https://93.184.216.34:8443/show.xml",
            host_header="feeds.example.com:8443",
            server_hostname="feeds.example.com",
        ),
    )


@pytest.mark.asyncio
async def test_every_dns_answer_must_pass_ssrf_policy():
    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://feeds.example.com/show.xml",
            resolver=lambda hostname: _dns(PUBLIC, PRIVATE),
        )

    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://feeds.example.com/show.xml",
            resolver=lambda hostname: _dns(LINK_LOCAL),
            allow_private_feed=True,
        )


@pytest.mark.asyncio
async def test_private_feed_opt_in_is_narrow_and_fake_proxy_ip_is_explicit():
    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://private.example/show.xml",
            resolver=lambda hostname: _dns(PRIVATE),
        )

    private = await resolve_podcast_url(
        "https://private.example/show.xml",
        allow_private_feed=True,
        resolver=lambda hostname: _dns(PRIVATE),
    )
    assert private.targets[0].address == PRIVATE

    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://fake.example/show.xml",
            resolver=lambda hostname: _dns(FAKE_IP),
        )
    proxied = await resolve_podcast_url(
        "https://fake.example/show.xml",
        proxy_configured=True,
        resolver=lambda hostname: _dns(FAKE_IP),
    )
    assert proxied.targets[0].address == FAKE_IP


@pytest.mark.asyncio
@pytest.mark.parametrize("address", ["198.18.0.27", "198.19.255.254", "2001:db8::7"])
async def test_trusted_dns_cidrs_allow_matching_domains_without_proxy(address):
    resolved = await resolve_podcast_url(
        "https://audio.example.com/episode.mp3",
        trusted_dns_cidrs=[
            ipaddress.ip_network("198.18.0.0/16"),
            ipaddress.ip_network("198.19.0.0/16"),
            ipaddress.ip_network("2001:db8::/32"),
        ],
        resolver=lambda hostname: _dns(PUBLIC, address),
    )

    assert [target.address for target in resolved.targets] == [PUBLIC, address]
    assert resolved.targets[1].host_header == "audio.example.com"
    assert resolved.targets[1].server_hostname == "audio.example.com"


@pytest.mark.asyncio
@pytest.mark.parametrize("address", [PRIVATE, "198.19.0.7", "2001:db8::7"])
async def test_trusted_dns_cidrs_do_not_allow_unlisted_answers(address):
    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://audio.example.com/episode.mp3",
            trusted_dns_cidrs=[ipaddress.ip_network("198.18.0.0/16")],
            resolver=lambda hostname: _dns(PUBLIC, FAKE_IP, address),
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "address",
    [
        LOOPBACK,
        LINK_LOCAL,
        "0.0.0.0",
        "224.0.0.1",
        "::1",
        "::",
        "fe80::1",
        "ff02::1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::ffff:0.0.0.0",
        "::ffff:224.0.0.1",
    ],
)
async def test_trusted_dns_cidrs_cannot_override_hard_blocks(address):
    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://audio.example.com/episode.mp3",
            trusted_dns_cidrs=[
                ipaddress.ip_network("0.0.0.0/0"),
                ipaddress.ip_network("::/0"),
            ],
            resolver=lambda hostname: _dns(address),
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "host", [FAKE_IP, PRIVATE, LOOPBACK, LINK_LOCAL, "[2001:db8::7]"]
)
async def test_trusted_dns_cidrs_do_not_allow_unsafe_literal_urls(host):
    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            f"https://{host}/episode.mp3",
            trusted_dns_cidrs=[
                ipaddress.ip_network("0.0.0.0/0"),
                ipaddress.ip_network("::/0"),
            ],
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("transport", ["send", "stream"])
async def test_outbound_trusted_dns_keeps_pinned_ip_host_and_sni(
    monkeypatch, transport
):
    from app.services.content.podcast import url_policy

    monkeypatch.setattr(
        url_policy, "_default_dns_resolver", lambda hostname: _dns(FAKE_IP)
    )
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(200, content=b"audio")

    kwargs = {"trusted_dns_cidrs": [ipaddress.ip_network("198.18.0.0/15")]}
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handle), trust_env=False
    ) as client:
        if transport == "send":
            pinned = await outbound.send_pinned_podcast_request(
                client, "GET", "https://audio.example.com/episode.mp3", **kwargs
            )
            await pinned.response.aclose()
        else:
            async with outbound.open_pinned_podcast_stream(
                client, "GET", "https://audio.example.com/episode.mp3", **kwargs
            ) as pinned:
                assert pinned.connected_address == FAKE_IP

    assert len(requests) == 1
    assert str(requests[0].url) == f"https://{FAKE_IP}/episode.mp3"
    assert requests[0].headers["Host"] == "audio.example.com"
    assert requests[0].headers["Connection"] == "close"
    assert requests[0].extensions["sni_hostname"] == "audio.example.com"


class _Manager:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.closed = False

    async def __aenter__(self):
        if self.error is not None:
            raise self.error
        return self.response

    async def __aexit__(self, exc_type, exc, tb):
        self.closed = True
        return False


class _Client:
    def __init__(self, managers):
        self.managers = list(managers)
        self.calls = []

    def stream(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        return self.managers.pop(0)


@pytest.mark.asyncio
async def test_outbound_connects_to_pinned_ip_and_preserves_host_and_sni(monkeypatch):
    first = PinnedPodcastTarget(
        address=PUBLIC,
        connect_url="https://93.184.216.34/feed.xml",
        host_header="feeds.example.com",
        server_hostname="feeds.example.com",
    )
    second = PinnedPodcastTarget(
        address="93.184.216.35",
        connect_url="https://93.184.216.35/feed.xml",
        host_header="feeds.example.com",
        server_hostname="feeds.example.com",
    )
    resolved = ResolvedPodcastUrl(
        validated=validate_podcast_url("https://feeds.example.com/feed.xml"),
        targets=(first, second),
    )
    monkeypatch.setattr(outbound, "resolve_podcast_url", _return_resolved(resolved))
    response = httpx.Response(200, content=b"ok")
    client = _Client(
        [
            _Manager(error=httpx.ConnectError("first address failed")),
            _Manager(response=response),
        ]
    )

    async with outbound.open_pinned_podcast_stream(
        client,
        "GET",
        "https://feeds.example.com/feed.xml",
        headers={"Accept": "application/rss+xml"},
    ) as pinned:
        assert pinned.connected_address == "93.184.216.35"
        assert pinned.logical_url == "https://feeds.example.com/feed.xml"

    assert len(client.calls) == 2
    method, request_url, kwargs = client.calls[1]
    assert method == "GET"
    assert request_url == "https://93.184.216.35/feed.xml"
    assert kwargs["headers"]["Host"] == "feeds.example.com"
    assert kwargs["headers"]["Connection"] == "close"
    assert kwargs["follow_redirects"] is False
    assert kwargs["extensions"]["sni_hostname"] == "feeds.example.com"


@pytest.mark.asyncio
async def test_http_proxy_preserves_logical_tls_sni_for_pinned_request(
    monkeypatch,
    tmp_path,
):
    logical_hostname = "feeds.example.test"
    server_context, client_context = _build_test_tls_contexts(
        tmp_path,
        logical_hostname,
    )
    observed_sni: list[str | None] = []
    connect_targets: list[str] = []
    proxy_auth_headers: list[bytes | None] = []
    expected_proxy_auth = b"Basic " + base64.b64encode(b"test-user:test-password")

    def capture_sni(_socket, server_name, _context):
        observed_sni.append(server_name)

    server_context.set_servername_callback(capture_sni)

    async def handle_origin(reader, writer):
        try:
            await reader.readuntil(b"\r\n\r\n")
            body = b'<rss version="2.0"></rss>'
            writer.write(
                b"HTTP/1.1 200 OK\r\n"
                + f"Content-Length: {len(body)}\r\n".encode()
                + b"Content-Type: application/rss+xml\r\n"
                + b"Connection: close\r\n\r\n"
                + body
            )
            await writer.drain()
        finally:
            writer.close()
            with suppress(ConnectionError):
                await writer.wait_closed()

    origin = await asyncio.start_server(
        handle_origin,
        "127.0.0.1",
        0,
        ssl=server_context,
    )
    origin_port = origin.sockets[0].getsockname()[1]

    async def relay(source, destination):
        try:
            while chunk := await source.read(64 * 1024):
                destination.write(chunk)
                await destination.drain()
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            destination.close()

    async def handle_proxy(reader, writer):
        upstream_writer = None
        try:
            request_head = await reader.readuntil(b"\r\n\r\n")
            request_lines = request_head.split(b"\r\n")
            first_line = request_lines[0].decode("ascii")
            method, target, _version = first_line.split(" ", 2)
            assert method == "CONNECT"
            proxy_headers = {
                name.strip().lower(): value.strip()
                for line in request_lines[1:]
                if b":" in line
                for name, value in (line.split(b":", 1),)
            }
            proxy_auth = proxy_headers.get(b"proxy-authorization")
            proxy_auth_headers.append(proxy_auth)
            if proxy_auth != expected_proxy_auth:
                writer.write(
                    b"HTTP/1.1 407 Proxy Authentication Required\r\n"
                    b"Content-Length: 0\r\n\r\n"
                )
                await writer.drain()
                return
            connect_targets.append(target)
            host, port = target.rsplit(":", 1)
            upstream_reader, upstream_writer = await asyncio.open_connection(
                host,
                int(port),
            )
            writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            await writer.drain()
            await asyncio.gather(
                relay(reader, upstream_writer),
                relay(upstream_reader, writer),
            )
        finally:
            writer.close()
            if upstream_writer is not None:
                upstream_writer.close()
            with suppress(ConnectionError):
                await writer.wait_closed()

    proxy = await asyncio.start_server(handle_proxy, "127.0.0.1", 0)
    proxy_port = proxy.sockets[0].getsockname()[1]
    logical_url = f"https://{logical_hostname}:{origin_port}/feed.xml"
    resolved = ResolvedPodcastUrl(
        validated=validate_podcast_url(logical_url),
        targets=(
            PinnedPodcastTarget(
                address=LOOPBACK,
                connect_url=f"https://{LOOPBACK}:{origin_port}/feed.xml",
                host_header=f"{logical_hostname}:{origin_port}",
                server_hostname=logical_hostname,
            ),
        ),
    )
    monkeypatch.setattr(outbound, "resolve_podcast_url", _return_resolved(resolved))
    monkeypatch.setattr(
        settings,
        "PROXY_URL",
        f"http://test-user:test-password@127.0.0.1:{proxy_port}",
    )
    monkeypatch.setattr(settings, "OUTBOUND_SSL_VERIFY", client_context)

    from app.services.content.podcast.podcast_http_client import (
        create_podcast_http_client,
    )

    trace_events: list[str] = []

    async def capture_trace(event_name, _event_info):
        trace_events.append(event_name)

    try:
        async with create_podcast_http_client(
            timeout=5,
            proxy_url=settings.PROXY_URL,
        ) as client:
            pinned = await outbound.send_pinned_podcast_request(
                client,
                "GET",
                logical_url,
                proxy_url=settings.PROXY_URL,
                request_extensions={"trace": capture_trace},
            )
            await pinned.response.aread()
            await pinned.response.aclose()
    finally:
        proxy.close()
        origin.close()
        await proxy.wait_closed()
        await origin.wait_closed()

    assert connect_targets == [f"{LOOPBACK}:{origin_port}"]
    assert proxy_auth_headers == [expected_proxy_auth]
    assert observed_sni == [logical_hostname]
    assert any(name.endswith("connect_tcp.started") for name in trace_events)
    assert any(name.endswith("start_tls.started") for name in trace_events)


@pytest.mark.asyncio
async def test_outbound_raises_last_transport_error_when_all_pins_fail(monkeypatch):
    target = PinnedPodcastTarget(
        address=PUBLIC,
        connect_url="https://93.184.216.34/feed.xml",
        host_header="feeds.example.com",
        server_hostname="feeds.example.com",
    )
    resolved = ResolvedPodcastUrl(
        validated=validate_podcast_url("https://feeds.example.com/feed.xml"),
        targets=(target,),
    )
    monkeypatch.setattr(outbound, "resolve_podcast_url", _return_resolved(resolved))
    client = _Client([_Manager(error=httpx.ConnectError("failed"))])

    with pytest.raises(httpx.ConnectError, match="failed"):
        async with outbound.open_pinned_podcast_stream(
            client,
            "GET",
            "https://feeds.example.com/feed.xml",
        ):
            pass


def _build_test_tls_contexts(tmp_path, hostname):
    now = dt.datetime.now(dt.timezone.utc)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test CA")])
    ca_cert = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=1))
        .not_valid_after(now + dt.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=None,
                decipher_only=None,
            ),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )

    leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, hostname)])
    leaf_cert = (
        x509.CertificateBuilder()
        .subject_name(leaf_name)
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=1))
        .not_valid_after(now + dt.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.DNSName(hostname)]),
            critical=False,
        )
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(leaf_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=None,
                decipher_only=None,
            ),
            critical=True,
        )
        .add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),
            critical=False,
        )
        .sign(ca_key, hashes.SHA256())
    )

    ca_path = tmp_path / "ca.pem"
    cert_path = tmp_path / "server.pem"
    key_path = tmp_path / "server-key.pem"
    ca_path.write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))
    cert_path.write_bytes(leaf_cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        leaf_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )

    server_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_context.load_cert_chain(cert_path, key_path)
    client_context = ssl.create_default_context(cafile=str(ca_path))
    return server_context, client_context


def _return_resolved(value):
    async def resolver(*args, **kwargs):
        return value

    return resolver
