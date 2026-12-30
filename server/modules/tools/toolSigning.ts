import crypto from 'node:crypto';

export const DEFAULT_SIGNED_URL_TTL_SECONDS = 15 * 60; // 15 minutes

export interface ToolLaunchTokenPayload {
  toolId: string;
  versionId: string;
  userId: string;
  exp: number; // epoch ms
  allowCapacitorParent?: boolean;
}

function getDefaultSecret(): Buffer {
  const envSecret = process.env.TOOL_SIGNING_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  return ephemeralSecret;
}

const ephemeralSecret = crypto.randomBytes(32);

export function createToolLaunchToken(
  payload: Omit<ToolLaunchTokenPayload, 'exp'>,
  options: { ttlSeconds?: number; secret?: Buffer; nowMs?: number } = {},
): { token: string; expiresAt: string } {
  const secret = options.secret ?? getDefaultSecret();
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
  const nowMs = options.nowMs ?? Date.now();
  const exp = nowMs + ttlSeconds * 1000;

  const fullPayload: ToolLaunchTokenPayload = {
    toolId: payload.toolId,
    versionId: payload.versionId,
    userId: payload.userId,
    exp,
    ...(payload.allowCapacitorParent ? { allowCapacitorParent: true } : {}),
  };

  const encodedPayload = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyToolLaunchToken(
  token: string,
  options: { secret?: Buffer; nowMs?: number } = {},
):
  | { ok: true; payload: ToolLaunchTokenPayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' } {
  if (!token || typeof token !== 'string' || token.length > 1024) {
    return { ok: false, reason: 'malformed' };
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'malformed' };
  }
  const [encodedPayload, providedSig] = parts;
  const secret = options.secret ?? getDefaultSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(encodedPayload).digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, reason: 'malformed' };
  }
  const p = parsed as Record<string, unknown>;
  if (
    typeof p.toolId !== 'string' ||
    typeof p.versionId !== 'string' ||
    typeof p.userId !== 'string' ||
    typeof p.exp !== 'number' ||
    !Number.isFinite(p.exp)
  ) {
    return { ok: false, reason: 'malformed' };
  }

  const nowMs = options.nowMs ?? Date.now();
  if (nowMs >= p.exp) {
    return { ok: false, reason: 'expired' };
  }

  return {
    ok: true,
    payload: {
      toolId: p.toolId,
      versionId: p.versionId,
      userId: p.userId,
      exp: p.exp,
      ...(p.allowCapacitorParent === true ? { allowCapacitorParent: true } : {}),
    },
  };
}

/**
 * Builds the strict Content-Security-Policy header for every sandboxed tool response.
 * Includes `sandbox allow-scripts allow-downloads allow-modals` (never allow-same-origin),
 * scopes asset loads strictly to the signed path prefix, and blocks all network calls.
 * When launched from an exact Capacitor origin, allows framing strictly from those app origins.
 */
export function buildSandboxCspHeader(
  sandboxPrefixUrl: string,
  options: { allowCapacitorParent?: boolean } = {},
): string {
  const frameAncestors = options.allowCapacitorParent
    ? "frame-ancestors 'self' https://localhost capacitor://localhost"
    : "frame-ancestors 'self'";
  return [
    'sandbox allow-scripts allow-downloads allow-modals',
    "default-src 'none'",
    `script-src ${sandboxPrefixUrl} 'unsafe-inline' 'unsafe-eval'`,
    `style-src ${sandboxPrefixUrl} 'unsafe-inline'`,
    `img-src ${sandboxPrefixUrl} data: blob:`,
    `media-src ${sandboxPrefixUrl} data: blob:`,
    `font-src ${sandboxPrefixUrl} data:`,
    `worker-src ${sandboxPrefixUrl} blob:`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    frameAncestors,
  ].join('; ');
}

function escapeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Injects a synchronous localStorage shim backed by postMessage to the parent FAMS page.
 * Works inside opaque-origin sandboxed iframes (without allow-same-origin or cookies).
 */
export function injectLocalStorageShim(
  html: string,
  options: {
    initialData: Record<string, string>;
    bridgeId: string;
    maxKeyLength?: number;
    maxValueBytes?: number;
    maxTotalBytes?: number;
    maxKeys?: number;
  },
): string {
  const safeDataJson = escapeJsonForInlineScript(options.initialData);
  const safeBridgeJson = escapeJsonForInlineScript(options.bridgeId);
  const maxKeys = options.maxKeys ?? 100;
  const maxKeyLen = options.maxKeyLength ?? 200;
  const maxValBytes = options.maxValueBytes ?? 64 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 512 * 1024;

  const shimScript = `<script>(function(){
"use strict";
var BRIDGE=${safeBridgeJson};
var MAX_KEYS=${maxKeys};
var MAX_KEY_LEN=${maxKeyLen};
var MAX_VAL_BYTES=${maxValBytes};
var MAX_TOTAL_BYTES=${maxTotalBytes};
var store=Object.create(null);
var init=${safeDataJson};
if(init&&typeof init==="object"){
  Object.keys(init).forEach(function(k){
    if(typeof init[k]==="string"){store[k]=init[k];}
  });
}
function byteLen(s){
  try{return new TextEncoder().encode(String(s)).length;}catch(_){return String(s).length*2;}
}
function totalBytes(){
  try{return byteLen(JSON.stringify(store));}catch(_){return 0;}
}
function notify(action,key,value){
  try{
    if(window.parent&&window.parent!==window){
      window.parent.postMessage({
        source:"fams-tool-storage",
        bridgeId:BRIDGE,
        action:action,
        key:key,
        value:value
      },"*");
    }
  }catch(_){}
}
var shim={
  get length(){return Object.keys(store).length;},
  key:function(i){var k=Object.keys(store);return i>=0&&i<k.length?k[i]:null;},
  getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(store,k)?store[k]:null;},
  setItem:function(k,v){
    k=String(k);v=String(v);
    if(!k||k.length>MAX_KEY_LEN)throw new Error("Key length limit exceeded");
    if(byteLen(v)>MAX_VAL_BYTES)throw new Error("Value size limit exceeded");
    var exists=Object.prototype.hasOwnProperty.call(store,k);
    if(!exists&&Object.keys(store).length>=MAX_KEYS)throw new Error("Storage key limit exceeded");
    var prev=exists?store[k]:undefined;
    store[k]=v;
    if(totalBytes()>MAX_TOTAL_BYTES){
      if(exists){store[k]=prev;}else{delete store[k];}
      throw new Error("Tool storage quota exceeded");
    }
    notify("set",k,v);
  },
  removeItem:function(k){
    k=String(k);
    if(Object.prototype.hasOwnProperty.call(store,k)){
      delete store[k];
      notify("remove",k,null);
    }
  },
  clear:function(){
    store=Object.create(null);
    notify("clear",null,null);
  }
};
try{Object.defineProperty(window,"localStorage",{value:shim,configurable:false,enumerable:true});}catch(_){try{window.localStorage=shim;}catch(__){}}
})();</script>`;

  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headMatch && headMatch.index !== undefined) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${shimScript}${html.slice(insertAt)}`;
  }
  const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(html);
  if (htmlMatch && htmlMatch.index !== undefined) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, insertAt)}<head>${shimScript}</head>${html.slice(insertAt)}`;
  }
  const doctypeMatch = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctypeMatch) {
    const insertAt = doctypeMatch[0].length;
    return `${html.slice(0, insertAt)}${shimScript}${html.slice(insertAt)}`;
  }
  return `${shimScript}${html}`;
}
