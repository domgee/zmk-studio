const CRC_BYTES = 4;

const TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let value = i;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }

  return value;
});

// The CRC-32 of zlib and of the firmware's crc32_ieee
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

// Tell whether a record ends with the CRC of the bytes before it, as the firmware writes it
export function isRecordIntact(record: Uint8Array): boolean {
  const length = record.length - CRC_BYTES;
  if (length <= 0) {
    return false;
  }

  const view = new DataView(record.buffer, record.byteOffset, record.length);
  return view.getUint32(length, true) === crc32(record.subarray(0, length));
}
