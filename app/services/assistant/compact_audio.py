"""Packet-local IMA ADPCM for negotiated continuous Assistant WebSockets only."""

import audioop
import struct

# Two initial PCM samples seed the predictor and step size. Subsequent bytes
# contain two high-nibble-first IMA codes. No history crosses a mute or socket.
_RAW = 254
_SILENCE = 255
_PREFIX = struct.Struct("<Bhh")


def encode(pcm: bytes) -> bytes:
    if len(pcm) < 8 or len(pcm) % 4 or len(pcm) > 131070:
        return bytes([_RAW]) + pcm
    if not any(pcm):
        return struct.pack("<BH", _SILENCE, len(pcm) // 2)
    first, second = struct.unpack_from("<hh", pcm)
    index = min(88, max(0, (abs(second - first).bit_length() - 3) * 7))
    body, _ = audioop.lin2adpcm(pcm[4:], 2, (second, index))
    return _PREFIX.pack(index, first, second) + body


def decode_mic(packet: bytes) -> bytes:
    """Bound expansion before allocating PCM. Admission charges decoded bytes."""
    if not packet:
        raise ValueError
    tag = packet[0]
    if tag == _RAW and 3 <= len(packet) <= 32769 and len(packet) % 2:
        return packet[1:]
    if tag == _SILENCE and len(packet) == 3:
        samples = int.from_bytes(packet[1:], "little")
        if 0 < samples <= 16384:
            return bytes(2 * samples)
    if tag <= 88 and 6 <= len(packet) <= 8196:
        _, _, second = _PREFIX.unpack_from(packet)
        body, _ = audioop.adpcm2lin(packet[5:], 2, (second, tag))
        return packet[1:5] + body
    raise ValueError
