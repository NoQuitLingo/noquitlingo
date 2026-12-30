"""Generate self-signed SSL certificate for HTTPS."""

from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.backends import default_backend
import argparse
import datetime
import ipaddress

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--lan-ip",
    type=ipaddress.IPv4Address,
    help="Optional LAN address for mobile development",
)
args = parser.parse_args()
names = [
    x509.DNSName("localhost"),
    x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
    x509.IPAddress(ipaddress.IPv4Address("0.0.0.0")),
]
if args.lan_ip is not None:
    names.append(x509.IPAddress(args.lan_ip))

# Generate private key
key = rsa.generate_private_key(
    public_exponent=65537, key_size=2048, backend=default_backend()
)

# Create certificate
subject = issuer = x509.Name(
    [
        x509.NameAttribute(NameOID.COMMON_NAME, "localhost"),
    ]
)

cert = (
    x509.CertificateBuilder()
    .subject_name(subject)
    .issuer_name(issuer)
    .public_key(key.public_key())
    .serial_number(x509.random_serial_number())
    .not_valid_before(datetime.datetime.utcnow())
    .not_valid_after(datetime.datetime.utcnow() + datetime.timedelta(days=365))
    .add_extension(x509.SubjectAlternativeName(names), critical=False)
    .sign(key, hashes.SHA256(), default_backend())
)

# Save key
with open("key.pem", "wb") as f:
    f.write(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )

# Save certificate
with open("cert.pem", "wb") as f:
    f.write(cert.public_bytes(serialization.Encoding.PEM))

print("SSL certificates created: key.pem, cert.pem")
print("Start HTTPS with: ./scripts/dev.ps1 -Https")
print("Local access: https://localhost:8000")
