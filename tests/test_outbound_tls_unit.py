import ssl

import certifi
import pytest

from app.core.outbound_tls import verified_env_tls_context, verified_public_tls_context


def test_verified_trust_tracks_the_effective_ca_source(monkeypatch, tmp_path):
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.delenv("SSL_CERT_DIR", raising=False)
    public = verified_public_tls_context()
    assert verified_env_tls_context() is public

    ca_dir = tmp_path / "empty-ca-directory"
    ca_dir.mkdir()
    monkeypatch.setenv("SSL_CERT_DIR", str(ca_dir))
    directory = verified_env_tls_context()
    assert directory.check_hostname and directory.verify_mode == ssl.CERT_REQUIRED
    assert not directory.get_ca_certs()
    assert verified_env_tls_context() is directory

    # Only this root is trusted, even with a directory override also present.
    root = public.get_ca_certs(binary_form=True)[0]
    ca_file = tmp_path / "one-root.pem"
    ca_file.write_text(ssl.DER_cert_to_PEM_cert(root), encoding="ascii")
    monkeypatch.setenv("SSL_CERT_FILE", str(ca_file))
    custom = verified_env_tls_context()
    assert custom.check_hostname and custom.verify_mode == ssl.CERT_REQUIRED
    assert custom.get_ca_certs(binary_form=True) == [root]
    assert verified_env_tls_context() is custom
    assert verified_public_tls_context() is public

    monkeypatch.setenv("SSL_CERT_FILE", str(tmp_path / "missing.pem"))
    with pytest.raises(FileNotFoundError):
        verified_env_tls_context()

    monkeypatch.setenv("SSL_CERT_FILE", certifi.where())
    assert verified_env_tls_context() is public
