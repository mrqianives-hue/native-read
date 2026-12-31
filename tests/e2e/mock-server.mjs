import http from 'node:http';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.E2E_PORT || 8787);
const resultsDir = process.env.E2E_RESULTS_DIR || path.join(here, '..', '..', 'test-results', 'e2e');
const requestsLog = path.join(resultsDir, 'requests.log');

await mkdir(resultsDir, { recursive: true });

const pageHtml = await readFile(path.join(here, 'fixture.html'), 'utf8');
const translations = JSON.parse(await readFile(path.join(here, 'translations.json'), 'utf8'));
let mode = 'normal';
let delayedOnce = false;
let requestCount = 0;

function fallbackTranslate(text) {
  // Keep markers intact if a new segment ever appears during manual testing.
  return `【中文】${text}`;
}

function parseSegments(userContent) {
  const segments = [];
  const regex = /<<<SEGMENT id="([^"]+)">>>\n([\s\S]*?)\n<<<END id="\1">>>/g;
  let match;
  while ((match = regex.exec(userContent)) !== null) {
    segments.push({ id: match[1], text: match[2] });
  }
  return segments;
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => resolve(body));
  });
}

function sendJson(res, status, payload) {
  const data = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(data);
}

async function logRequest(entry) {
  await appendFile(requestsLog, `${JSON.stringify(entry)}\n`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && (url.pathname === '/docs' || url.pathname === '/')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(pageHtml);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/__mode') {
    const body = JSON.parse((await readBody(req)) || '{}');
    mode = body.mode || 'normal';
    delayedOnce = false;
    requestCount = 0;
    sendJson(res, 200, { ok: true, mode });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/__stats') {
    sendJson(res, 200, { mode, requestCount });
    return;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/broken/')) {
    sendJson(res, 401, { error: { message: 'Incorrect API key provided' } });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    requestCount += 1;
    const body = JSON.parse((await readBody(req)) || '{}');
    const user = body.messages?.find((message) => message.role === 'user')?.content || '';
    const segments = parseSegments(user);
    let served = 'ok';

    if (mode === 'slow') await new Promise((resolve) => setTimeout(resolve, 1800));
    else await new Promise((resolve) => setTimeout(resolve, 140));

    const baseLog = {
      n: requestCount,
      model: body.model,
      segments: segments.map((segment) => segment.text),
      responseFormat: Boolean(body.response_format),
      hasAuth: Boolean(req.headers.authorization),
    };

    if (mode === 'invalid-once' && !delayedOnce) {
      delayedOnce = true;
      served = 'invalid';
      await logRequest({ ...baseLog, served });
      sendJson(res, 200, {
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({
                translations: segments.map((segment) => ({ id: segment.id, text: '这一段先不按格式返回。' })),
              }),
            },
          },
        ],
      });
      return;
    }

    const result = {
      translations: segments.map((segment) => ({
        id: segment.id,
        text: translations[segment.text] ?? fallbackTranslate(segment.text),
      })),
    };
    await logRequest({ ...baseLog, served });
    sendJson(res, 200, {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      model: body.model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: JSON.stringify(result) },
          finish_reason: 'stop',
        },
      ],
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(port, '127.0.0.1', () => {
  console.log(`E2E mock server listening on http://127.0.0.1:${port}`);
});
