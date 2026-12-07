'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

const DEFAULT_UPSTREAM = 'https://retinaai-pro-api.onrender.com';

function loadConfig(env = process.env) {
  const config = {
    port: Number(env.PORT || 8787),
    upstreamUrl: (env.UPSTREAM_URL || DEFAULT_UPSTREAM).replace(/\/+$/, ''),
    apiKey: env.OPTSAM_API_KEY || '',
    proxyToken: env.PROXY_TOKEN || '',
    allowedOrigins: (env.ALLOWED_ORIGINS || '*')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    maxUploadBytes: Math.max(1, Number(env.MAX_UPLOAD_MB || 20)) * 1024 * 1024,
    rateMax: Math.max(1, Number(env.RATE_MAX || 30)),
    rateWindowMs: Math.max(1000, Number(env.RATE_WINDOW_MS || 10 * 60 * 1000)),
    analysisTimeoutMs: Math.max(1000, Number(env.ANALYSIS_TIMEOUT_MS || 180000)),
    healthTimeoutMs: Math.max(1000, Number(env.HEALTH_TIMEOUT_MS || 20000)),
  };

  if (!config.apiKey) {
    throw new Error(
      'OPTSAM_API_KEY is required. Set it as an environment variable, never in the app.',
    );
  }

  return config;
}

function corsHeaders(config, req) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Filename, X-Proxy-Token',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };

  const origin = req.headers.origin;
  if (config.allowedOrigins.includes('*')) {
    headers['Access-Control-Allow-Origin'] = '*';
  } else if (origin && config.allowedOrigins.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  return headers;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const fail = (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(Object.assign(new Error('Image is too large'), { code: 'TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', fail);
  });
}

function tokenMatches(expected, received) {
  if (typeof received !== 'string' || received.length === 0) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sanitizeFilename(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  const name = String(raw || '')
    .split(/[\\/]/)
    .pop()
    .replace(/[^\w.\- ]+/g, '_')
    .trim();
  return name && name.length <= 120 ? name : 'fundus.jpg';
}

async function fetchUpstream(
  config,
  path,
  { method = 'GET', body, headers = {}, timeoutMs = config.healthTimeoutMs } = {},
) {
  return fetch(`${config.upstreamUrl}${path}`, {
    method,
    body,
    headers: { 'X-Optsam-Key': config.apiKey, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function relayJson(res, upstream, cors) {
  const text = await upstream.text();
  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...cors,
  });
  res.end(text);
}

function createApp(config) {
  const hits = new Map();

  function clientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function rateLimited(ip) {
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((time) => now - time < config.rateWindowMs);

    if (recent.length >= config.rateMax) {
      hits.set(ip, recent);
      return true;
    }

    recent.push(now);
    hits.set(ip, recent);

    if (hits.size > 10000) {
      for (const [key, times] of hits) {
        if (!times.some((time) => now - time < config.rateWindowMs)) {
          hits.delete(key);
        }
      }
    }

    return false;
  }

  async function handler(req, res) {
    const cors = corsHeaders(config, req);
    const startedAt = Date.now();

    res.on('finish', () => {
      console.log(`${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - startedAt}ms)`);
    });

    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        res.end();
        return;
      }

      const url = new URL(req.url, 'http://localhost');

      if (
        url.pathname.startsWith('/api/') &&
        config.proxyToken &&
        !tokenMatches(config.proxyToken, req.headers['x-proxy-token'])
      ) {
        sendJson(res, 401, { error: 'Unauthorized.' }, cors);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/') {
        sendJson(res, 200, { name: 'optsam-proxy', status: 'ok' }, cors);
        return;
      }

      if (
        req.method === 'GET' &&
        (url.pathname === '/api/health' || url.pathname === '/api/model-info')
      ) {
        if (rateLimited(clientIp(req))) {
          sendJson(res, 429, { error: 'Too many requests.' }, cors);
          return;
        }
        const upstream = await fetchUpstream(config, url.pathname);
        await relayJson(res, upstream, cors);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/analyze') {
        if (rateLimited(clientIp(req))) {
          sendJson(res, 429, { error: 'Too many requests.' }, cors);
          return;
        }

        const contentType = String(req.headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase();

        if (!contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
          sendJson(
            res,
            415,
            {
              error:
                'Send the image as raw bytes with Content-Type image/* or application/octet-stream.',
            },
            cors,
          );
          return;
        }

        const image = await readBody(req, config.maxUploadBytes);
        if (image.length === 0) {
          sendJson(res, 400, { error: 'Empty image body.' }, cors);
          return;
        }

        const form = new FormData();
        form.append(
          'file',
          new Blob([image], {
            type: contentType === 'application/octet-stream' ? 'image/jpeg' : contentType,
          }),
          sanitizeFilename(req.headers['x-filename']),
        );

        const upstream = await fetchUpstream(config, '/api/analyze', {
          method: 'POST',
          body: form,
          timeoutMs: config.analysisTimeoutMs,
        });
        await relayJson(res, upstream, cors);
        return;
      }

      sendJson(res, 404, { error: 'Not found.' }, cors);
    } catch (err) {
      if (err && err.code === 'TOO_LARGE') {
        const maxMb = Math.round(config.maxUploadBytes / (1024 * 1024));
        sendJson(res, 413, { error: `Image is too large (max ${maxMb} MB).` }, cors);
        return;
      }

      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        sendJson(res, 504, { error: 'Upstream timed out.' }, cors);
        return;
      }

      console.error('proxy error:', err && err.message ? err.message : err);
      sendJson(res, 502, { error: 'Upstream unavailable.' }, cors);
    }
  }

  return http.createServer(handler);
}

if (require.main === module) {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  createApp(config).listen(config.port, () => {
    console.log(`optsam-proxy listening on http://localhost:${config.port}`);
    console.log(`upstream: ${config.upstreamUrl}`);
  });
}

module.exports = { createApp, loadConfig };
