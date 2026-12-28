const http = require('http');
const fs = require('fs');
const log = [];
let mailCounter = 0;
let codes = {}; // email -> code
let apps = {}; // name -> html

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const j = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const url = req.url;
    log.push({ method: req.method, url, body: body.slice(0, 4000) });

    if (url === '/domains') return j(200, { 'hydra:member': [{ domain: 'mail.tm', isActive: true }] });
    if (url === '/accounts') {
      const b = JSON.parse(body || '{}');
      return j(201, { id: 'acc1', email: b.address });
    }
    if (url === '/token') return j(200, { token: 'stub-token-123' });
    if (url === '/messages' && req.method === 'GET') {
      // Deliver one verify mail per registered code, addressed to our stub inbox.
      const members = Object.values(codes).map(c => ({ id: 'm-' + c.code, subject: 'Verify', from: { address: 'no-reply@embarko.ai', name: 'Embarko' } }));
      return j(200, { 'hydra:member': members });
    }
    if (url.startsWith('/messages/')) {
      const id = url.split('/')[2];
      const rec = Object.values(codes).find(c => 'm-' + c.code === id);
      if (!rec) return j(404, { error: 'not found' });
      return j(200, {
        id, subject: 'Verify your Embarko account',
        from: { address: 'no-reply@embarko.ai' },
        text: `Welcome! Verify: https://embarko.ai/challenge/verify?code=${rec.code}`,
        html: [`<a href="https://embarko.ai/challenge/verify?code=${rec.code}">Verify</a>`]
      });
    }
    if (url === '/api/challenge/register') {
      const b = JSON.parse(body || '{}');
      const code = 'CODE' + (++mailCounter).toString().padStart(4, '0') + 'XYZ';
      codes[b.email] = { code, email: b.email };
      return j(200, { ok: true, referredBy: b.refCode, refCode: 'SELF' + mailCounter, verify: 'pending' });
    }
    if (url === '/api/challenge/verify') {
      const b = JSON.parse(body || '{}');
      const hit = Object.values(codes).find(c => c.code === b.code);
      if (!hit) return j(422, { ok: false, error: 'bad code' });
      return j(200, { ok: true, name: 'Stub User' });
    }
    if (url === '/api/challenge/submit') {
      const b = JSON.parse(body || '{}');
      return j(200, { ok: true, submitted: b.appUrl });
    }
    if (url === '/apps' && req.method === 'POST') {
      const name = req.headers['x-app-name'] || 'app';
      // body is multipart with the html inside; just store raw for inspection
      apps[name] = body;
      return j(200, {
        success: true, status: 'live',
        app: { name, kind: 'static', claimed: false, id: 'id-' + name, expiresAt: '2099-01-01T00:00:00Z' },
        links: { app: `https://${name}.embarko.app` }
      });
    }
    if (url.startsWith('/apps/') && url.endsWith('/status')) return j(200, { status: 'live' });
    return j(404, { error: 'stub: unhandled ' + url });
  });
});
server.listen(4199, () => console.log('stub on 4199'));
process.on('SIGTERM', () => { fs.writeFileSync('/tmp/stub_log.json', JSON.stringify({ log, codes, apps: Object.keys(apps) }, null, 2)); process.exit(0); });
