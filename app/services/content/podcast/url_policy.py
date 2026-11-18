from __future__ import annotations

import asyncio
import ipaddress
import socket
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from urllib.parse import SplitResult, urlsplit, urlunsplit


_MAX_EXTERNAL_URL_LENGTH = 4096
_BLOCKED_HOST_SUFFIXES = (".local", ".localhost", ".internal")
_PROXY_FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")
_PRIVATE_FEED_IPV4_NETWORKS = tuple(
    ipaddress.ip_network(network)
    for network in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)
_PRIVATE_FEED_IPV6_NETWORK = ipaddress.ip_network("fc00::/7")


class UnsafePodcastUrlError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class ValidatedPodcastUrl:
    value: str
    identity: str


@dataclass(frozen=True, slots=True)
class PinnedPodcastTarget:
    """One validated address used as the actual TCP destination."""

    address: str
    connect_url: str
    host_header: str
    server_hostname: str


@dataclass(frozen=True, slots=True)
class ResolvedPodcastUrl:
    """A logical URL plus the exact addresses approved for this request."""

    validated: ValidatedPodcastUrl
    targets: tuple[PinnedPodcastTarget, ...]


PodcastDnsResolver = Callable[[str], Sequence[tuple]]
PodcastDnsNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network


def _is_proxy_fake_ip(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    return (
        isinstance(address, ipaddress.IPv4Address) and address in _PROXY_FAKE_IP_NETWORK
    )


def _is_explicit_private_feed_address(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    if address.is_loopback:
        return True
    if isinstance(address, ipaddress.IPv4Address):
        return any(address in network for network in _PRIVATE_FEED_IPV4_NETWORKS)
    return address in _PRIVATE_FEED_IPV6_NETWORK


def _is_allowed_resolved_address(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
    *,
    allow_private_feed: bool,
    allow_proxy_fake_ip: bool,
    trusted_dns_cidrs: Sequence[PodcastDnsNetwork] = (),
) -> bool:
    # IPv4-mapped IPv6 must not hide a hard-blocked destination in a trusted CIDR.
    safety_address = (
        address.ipv4_mapped or address
        if isinstance(address, ipaddress.IPv6Address)
        else address
    )
    # Link-local space includes common cloud metadata endpoints. It remains
    # blocked even when an operator opts into RFC1918/ULA/loopback RSS feeds.
    if (
        safety_address.is_unspecified
        or safety_address.is_multicast
        or safety_address.is_link_local
    ):
        return False
    # CIDRs only widen DNS trust, never the separate private-feed loopback opt-in.
    if not safety_address.is_loopback and any(
        address in network for network in trusted_dns_cidrs
    ):
        return True
    if allow_proxy_fake_ip and _is_proxy_fake_ip(address):
        return True
    if address.is_global:
        return True
    return allow_private_feed and _is_explicit_private_feed_address(address)


def _parse_http_url(value: str, *, allow_private: bool = False) -> SplitResult:
    if not isinstance(value, str):
        raise UnsafePodcastUrlError("Podcast URL must be a string")
    normalized = value.strip()
    if not normalized or len(normalized) > _MAX_EXTERNAL_URL_LENGTH:
        raise UnsafePodcastUrlError("Podcast URL is empty or too long")
    try:
        parsed = urlsplit(normalized)
        port = parsed.port
    except ValueError as exc:
        raise UnsafePodcastUrlError("Podcast URL is malformed") from exc
    if parsed.scheme.lower() not in {"http", "https"}:
        raise UnsafePodcastUrlError("Podcast URL must use HTTP or HTTPS")
    if not parsed.hostname:
        raise UnsafePodcastUrlError("Podcast URL must include a host")
    if parsed.username is not None or parsed.password is not None:
        raise UnsafePodcastUrlError("Podcast URL must not include credentials")
    if port is not None and not 1 <= port <= 65535:
        raise UnsafePodcastUrlError("Podcast URL contains an invalid port")

    host = parsed.hostname.rstrip(".").lower()
    if not allow_private and (
        host in {"localhost", "localhost.localdomain"}
        or host.endswith(_BLOCKED_HOST_SUFFIXES)
    ):
        raise UnsafePodcastUrlError("Podcast URL host is not public")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if address is not None and not _is_allowed_resolved_address(
        address,
        allow_private_feed=allow_private,
        # A literal 198.18/15 target is never accepted. The exception is only
        # for a domain resolved by an explicitly configured trusted proxy.
        allow_proxy_fake_ip=False,
    ):
        raise UnsafePodcastUrlError("Podcast URL address is not allowed")
    return parsed


def _normalized_hostname(parsed: SplitResult) -> str:
    host = (parsed.hostname or "").rstrip(".").lower()
    try:
        return host.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise UnsafePodcastUrlError("Podcast URL host is malformed") from exc


def _authority_host(host: str) -> str:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return host
    return f"[{address.compressed}]" if address.version == 6 else address.compressed


def _host_header(parsed: SplitResult, host: str) -> str:
    scheme = parsed.scheme.lower()
    port = parsed.port
    default_port = (scheme == "http" and port in {None, 80}) or (
        scheme == "https" and port in {None, 443}
    )
    authority = _authority_host(host)
    return authority if default_port else f"{authority}:{port}"


def normalize_podcast_url_identity(
    value: str,
    *,
    allow_private: bool = False,
) -> str:
    parsed = _parse_http_url(value, allow_private=allow_private)
    scheme = parsed.scheme.lower()
    host = _normalized_hostname(parsed)
    port = parsed.port
    default_port = (scheme == "http" and port == 80) or (
        scheme == "https" and port == 443
    )
    netloc = (
        _authority_host(host)
        if port is None or default_port
        else f"{_authority_host(host)}:{port}"
    )
    path = parsed.path or "/"
    return urlunsplit((scheme, netloc, path, parsed.query, ""))


def validate_podcast_url(
    value: str,
    *,
    allow_private: bool = False,
) -> ValidatedPodcastUrl:
    parsed = _parse_http_url(value, allow_private=allow_private)
    sanitized = urlunsplit(
        (
            parsed.scheme.lower(),
            parsed.netloc,
            parsed.path,
            parsed.query,
            "",
        )
    )
    return ValidatedPodcastUrl(
        value=sanitized,
        identity=normalize_podcast_url_identity(
            sanitized,
            allow_private=allow_private,
        ),
    )


def _default_dns_resolver(hostname: str) -> Sequence[tuple]:
    return socket.getaddrinfo(
        hostname,
        None,
        type=socket.SOCK_STREAM,
        proto=socket.IPPROTO_TCP,
    )


def _build_connect_url(
    parsed: SplitResult,
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> str:
    scheme = parsed.scheme.lower()
    port = parsed.port
    authority = _authority_host(address.compressed)
    if port is not None:
        authority = f"{authority}:{port}"
    return urlunsplit(
        (
            scheme,
            authority,
            parsed.path,
            parsed.query,
            "",
        )
    )


async def resolve_podcast_url(
    value: str,
    *,
    allow_private_feed: bool = False,
    proxy_configured: bool = False,
    trusted_dns_cidrs: Sequence[PodcastDnsNetwork] = (),
    resolver: PodcastDnsResolver | None = None,
) -> ResolvedPodcastUrl:
    """Resolve once, validate every answer, and return TCP-pinned targets.

    An explicit proxy trusts domain DNS answers in the 198.18/15 fake-IP range.
    Operator-supplied CIDRs can also trust domain DNS answers for system routing,
    without a proxy. Neither exception permits unsafe literal IPs or overrides
    hard-blocked destinations. The approved address is still the pinned target;
    ambient proxy variables are intentionally outside this policy.
    """

    validated = validate_podcast_url(value, allow_private=allow_private_feed)
    parsed = urlsplit(validated.value)
    hostname = _normalized_hostname(parsed)
    try:
        literal_address = ipaddress.ip_address(hostname)
    except ValueError:
        literal_address = None

    if literal_address is not None:
        addresses = [literal_address]
    else:
        resolve = resolver or _default_dns_resolver
        try:
            infos = await asyncio.to_thread(resolve, hostname)
        except OSError as exc:
            raise UnsafePodcastUrlError(
                "Podcast URL host could not be resolved"
            ) from exc
        if not infos:
            raise UnsafePodcastUrlError("Podcast URL host could not be resolved")

        addresses = []
        seen: set[str] = set()
        for info in infos:
            try:
                address = ipaddress.ip_address(info[4][0])
            except (IndexError, TypeError, ValueError) as exc:
                raise UnsafePodcastUrlError(
                    "Podcast URL resolved unexpectedly"
                ) from exc
            key = address.compressed
            if key not in seen:
                seen.add(key)
                addresses.append(address)

    if not addresses:
        raise UnsafePodcastUrlError("Podcast URL host could not be resolved")

    for address in addresses:
        if not _is_allowed_resolved_address(
            address,
            allow_private_feed=allow_private_feed,
            allow_proxy_fake_ip=(proxy_configured and literal_address is None),
            trusted_dns_cidrs=trusted_dns_cidrs if literal_address is None else (),
        ):
            raise UnsafePodcastUrlError("Podcast URL resolved to a disallowed address")

    logical_host_header = _host_header(parsed, hostname)
    targets = tuple(
        PinnedPodcastTarget(
            address=address.compressed,
            connect_url=_build_connect_url(parsed, address),
            host_header=logical_host_header,
            server_hostname=hostname,
        )
        for address in addresses
    )
    return ResolvedPodcastUrl(validated=validated, targets=targets)
