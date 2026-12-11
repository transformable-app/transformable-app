import QRCode from 'qrcode';

// Keep the original v1 bundle as the payload so existing mobile validation applies.
export function pairingQr(bundle) {
  return textQr(JSON.stringify(bundle));
}

export function textQr(text) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const margin = 4;
  let path = '';
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (modules.get(y, x)) path += `M${x + margin} ${y + margin}h1v1h-1z`;
    }
  }
  return { size: modules.size + margin * 2, path };
}
