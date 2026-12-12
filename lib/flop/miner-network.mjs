// All signed-session HTTP uses the same TLS client. DNS is resolved once per
// connection and the checked address is supplied to TLS without changing SNI.
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP, Socket } from 'node:net';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const trustedSocketScope = new AsyncLocalStorage();

// The SDK cannot fall back to an unguarded HTTP client. RPC setup is the only
// separate network scope and is invoked by the caller with the fixed chain URL.
export function installSdkHttpBoundary(fetch) {
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const scope = trustedSocketScope.getStore();
    if (scope !== true) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      const options = typeof first === 'number' ? { port: first, host: args[1] } : first;
      if (!scope || options?.host !== scope.host || Number(options.port) !== scope.port || options.path) {
        throw Error('Ungoverned SDK socket blocked');
      }
    }
    return Reflect.apply(connect, this, args);
  };
  Object.defineProperty(globalThis, 'fetch', { value: fetch, writable: false, configurable: false });
}
export function connectFixedRpc(endpoint, connect) {
  const url = new URL(endpoint);
  if (url.protocol !== 'wss:' || !endpointOrigin('https://' + url.host)) throw Error('Invalid fixed RPC destination');
  return trustedSocketScope.run({ host: url.hostname, port: 443 }, connect);
}

const MAX_BYTES = 4_000_000;
const excludedV4 = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
  [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 24], [0xc0000200, 24],
  [0xc0586300, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24],
  [0xcb007100, 24], [0xe0000000, 3],
];

export function publicAddress(address) {
  if (isIP(address) === 4) {
    const value = address.split('.').reduce((n, part) => (n << 8) | Number(part), 0) >>> 0;
    return !excludedV4.some(([network, prefix]) => value >>> (32 - prefix) === network >>> (32 - prefix));
  }
  if (isIP(address) !== 6 || address.includes('%')) return false;
  // Only global unicast. Exclude IETF special assignments, transition ranges
  // and documentation. Mapped IPv4, ULA, link-local and NAT64 are outside /3.
  const [first, second = '0'] = address.split(':');
  const a = parseInt(first, 16), b = parseInt(second || '0', 16);
  return a >= 0x2000 && a < 0x4000 &&
    !(a === 0x2001 && (b < 0x200 || b === 0xdb8)) &&
    a !== 0x2002 && (a & 0xfff0) !== 0x3ff0;
}

// One stable label per failure, for diagnostics only. A label never
// authorizes anything; it only explains why a source was not usable.
const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'ENODATA', 'ESERVFAIL', 'ENOTIMP', 'EREFUSED']);
const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ECONNABORTED', 'UND_ERR_SOCKET']);
const TLS_CODE = /^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|HOSTNAME_MISMATCH$|ERR_OSSL_)/;
export function failureKind(error) {
  const status = Number(error?.status);
  if (Number.isInteger(status) && status >= 400 && status <= 599) return 'http-' + status;
  const code = String(error?.code ?? error?.cause?.code ?? '');
  if (code === 'GUIDE_DNS_NON_PUBLIC') return 'dns-non-public';
  if (code === 'GUIDE_HTTP_POLICY') return 'policy-blocked';
  if (code === 'GUIDE_HTTP_REDIRECT') return 'redirect-blocked';
  if (code === 'GUIDE_HTTP_SIZE' || /too large/i.test(String(error?.message))) return 'response-too-large';
  if (['TimeoutError', 'AbortError'].includes(error?.name) || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'timeout';
  if (DNS_CODES.has(code)) return 'dns';
  if (TLS_CODE.test(code)) return 'tls';
  if (CONNECTION_CODES.has(code)) return 'connection';
  if (error?.name === 'SyntaxError') return 'invalid-json';
  return 'request-failed';
}

export function endpointOrigin(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (value !== url.origin || url.protocol !== 'https:' || url.port ||
        host.endsWith('.') || !host.includes('.') || isIP(host) ||
        /(?:^|\.)(?:localhost|local|internal|home\.arpa|onion)$/.test(host)) return null;
    return url.origin;
  } catch { return null; }
}

export async function pinnedAddress(host, resolve = lookup) {
  const records = await resolve(host, { all: true, verbatim: true });
  if (!records.length || records.some(({ address, family }) => isIP(address) !== family || !publicAddress(address))) {
    throw Object.assign(Error('Endpoint DNS includes a non-public address'), { code: 'GUIDE_DNS_NON_PUBLIC' });
  }
  return records.find(record => record.family === 4) ?? records[0];
}

export function boundedFetch(authorize, { resolve = lookup, connect = request, observe = () => {} } = {}) {
  return async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (!endpointOrigin(url.origin) || url.username || url.password || url.hash ||
        !authorize(url, req.method) || !['GET', 'POST', 'HEAD'].includes(req.method)) {
      throw Object.assign(Error('HTTP destination is outside the signed-session policy'), { code: 'GUIDE_HTTP_POLICY' });
    }
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(req.method === 'GET' ? 12_000 : 180_000)]);
    const abortable = operation => {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        Promise.resolve().then(operation).then(resolve, reject)
          .finally(() => signal.removeEventListener('abort', abort));
      });
    };
    const address = await abortable(() => pinnedAddress(url.hostname, resolve));
    const headers = Object.fromEntries(req.headers);
    for (const name of ['host', 'connection', 'proxy-authorization', 'transfer-encoding', 'content-length', 'accept-encoding']) delete headers[name];
    headers['accept-encoding'] = 'identity';
    let body;
    if (req.body) {
      const chunks = [];
      let size = 0;
      const reader = req.body.getReader();
      try {
        for (;;) {
          const { done, value } = await abortable(() => reader.read());
          if (done) break;
          if ((size += value.byteLength) > MAX_BYTES) throw Error('HTTP request too large');
          chunks.push(Buffer.from(value));
        }
      } catch (error) { void reader.cancel().catch(() => {}); throw error; }
      body = Buffer.concat(chunks);
      headers['content-length'] = String(body.length);
    }
    return new Promise((resolveResponse, reject) => {
      const transport = trustedSocketScope.run(true, () => connect(url, {
        method: req.method, headers, signal, agent: false, autoSelectFamily: false,
        family: address.family,
        lookup: (_host, _options, done) => done(null, address.address, address.family),
      }, response => {
        const status = response.statusCode;
        try { observe(url, status); } catch { /* Observability must not change transport behavior. */ }
        if (!Number.isInteger(status) || status < 200 || status > 599) {
          response.destroy();
          reject(Error('Invalid HTTP response status'));
          return;
        }
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(Object.assign(Error('HTTP redirect blocked'), { code: 'GUIDE_HTTP_REDIRECT', status }));
          return;
        }
        if (Number(response.headers['content-length']) > MAX_BYTES ||
            (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
          response.destroy();
          reject(Object.assign(Error('HTTP response exceeds size or encoding policy'), { code: 'GUIDE_HTTP_SIZE' }));
          return;
        }
        if (req.method === 'HEAD' || status === 204 || status === 205) {
          response.destroy();
          resolveResponse(new Response(null, { status, headers: response.headers }));
          return;
        }
        let bytes = 0;
        const limited = new Transform({
          transform(chunk, _encoding, done) {
            bytes += chunk.length;
            if (bytes > MAX_BYTES) done(Error('HTTP response too large'));
            else done(null, chunk);
          },
        });
        void pipeline(response, limited).catch(() => {});
        resolveResponse(new Response(Readable.toWeb(limited), { status, headers: response.headers }));
      }));
      transport.once('error', reject);
      transport.end(body);
    });
  };
}
