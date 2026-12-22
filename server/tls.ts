import fs from 'node:fs';
import path from 'node:path';

export interface TlsCredentials {
  cert: Buffer;
  key: Buffer;
  certFile: string;
  keyFile: string;
}

export function loadTlsCredentials(certsDir: string): TlsCredentials {
  const resolvedDir = path.resolve(certsDir);
  const certFile = path.join(resolvedDir, 'cert.pem');
  const keyFile = path.join(resolvedDir, 'key.pem');

  if (!fs.existsSync(resolvedDir)) {
    throw new Error(
      `HTTPS certificate directory not found: ${resolvedDir}\n` +
        'FAMS requires direct HTTPS and will NEVER fall back to HTTP.\n' +
        'Generate cert.pem and key.pem (for example using mkcert or OpenSSL) and set CERTS_DIR to that absolute host path.',
    );
  }

  const missing: string[] = [];
  if (!fs.existsSync(certFile)) missing.push(certFile);
  if (!fs.existsSync(keyFile)) missing.push(keyFile);

  if (missing.length > 0) {
    throw new Error(
      `Missing required HTTPS certificate file(s):\n  - ${missing.join('\n  - ')}\n` +
        'FAMS requires both cert.pem and key.pem and will NEVER fall back to HTTP.\n' +
        'See README.md for instructions on generating LAN certificates and mounting CERTS_DIR read-only.',
    );
  }

  let cert: Buffer;
  let key: Buffer;
  try {
    cert = fs.readFileSync(certFile);
    key = fs.readFileSync(keyFile);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Unable to read HTTPS certificate files in ${resolvedDir}: ${message}\n` +
        'Ensure cert.pem and key.pem are readable by the app container user.',
    );
  }

  const certText = cert.toString('utf8');
  const keyText = key.toString('utf8');

  if (!certText.includes('BEGIN CERTIFICATE')) {
    throw new Error(`Invalid TLS certificate format in ${certFile}: missing PEM CERTIFICATE header.`);
  }
  if (!keyText.includes('PRIVATE KEY')) {
    throw new Error(`Invalid TLS private key format in ${keyFile}: missing PEM PRIVATE KEY header.`);
  }

  return { cert, key, certFile, keyFile };
}
