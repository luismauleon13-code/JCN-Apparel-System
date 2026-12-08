
'use strict';

/* =========================================================
   JCN STUDIO V2 — TRUSTED PNG VALIDATOR
   Phase 1H.3A

   Validates:
   - PNG file signature
   - Maximum encoded file size
   - Image dimensions and pixel count
   - Complete PNG decoding
   - PNG chunk CRC checks

   Server-side only.
========================================================= */

const { PNG } = require('pngjs');

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_DIMENSION = 8192;
const MAX_PIXELS = 16_000_000;

const PNG_SIGNATURE = Buffer.from(
  '89504e470d0a1a0a',
  'hex'
);

function validPngBytes(bytes) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 33 ||
    bytes.length > MAX_BYTES
  ) {
    return false;
  }

  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return false;
  }

  // PNG requires a 13-byte IHDR chunk.
  if (
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    return false;
  }

  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);

  if (
    width < 1 ||
    height < 1 ||
    width > MAX_DIMENSION ||
    height > MAX_DIMENSION ||
    width * height > MAX_PIXELS
  ) {
    return false;
  }

  try {
    const decoded = PNG.sync.read(bytes, {
      checkCRC: true
    });

    if (
      decoded.width !== width ||
      decoded.height !== height ||
      !decoded.data ||
      decoded.data.length !== width * height * 4
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

module.exports = {
  validPngBytes,
  MAX_BYTES,
  MAX_DIMENSION,
  MAX_PIXELS
};
