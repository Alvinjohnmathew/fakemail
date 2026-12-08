const http = require('http');
const https = require('https');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const url = require('url');

const DEFAULT_PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

// MIME types dictionary
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) { // 5MB limit
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function parseEmailBody(rawEmail) {
  let subject = '';
  let from = '';
  let date = '';

  const subjectMatch = rawEmail.match(/^Subject:\s*(.*)$/im);
  if (subjectMatch) subject = subjectMatch[1].trim();

  const fromMatch = rawEmail.match(/^From:\s*(.*)$/im);
  if (fromMatch) from = fromMatch[1].trim();

  const dateMatch = rawEmail.match(/^Date:\s*(.*)$/im);
  if (dateMatch) date = dateMatch[1].trim();

  const links = [];
  const embarkoMatches = rawEmail.match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=[a-zA-Z0-9_\-]+/gi) || [];
  for (const m of embarkoMatches) {
    if (!links.includes(m)) links.push(m);
  }

  const genericMatches = rawEmail.match(/https?:\/\/[^\s"'<>]+(?:verify|verification|confirm|confirmation|activate|token=|code=)[^\s"'<>]+/gi) || [];
  for (const gm of genericMatches) {
    if (!links.includes(gm)) links.push(gm);
  }

  let otp = null;
  const otpMatch = rawEmail.match(/(?:code|otp|pin|verification code)[\s:\-—]+([0-9]{4,8})\b/i) || rawEmail.match(/\b([0-9]{6})\b/);
  if (otpMatch) otp = otpMatch[1];

  return {
    from,
    subject,
    date,
    links,
    otp,
    snippet: rawEmail.replace(/[\r\n]+/g, ' ').substring(0, 160)
  };
}

// IMAP fetch helper over TLS
function fetchImapEmails(options) {
  return new Promise((resolve, reject) => {
    const {
      host = 'imap.gmail.com',
      port = 993,
      user,
      pass,
      folder = 'INBOX',
      limit = 10
    } = options;

    if (!user || !pass) {
      return reject(new Error('Email and password/app-password are required.'));
    }

    const socket = tls.connect({
      host,
      port: Number(port) || 993,
      rejectUnauthorized: false,
      timeout: 15000
    });

    let buffer = '';
    let step = 'CONNECT';
    let tagCounter = 1;
    const nextTag = () => `A${String(tagCounter++).padStart(3, '0')}`;
    let currentTag = '';
    let msgIds = [];
    const fetchedMessages = [];
    let currentFetchIndex = 0;
    let currentMsgData = '';

    function sendCommand(tag, cmd) {
      currentTag = tag;
      socket.write(`${tag} ${cmd}\r\n`);
    }

    socket.on('data', (chunk) => {
      buffer += chunk.toString('binary');
      processBuffer();
    });

    function processBuffer() {
      try {
        if (step === 'CONNECT') {
          if (buffer.includes('* OK')) {
            buffer = '';
            step = 'LOGIN';
            const tag = nextTag();
            const safeUser = user.replace(/"/g, '\\"');
            const safePass = pass.replace(/"/g, '\\"');
            sendCommand(tag, `LOGIN "${safeUser}" "${safePass}"`);
          }
        } else if (step === 'LOGIN') {
          if (buffer.includes(`${currentTag} OK`)) {
            buffer = '';
            step = 'SELECT';
            sendCommand(nextTag(), `SELECT "${folder}"`);
          } else if (buffer.includes(`${currentTag} NO`) || buffer.includes(`${currentTag} BAD`)) {
            const errLine = buffer;
            buffer = '';
            socket.end();
            return reject(new Error(`IMAP Login Failed: ${errLine.trim()}`));
          }
        } else if (step === 'SELECT') {
          if (buffer.includes(`${currentTag} OK`)) {
            buffer = '';
            step = 'SEARCH';
            sendCommand(nextTag(), 'SEARCH ALL');
          } else if (buffer.includes(`${currentTag} NO`) || buffer.includes(`${currentTag} BAD`)) {
            socket.end();
            return reject(new Error(`Failed to select folder "${folder}"`));
          }
        } else if (step === 'SEARCH') {
          if (buffer.includes(`${currentTag} OK`)) {
            const searchLineMatch = buffer.match(/\* SEARCH\s+([0-9 ]+)/i);
            if (searchLineMatch && searchLineMatch[1].trim()) {
              msgIds = searchLineMatch[1].trim().split(/\s+/).map(Number).filter(Boolean);
              msgIds = msgIds.slice(-limit);
            } else {
              msgIds = [];
            }
            buffer = '';

            if (msgIds.length === 0) {
              step = 'LOGOUT';
              sendCommand(nextTag(), 'LOGOUT');
            } else {
              step = 'FETCH';
              currentFetchIndex = 0;
              const id = msgIds[currentFetchIndex];
              currentMsgData = '';
              sendCommand(nextTag(), `FETCH ${id} (BODY.PEEK[])`);
            }
          } else if (buffer.includes(`${currentTag} NO`) || buffer.includes(`${currentTag} BAD`)) {
            socket.end();
            return reject(new Error('IMAP Search failed'));
          }
        } else if (step === 'FETCH') {
          if (buffer.includes(`${currentTag} OK`)) {
            currentMsgData += buffer;
            buffer = '';
            const parsed = parseEmailBody(currentMsgData);
            parsed.id = msgIds[currentFetchIndex];
            fetchedMessages.push(parsed);

            currentFetchIndex++;
            if (currentFetchIndex < msgIds.length) {
              currentMsgData = '';
              const id = msgIds[currentFetchIndex];
              sendCommand(nextTag(), `FETCH ${id} (BODY.PEEK[])`);
            } else {
              step = 'LOGOUT';
              sendCommand(nextTag(), 'LOGOUT');
            }
          }
        } else if (step === 'LOGOUT') {
          if (buffer.includes('* BYE') || buffer.includes(`${currentTag} OK`)) {
            socket.end();
            return resolve(fetchedMessages.reverse());
          }
        }
      } catch (err) {
        socket.destroy();
        reject(err);
      }
    }

    socket.on('error', (err) => {
      reject(err);
    });

    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('IMAP connection timed out'));
    });

    socket.on('end', () => {
      if (step !== 'LOGOUT') {
        resolve(fetchedMessages.reverse());
      }
    });
  });
}

// Background IMAP monitor state
const imapMonitorState = {
  active: false,
  timer: null,
  config: null,
  lastSeenIds: new Set(),
  detectedLinks: [],
  lastCheckTime: null,
  lastError: null,
  totalScanned: 0
};

async function runImapMonitorCycle() {
  if (!imapMonitorState.active || !imapMonitorState.config) return;
  try {
    const messages = await fetchImapEmails({ ...imapMonitorState.config, limit: 5 });
    imapMonitorState.lastCheckTime = new Date().toLocaleTimeString();
    imapMonitorState.lastError = null;

    for (const msg of messages) {
      if (!imapMonitorState.lastSeenIds.has(msg.id)) {
        imapMonitorState.lastSeenIds.add(msg.id);
        imapMonitorState.totalScanned++;

        if (msg.links && msg.links.length > 0) {
          for (const link of msg.links) {
            imapMonitorState.detectedLinks.unshift({
              link,
              from: msg.from,
              subject: msg.subject,
              otp: msg.otp,
              time: new Date().toLocaleTimeString(),
              consumed: false
            });
          }
        }
      }
    }
  } catch (err) {
    imapMonitorState.lastError = err.message;
  }
}

// Simple proxy helper for external APIs (mail.tm, mail.gw, etc.)
function handleProxy(req, res, targetUrl) {
  try {
    const parsedTarget = new URL(targetUrl);
    const client = parsedTarget.protocol === 'https:' ? https : http;

    const proxyHeaders = { ...req.headers };
    delete proxyHeaders['host'];
    delete proxyHeaders['connection'];
    delete proxyHeaders['content-length'];
    proxyHeaders['host'] = parsedTarget.host;

    let bodyChunks = [];
    req.on('data', chunk => bodyChunks.push(chunk));
    req.on('end', () => {
      const bodyData = Buffer.concat(bodyChunks);
      if (bodyData.length > 0) {
        proxyHeaders['content-length'] = bodyData.length;
      }

      const proxyReq = client.request(parsedTarget, {
        method: req.method,
        headers: proxyHeaders,
        timeout: 15000
      }, (proxyRes) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');

        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (!['access-control-allow-origin', 'content-security-policy'].includes(key.toLowerCase())) {
            try { res.setHeader(key, value); } catch (e) {}
          }
        }

        res.statusCode = proxyRes.statusCode || 200;
        proxyRes.pipe(res);
      });

      proxyReq.on('error', (err) => {
        res.writeHead(502, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Proxy error', message: err.message }));
      });

      proxyReq.on('timeout', () => {
        proxyReq.destroy();
        res.writeHead(504, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Proxy timeout' }));
      });

      if (bodyData.length > 0) {
        proxyReq.write(bodyData);
      }
      proxyReq.end();
    });
  } catch (err) {
    res.writeHead(400, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({ error: 'Invalid proxy target URL', message: err.message }));
  }
}

// Background verification clicker
function handleVerifyClick(req, res, targetUrl) {
  try {
    const parsedTarget = new URL(targetUrl);
    const client = parsedTarget.protocol === 'https:' ? https : http;

    const clickReq = client.request(parsedTarget, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      timeout: 10000
    }, (clickRes) => {
      let data = '';
      clickRes.on('data', chunk => {
        if (data.length < 50000) data += chunk;
      });
      clickRes.on('end', () => {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({
          success: clickRes.statusCode >= 200 && clickRes.statusCode < 400,
          statusCode: clickRes.statusCode,
          location: clickRes.headers.location || null,
          title: (data.match(/<title>([^<]*)<\/title>/i) || [])[1] || ''
        }));
      });
    });

    clickReq.on('error', (err) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({ success: false, error: err.message }));
    });

    clickReq.end();
  } catch (err) {
    res.writeHead(400, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({ success: false, error: err.message }));
  }
}

// Server request handler
const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS, PATCH',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With'
    });
    return res.end();
  }

  // Health endpoint
  if (pathname === '/api/health') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(JSON.stringify({ status: 'ok', time: new Date().toISOString() }));
  }

  // Generic Proxy endpoint: /api/proxy?url=https://api.mail.tm/...
  if (pathname === '/api/proxy') {
    const targetUrl = parsedUrl.query.url;
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ error: 'Missing target url parameter (?url=https://...)' }));
    }
    return handleProxy(req, res, targetUrl);
  }

  // Background link verification endpoint: /api/verify?url=https://...
  if (pathname === '/api/verify') {
    const targetUrl = parsedUrl.query.url;
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ error: 'Missing target url parameter' }));
    }
    return handleVerifyClick(req, res, targetUrl);
  }

  // IMAP Instant Fetch endpoint: POST /api/imap/fetch
  if (pathname === '/api/imap/fetch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const messages = await fetchImapEmails(body);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: true, messages }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  }

  // IMAP Monitor Start: POST /api/imap/monitor/start
  if (pathname === '/api/imap/monitor/start' && req.method === 'POST') {
    try {
      const config = await readJsonBody(req);
      if (!config.user || !config.pass) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ ok: false, error: 'User and password are required' }));
      }

      if (imapMonitorState.timer) clearInterval(imapMonitorState.timer);
      imapMonitorState.config = config;
      imapMonitorState.active = true;
      imapMonitorState.lastSeenIds = new Set();
      imapMonitorState.detectedLinks = [];
      imapMonitorState.totalScanned = 0;
      imapMonitorState.lastError = null;

      // Run immediately once
      runImapMonitorCycle();

      const intervalMs = Math.max(3000, Number(config.interval) || 5000);
      imapMonitorState.timer = setInterval(runImapMonitorCycle, intervalMs);

      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: true, message: `IMAP monitoring started (every ${intervalMs / 1000}s)` }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  }

  // IMAP Monitor Stop: POST /api/imap/monitor/stop
  if (pathname === '/api/imap/monitor/stop' && req.method === 'POST') {
    if (imapMonitorState.timer) {
      clearInterval(imapMonitorState.timer);
      imapMonitorState.timer = null;
    }
    imapMonitorState.active = false;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ ok: true, message: 'IMAP monitoring stopped' }));
  }

  // IMAP Monitor Status / Updates: GET /api/imap/monitor/status
  if (pathname === '/api/imap/monitor/status') {
    const unconsumed = imapMonitorState.detectedLinks.filter(d => !d.consumed);
    // Mark as consumed
    unconsumed.forEach(d => d.consumed = true);

    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({
      active: imapMonitorState.active,
      lastCheckTime: imapMonitorState.lastCheckTime,
      totalScanned: imapMonitorState.totalScanned,
      lastError: imapMonitorState.lastError,
      newLinks: unconsumed,
      allLinks: imapMonitorState.detectedLinks.slice(0, 50)
    }));
  }

  // Direct incoming email webhook: POST /api/incoming-mail
  if (pathname === '/api/incoming-mail' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawText = body.text || body.body || body.html || JSON.stringify(body);
      const parsed = parseEmailBody(rawText);

      if (parsed.links && parsed.links.length > 0) {
        for (const link of parsed.links) {
          imapMonitorState.detectedLinks.unshift({
            link,
            from: body.from || parsed.from || 'Direct Webhook',
            subject: body.subject || parsed.subject || '(Direct Submission)',
            otp: parsed.otp,
            time: new Date().toLocaleTimeString(),
            consumed: false
          });
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: true, detectedLinks: parsed.links }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  }

  // Static file serving from public/
  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Access Denied');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      const fallbackPath = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(fallbackPath, (fallbackErr, content) => {
        if (fallbackErr) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Not Found');
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(content);
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    fs.readFile(filePath, (readErr, content) => {
      if (readErr) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        return res.end('Server Error');
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      res.end(content);
    });
  });
});

function startServer(port) {
  server.listen(port, () => {
    console.log(`\n========================================================`);
    console.log(`🚀 TempMail Verification Hub is live!`);
    console.log(`📡 Local URL: http://localhost:${port}`);
    console.log(`📨 Live Mail Monitor & IMAP Connector Active`);
    console.log(`========================================================\n`);

    if (process.argv.includes('--open') && !process.env.RENDER && !process.env.CI) {
      const openCmd = process.platform === 'win32' ? `start http://localhost:${port}` :
                      process.platform === 'darwin' ? `open http://localhost:${port}` :
                      `xdg-open http://localhost:${port}`;
      require('child_process').exec(openCmd, () => {});
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`Port ${port} is busy, trying ${port + 1}...`);
      startServer(port + 1);
    } else {
      console.error('Server error:', err);
    }
  });
}

startServer(DEFAULT_PORT);
