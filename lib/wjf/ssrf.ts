import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { isBlockedIp, isSafeExternalUrl } from './crypto';

export interface SafeFetchResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export async function resolveAndValidateExternalUrl(rawUrl: string): Promise<URL> {
  const basic = isSafeExternalUrl(rawUrl);
  if (!basic.ok) {
    throw new Error(basic.reason || 'Unsafe external URL');
  }

  const parsed = new URL(rawUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error('Private, loopback, or link-local IP address is blocked');
    }
    return parsed;
  }

  const records = await dns.promises.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for "${host}"`);
  }
  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new Error(`SSRF blocked: "${host}" resolved to restricted IP (${rec.address})`);
    }
  }
  return parsed;
}

export async function safeExternalFetch(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxRedirects?: number;
  } = {}
): Promise<SafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 5000;
  let currentUrl = rawUrl;
  let currentMethod = (options.method ?? 'GET').toUpperCase();
  let currentBody = options.body;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const parsed = await resolveAndValidateExternalUrl(currentUrl);
    const transport = parsed.protocol === 'https:' ? https : http;

    const response = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: string;
    }>((resolve, reject) => {
      const req = transport.request(
        parsed,
        {
          method: currentMethod,
          headers: options.headers,
          timeout: timeoutMs,
          lookup: (hostname, opts, callback) => {
            const lookupOpts =
              typeof opts === 'number'
                ? { family: opts, all: true as const, verbatim: true }
                : { ...opts, all: true as const, verbatim: true };
            dns.lookup(hostname, lookupOpts, (err, addresses) => {
              if (err) {
                callback(err, []);
                return;
              }
              const list = Array.isArray(addresses) ? addresses : [addresses];
              for (const entry of list) {
                if (isBlockedIp(entry.address)) {
                  callback(
                    new Error(`SSRF blocked on socket lookup: ${entry.address}`),
                    []
                  );
                  return;
                }
              }
              if (typeof opts === 'object' && opts && opts.all) {
                callback(null, list);
              } else {
                const first = list[0];
                if (!first) {
                  callback(new Error(`No DNS addresses for ${hostname}`), '', 4);
                  return;
                }
                callback(null, first.address, first.family);
              }
            });
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes <= 2 * 1024 * 1024) {
              chunks.push(chunk);
            }
          });
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 502,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`External request timed out after ${timeoutMs}ms`));
      });
      req.on('error', reject);
      if (currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
        req.write(currentBody);
      }
      req.end();
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const locationHeader = response.headers.location;
      const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
      if (!location) {
        throw new Error('Redirect response missing Location header');
      }
      if (hop >= maxRedirects) {
        throw new Error(`Exceeded maximum external redirects (${maxRedirects})`);
      }
      currentUrl = new URL(location, parsed).toString();
      if (response.status === 301 || response.status === 302 || response.status === 303) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      continue;
    }

    const flatHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(response.headers)) {
      if (typeof v === 'string') flatHeaders[k] = v;
      else if (Array.isArray(v)) flatHeaders[k] = v.join(', ');
    }
    return { status: response.status, headers: flatHeaders, body: response.body };
  }

  throw new Error('Exceeded maximum external redirects');
}
