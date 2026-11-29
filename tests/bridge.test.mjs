import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bridgePath = fileURLToPath(new URL('../bin/dynamicqr-mcp.mjs', import.meta.url));

test('stdio bridge forwards JSON-RPC requests with Bearer auth and handles 202 notifications', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const payload = JSON.parse(body);
      seen.push({ auth: req.headers.authorization, method: payload.method });

      if (payload.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: payload.id,
          result: { ok: true, echo: payload.method },
        }),
      );
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const child = spawn(process.execPath, [bridgePath], {
    env: {
      ...process.env,
      DYNAMICQR_API_KEY: 'dqr_live_test_token',
      DYNAMICQR_MCP_URL: `http://127.0.0.1:${port}/mcp`,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const outLines = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim()) outLines.push(JSON.parse(line));
    }
  });

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  child.stdin.end();

  await new Promise((resolve, reject) => {
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
  });
  await new Promise((resolve) => server.close(resolve));

  assert.equal(seen.length, 3);
  assert.equal(seen[0].auth, 'Bearer dqr_live_test_token');
  assert.equal(outLines.length, 2);
  assert.equal(outLines[0].id, 1);
  assert.equal(outLines[0].result.echo, 'initialize');
  assert.equal(outLines[1].id, 2);
  assert.equal(outLines[1].result.echo, 'tools/list');
});

test('stdio bridge rejects non-HTTPS remote MCP URLs to protect API keys', async () => {
  const child = spawn(process.execPath, [bridgePath], {
    env: {
      ...process.env,
      DYNAMICQR_API_KEY: 'dqr_live_test_token',
      DYNAMICQR_MCP_URL: 'http://evil.example.com/mcp',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => (stderr += c));

  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 1);
  assert.match(stderr, /must use https:\/\//);
});
