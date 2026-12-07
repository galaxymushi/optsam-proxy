'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');

const { createApp } = require('../server.js');

const BASE_CONFIG = {
  port: 0,
  upstreamUrl: '',
  apiKey: 'test-key',
  proxyToken: '',
  allowedOrigins: ['*'],
  maxUploadBytes: 1024 * 1024,
  rateMax: 10,
  rateWindowMs: 60_000,
  analysisTimeoutMs: 5_000,
  healthTimeoutMs: 5_000,
};

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function startPair(overrides = {}) {
  const seen = [];

  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });

    if (req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    if (req.url === '/api/analyze') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ diagnosis: 'normal' }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  const upstreamPort = await listen(upstream);
  const proxy = createApp({
    ...BASE_CONFIG,
    ...overrides,
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
  });
  const proxyPort = await listen(proxy);

  return {
    seen,
    base: `http://127.0.0.1:${proxyPort}`,
    async close() {
      proxy.close();
      upstream.close();
      await Promise.all([once(proxy, 'close'), once(upstream, 'close')]);
    },
  };
}

test('forwards health and keeps the API key on the server', async () => {
  const pair = await startPair();

  try {
    const res = await fetch(`${pair.base}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
    assert.equal(pair.seen[0].headers['x-optsam-key'], 'test-key');
  } finally {
    await pair.close();
  }
});

test('accepts raw image bytes and forwards them as multipart with the key', async () => {
  const pair = await startPair();

  try {
    const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const res = await fetch(`${pair.base}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-filename': 'fundus.jpg' },
      body: image,
    });

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { diagnosis: 'normal' });

    const analyze = pair.seen.find((entry) => entry.url === '/api/analyze');
    assert.equal(analyze.headers['x-optsam-key'], 'test-key');
    assert.match(analyze.headers['content-type'], /^multipart\/form-data; boundary=/);
    assert.match(analyze.body.toString('latin1'), /name="file"; filename="fundus.jpg"/);
    assert.ok(analyze.body.includes(image));
  } finally {
    await pair.close();
  }
});

test('rate limits clients per IP', async () => {
  const pair = await startPair({ rateMax: 1 });

  try {
    const image = Buffer.from([1, 2, 3]);
    const options = {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: image,
    };

    const first = await fetch(`${pair.base}/api/analyze`, options);
    assert.equal(first.status, 200);

    const second = await fetch(`${pair.base}/api/analyze`, options);
    assert.equal(second.status, 429);
  } finally {
    await pair.close();
  }
});

test('rejects bodies that are not raw images', async () => {
  const pair = await startPair();

  try {
    const res = await fetch(`${pair.base}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: 'base64' }),
    });

    assert.equal(res.status, 415);
  } finally {
    await pair.close();
  }
});

test('requires the proxy token when configured', async () => {
  const pair = await startPair({ proxyToken: 'secret-token' });

  try {
    const denied = await fetch(`${pair.base}/api/health`);
    assert.equal(denied.status, 401);

    const allowed = await fetch(`${pair.base}/api/health`, {
      headers: { 'x-proxy-token': 'secret-token' },
    });
    assert.equal(allowed.status, 200);
  } finally {
    await pair.close();
  }
});
