import { ApiError } from './api';
import { getMobileToken, isNativePlatform, resolveApiUrl } from './platform';
import { getActiveViewYear } from './yearContext';

export interface FetchedBlobResult {
  blob: Blob;
  filename: string | null;
  contentType: string;
}

export interface SaveOrOpenResult {
  nativeMethod?: 'opened' | 'shared' | 'saved';
  locationLabel?: string;
}

export function extractFilenameFromContentDisposition(disposition: string | null): string | null {
  if (!disposition) return null;

  // Prefer RFC 5987 filename*=UTF-8''...
  const starMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i.exec(disposition);
  if (starMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(starMatch[1].trim().replace(/^"(.*)"$/, '$1'));
      if (decoded.trim()) return decoded.trim();
    } catch {
      // Fall through to plain filename
    }
  }

  const quotedMatch = /filename\s*=\s*"([^"]+)"/i.exec(disposition);
  if (quotedMatch?.[1]?.trim()) return quotedMatch[1].trim();

  const plainMatch = /filename\s*=\s*([^;\s]+)/i.exec(disposition);
  if (plainMatch?.[1]?.trim()) return plainMatch[1].trim().replace(/^"(.*)"$/, '$1');

  return null;
}

export function sanitizeNativeFilename(raw: string | null | undefined, fallback: string): string {
  const safeFallback = fallback.trim() || 'download';
  const base = (raw ?? '')
    .split(/[\\/]/g)
    .pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.\.+/g, '.')
    .replace(/[^a-zA-Z0-9._ -]+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 120);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return safeFallback;
  }
  return cleaned;
}

export function buildAuthenticatedHeaders(initHeaders?: HeadersInit): Headers {
  const headers = new Headers(initHeaders);
  const viewYear = getActiveViewYear();
  if (viewYear && !headers.has('X-Fams-View-Year')) {
    headers.set('X-Fams-View-Year', viewYear);
  }
  if (isNativePlatform()) {
    headers.set('X-Fams-Client', 'capacitor');
    const token = getMobileToken();
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }
  return headers;
}

/**
 * Fetches a binary resource (PDF, backup archive, APK) from the FAMS server.
 * On web, uses same-origin cookies and relative paths unchanged.
 * On native Capacitor, resolves against the configured HTTPS server URL and sends the Bearer token.
 */
export async function apiFetchBlob(
  path: string,
  init: RequestInit = {},
): Promise<FetchedBlobResult> {
  const nativeMode = isNativePlatform();
  const headers = buildAuthenticatedHeaders(init.headers);
  const url = resolveApiUrl(path);

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      credentials: nativeMode ? 'omit' : 'same-origin',
    });
  } catch {
    throw new ApiError(
      'Unable to reach the FAMS HTTPS server. Confirm the server is running and reachable over your network.',
      0,
      'NETWORK_ERROR',
    );
  }

  if (!response.ok) {
    let message = `Download failed with status ${response.status}.`;
    let code = 'HTTP_ERROR';
    try {
      const ct = response.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = (await response.json()) as { error?: string; code?: string };
        if (typeof data.error === 'string' && data.error.trim()) {
          message = data.error;
        }
        if (typeof data.code === 'string' && data.code.trim()) {
          code = data.code;
        }
      }
    } catch {
      // Keep default status message
    }
    throw new ApiError(message, response.status, code);
  }

  const blob = await response.blob();
  const filename = extractFilenameFromContentDisposition(response.headers.get('content-disposition'));
  const contentType = response.headers.get('content-type') || blob.type || 'application/octet-stream';
  return { blob, filename, contentType };
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Could not encode file for device storage.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Could not read downloaded file.'));
    reader.readAsDataURL(blob);
  });
}

function triggerWebBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Saves a Blob to the device.
 * - On web: standard browser <a download> blob download (unchanged).
 * - On native Capacitor: writes via @capacitor/filesystem and opens with the device viewer
 *   (@capacitor-community/file-opener) or shares via @capacitor/share.
 */
export async function downloadBlob(
  blob: Blob,
  filename: string,
  mimeType = 'application/octet-stream',
  options: {
    openAfterSave?: boolean;
    saveToDocuments?: boolean;
    title?: string;
    preferShare?: boolean;
  } = {},
): Promise<SaveOrOpenResult> {
  const safeName = sanitizeNativeFilename(filename, 'download');
  if (!isNativePlatform()) {
    triggerWebBlobDownload(blob, safeName);
    return {};
  }

  const [{ Directory, Filesystem }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share'),
  ]);

  const base64Data = await blobToBase64(blob);
  const useDocuments = Boolean(options.saveToDocuments);
  const targetPath = useDocuments ? `FAMS/${safeName}` : `fams-downloads/${safeName}`;

  let fileUri: string;
  let locationLabel: string;
  if (useDocuments) {
    try {
      const saved = await Filesystem.writeFile({
        path: targetPath,
        data: base64Data,
        directory: Directory.Documents,
        recursive: true,
      });
      fileUri = saved.uri;
      locationLabel = `Documents/FAMS/${safeName}`;
    } catch {
      const fallback = await Filesystem.writeFile({
        path: `fams-downloads/${safeName}`,
        data: base64Data,
        directory: Directory.Cache,
        recursive: true,
      });
      fileUri = fallback.uri;
      locationLabel = safeName;
    }
  } else {
    const saved = await Filesystem.writeFile({
      path: targetPath,
      data: base64Data,
      directory: Directory.Cache,
      recursive: true,
    });
    fileUri = saved.uri;
    locationLabel = safeName;
  }

  if (options.openAfterSave && !options.preferShare) {
    try {
      const { FileOpener } = await import('@capacitor-community/file-opener');
      await FileOpener.open({
        filePath: fileUri,
        contentType: mimeType,
        openWithDefault: false,
      });
      return { nativeMethod: 'opened', locationLabel };
    } catch {
      // No app registered for direct open or chooser failed; fall back to share sheet
    }
  }

  try {
    await Share.share({
      title: options.title ?? safeName,
      url: fileUri,
      dialogTitle: options.title ?? safeName,
    });
    return { nativeMethod: 'shared', locationLabel };
  } catch {
    // User dismissed share sheet or share unavailable; file is already written
    return { nativeMethod: 'saved', locationLabel };
  }
}
