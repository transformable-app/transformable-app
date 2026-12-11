import assert from 'node:assert/strict';
import { test } from 'node:test';
import jsQR from 'jsqr';
import { pairingQr, textQr } from './pairingQr.js';

// Decode the actual SVG path into pixels, including its quiet zone.
function decode(bundle, generate = pairingQr) {
  const { size, path } = generate(bundle);
  const scale = 6, width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const match of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
      const at = ((Number(match[2]) * scale + y) * width + Number(match[1]) * scale + x) * 4;
      pixels[at] = pixels[at + 1] = pixels[at + 2] = 0;
    }
  }
  return jsQR(pixels, width, width)?.data;
}
const bundle = { protocol: 'transformable-remote-v1', hostId: 'host-uuid', fingerprint: 'a'.repeat(64),
  urls: ['https://192.168.1.20:47832', 'https://100.100.10.20:47832'], invitation: 'single-use-secret', expiresAt: 1795395900000 };

test('mobile Beta QR decodes to the raw TestFlight URL', () => {
  const url = 'https://testflight.apple.com/join/fXQMPsxP';
  assert.equal(decode(url, textQr), url);
});

test('desktop QR decodes to the exact v1 mobile pairing bundle', () => {
  assert.equal(decode(bundle), JSON.stringify(bundle));
});
test('desktop QR preserves all addresses on hosts with multiple interfaces', () => {
  const multiple = { ...bundle, urls: Array.from({ length: 16 }, (_, i) => `https://192.168.${i}.20:47832`) };
  assert.deepEqual(JSON.parse(decode(multiple)), multiple);
});
test('oversized QR payload fails for the UI to offer JSON copy', () => {
  assert.throws(() => pairingQr({ ...bundle, urls: ['https://' + 'a'.repeat(4000)] }));
});
