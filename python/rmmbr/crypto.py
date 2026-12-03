import base64
from hashlib import sha256
import os
from typing import Union

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

__all__ = [
    "encryptor_from_key",
    "privacy_preserving_hash",
    "encrypt",
    "decrypt",
    "Encryptor",
]

_V2_VERSION_PREFIX = b"v2:"
_V2_PREFIX = b"v2:aes256gcm:"
_V2_NONCE_BYTES = 12
_V2_TAG_BYTES = 16
_V2_HKDF_INFO = b"rmmbr-aes-256-gcm-v2"
_V2_AAD = b"rmmbr:v2:AES-256-GCM"


def _decode_key_bytes(key: Union[bytes, str]) -> bytes:
    key_bytes = key.encode("ascii") if isinstance(key, str) else bytes(key)
    key_bytes = key_bytes.strip()
    padding = (-len(key_bytes)) % 4
    if padding:
        key_bytes += b"=" * padding
    # Accept both base64url (-, _) and standard base64 (+, /) keys.
    std_b64 = key_bytes.replace(b"-", b"+").replace(b"_", b"/")
    raw_key = base64.b64decode(std_b64, validate=True)
    if len(raw_key) != 32:
        raise ValueError(
            "Encryption key must decode to 32 bytes (base64 or base64url)."
        )
    return raw_key


class Encryptor:
    """Encrypts new values with AES-256-GCM (v2) and decrypts both v2 and legacy v1 Fernet."""

    def __init__(self, key: Union[bytes, str]):
        raw_key = _decode_key_bytes(key)
        derived_key = HKDF(
            algorithm=hashes.SHA256(),
            length=32,
            salt=None,
            info=_V2_HKDF_INFO,
        ).derive(raw_key)
        self._aesgcm = AESGCM(derived_key)
        # Legacy v1 fallback: Fernet (AES-128-CBC + HMAC-SHA256).
        self._legacy_fernet = Fernet(base64.urlsafe_b64encode(raw_key))

    def encrypt(self, data: bytes) -> bytes:
        nonce = os.urandom(_V2_NONCE_BYTES)
        ciphertext = self._aesgcm.encrypt(nonce, data, _V2_AAD)
        encoded = base64.urlsafe_b64encode(nonce + ciphertext)
        return _V2_PREFIX + encoded

    def decrypt(self, token: bytes) -> bytes:
        if token.startswith(_V2_PREFIX):
            encoded = token[len(_V2_PREFIX) :]
            if b"+" in encoded or b"/" in encoded:
                raise ValueError("Invalid base64url encoding in v2 payload")
            std_b64 = encoded.replace(b"-", b"+").replace(b"_", b"/")
            raw = base64.b64decode(std_b64, validate=True)
            if len(raw) < _V2_NONCE_BYTES + _V2_TAG_BYTES:
                raise ValueError("Invalid v2 AES-256-GCM payload")
            nonce = raw[:_V2_NONCE_BYTES]
            ciphertext = raw[_V2_NONCE_BYTES:]
            return self._aesgcm.decrypt(nonce, ciphertext, _V2_AAD)
        if token.startswith(_V2_VERSION_PREFIX):
            raise ValueError("Unsupported encrypted payload format")
        # Legacy v1 fallback: Fernet (AES-128-CBC + HMAC-SHA256).
        # Tracked for removal in https://github.com/uriva/rmmbr/issues/45.
        return self._legacy_fernet.decrypt(token)


encryptor_from_key = Encryptor


def privacy_preserving_hash(salt: bytes, data: str) -> str:
    return sha256(data.encode() + salt).hexdigest()


def encrypt(encryptor: Encryptor, data: str) -> str:
    return encryptor.encrypt(data.encode()).decode("ascii")


def decrypt(encryptor: Encryptor, data: str) -> str:
    return encryptor.decrypt(data.encode()).decode()
