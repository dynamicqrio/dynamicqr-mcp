#!/usr/bin/env node
/**
 * Zero-dependency stdio-to-Streamable-HTTP bridge for the DynamicQR MCP server.
 * Reads newline-delimited JSON-RPC 2.0 messages from stdin, forwards them to
 * https://dynamicqr.io/mcp (or DYNAMICQR_MCP_URL), and writes responses to stdout.
 */
import readline from 'node:readline';

const endpoint = (process.env.DYNAMICQR_MCP_URL || 'https://dynamicqr.io/mcp').trim();
const apiKey = (process.env.DYNAMICQR_API_KEY || '').trim();
const timeoutMs = 30_000;

if (!apiKey) {
  process.stderr.write(
    'Error: DYNAMICQR_API_KEY is required. Create a key at https://dynamicqr.io/api-keys\n',
  );
  process.exit(1);
}

if (/[\r\n]/.test(apiKey)) {
  process.stderr.write('Error: DYNAMICQR_API_KEY must not contain newline characters.\n');
  process.exit(1);
}

let parsedEndpoint;
try {
  parsedEndpoint = new URL(endpoint);
} catch {
  process.stderr.write('Error: DYNAMICQR_MCP_URL must be a valid URL.\n');
  process.exit(1);
}
const isLocalDev =
  parsedEndpoint.protocol === 'http:' &&
  (parsedEndpoint.hostname === 'localhost' ||
    parsedEndpoint.hostname === '127.0.0.1' ||
    parsedEndpoint.hostname === '[::1]');
if (parsedEndpoint.protocol !== 'https:' && !isLocalDev) {
  process.stderr.write('Error: DYNAMICQR_MCP_URL must use https:// (http:// is only allowed for localhost).\n');
  process.exit(1);
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

let queue = Promise.resolve();

rl.on('line', (rawLine) => {
  const line = rawLine.trim();
  if (!line) return;

  queue = queue.then(() => forwardMessage(line));
});

async function forwardMessage(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    writeResponse({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error: invalid JSON on stdin.' },
    });
    return;
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'User-Agent': 'dynamicqr-mcp-bridge/1.0.1',
      },
      body: line,
    });

    // Notifications return 202 Accepted with no body.
    if (res.status === 202 || res.status === 204) {
      return;
    }

    const text = await res.text();
    if (!text.trim()) {
      return;
    }

    if (!res.ok) {
      if (parsed && parsed.id !== undefined) {
        writeResponse({
          jsonrpc: '2.0',
          id: parsed.id,
          error: {
            code: -32000,
            message: `HTTP ${res.status} from ${endpoint}: ${text.slice(0, 300)}`,
          },
        });
      }
      return;
    }

    // Preserve compact single-line JSON-RPC framing on stdout.
    const json = JSON.parse(text);
    writeResponse(json);
  } catch (err) {
    if (parsed && parsed.id !== undefined) {
      writeResponse({
        jsonrpc: '2.0',
        id: parsed.id,
        error: {
          code: -32001,
          message: `Network error calling ${endpoint}: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    }
  }
}

function writeResponse(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}
