import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLogLine } from '../server/services/logWatcher.js';

test('parseLogLine parses NestJS / HTTP JSON logs', () => {
  const parsed = parseLogLine(
    JSON.stringify({
      timestamp: '2026-12-28T10:00:00.000Z',
      method: 'POST',
      url: '/api/messages/send',
      statusCode: 201,
      responseTime: 42.6,
      ipAddress: '10.0.0.5',
      userAgent: 'curl/8.0',
    }),
    'wa-gateway'
  );

  assert.equal(parsed.isHttp, true);
  assert.equal(parsed.method, 'POST');
  assert.equal(parsed.path, '/api/messages/send');
  assert.equal(parsed.statusCode, 201);
  assert.equal(parsed.responseTimeMs, 43);
  assert.equal(parsed.ip, '10.0.0.5');
});

test('parseLogLine parses Pino numeric-level JSON and Pino HTTP logs', () => {
  const appLog = parseLogLine(
    JSON.stringify({
      level: 50,
      time: 1735380000000,
      service: 'printer-worker',
      msg: 'USB device disconnected',
      err: { message: 'ENOENT: no such file' },
    }),
    'worker'
  );

  assert.equal(appLog.isHttp, false);
  assert.equal(appLog.method, 'ERROR');
  assert.equal(appLog.statusCode, 500);
  assert.equal(appLog.path, '[printer-worker] USB device disconnected');
  assert.equal(appLog.detail, 'ENOENT: no such file');

  const pinoHttp = parseLogLine(
    JSON.stringify({
      level: 30,
      time: 1735380000000,
      req: { method: 'GET', url: '/health', remoteAddress: '127.0.0.1' },
      res: { statusCode: 200 },
      responseTime: 4,
    }),
    'fastify'
  );

  assert.equal(pinoHttp.isHttp, true);
  assert.equal(pinoHttp.method, 'GET');
  assert.equal(pinoHttp.path, '/health');
  assert.equal(pinoHttp.statusCode, 200);
});

test('parseLogLine parses Nginx combined access logs and plain-text app logs', () => {
  const nginx = parseLogLine(
    '203.0.113.5 - - [18/Nov/2026:23:28:00 +0700] "GET /api/health HTTP/1.1" 200 45 "-" "Mozilla/5.0"',
    'nginx',
    { isWebServerAccessLog: true }
  );
  assert.equal(nginx.isHttp, true);
  assert.equal(nginx.ip, '203.0.113.5');
  assert.equal(nginx.method, 'GET');
  assert.equal(nginx.statusCode, 200);

  const plain = parseLogLine('2026-12-28 12:00:00 [WARN] Queue backlog growing', 'worker');
  assert.equal(plain.isHttp, false);
  assert.equal(plain.method, 'WARN');
  assert.equal(plain.statusCode, 400);
  assert.equal(plain.path, 'Queue backlog growing');
});
