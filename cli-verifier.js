/**
 * CLI Auto-Verifier for TempMail
 * Usage:
 *   node cli-verifier.js               # Interactive mode: creates email and waits for verification
 *   node cli-verifier.js --auto-click  # Automatically sends HTTP GET to verify links in background
 */

const https = require('https');

function request(url, options = {}, data = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const reqOptions = {
      method: options.method || 'GET',
      headers: {
        'User-Agent': 'TempMail-CLI/1.0',
        'Accept': 'application/json, text/plain, */*',
        ...(options.headers || {})
      },
      timeout: 10000
    };

    const req = https.request(parsed, reqOptions, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, body });
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });

    if (data) {
      req.write(typeof data === 'string' ? data : JSON.stringify(data));
    }
    req.end();
  });
}

function getRandomString(length = 8) {
  return Math.random().toString(36).substring(2, 2 + length);
}

async function main() {
  const autoClick = process.argv.includes('--auto-click');

  console.log('\n======================================================');
  console.log('⚡ TempMail Instant Verification CLI Engine');
  console.log('======================================================\n');

  try {
    // 1. Get Domains
    process.stdout.write('🔍 Fetching available domains from Mail.tm... ');
    const domainsRes = await request('https://api.mail.tm/domains');
    const domainList = (domainsRes.body['hydra:member'] || []).filter(d => d.isActive).map(d => d.domain);
    if (!domainList.length) throw new Error('No domains available');
    const domain = domainList[0];
    console.log(`OK (using @${domain})`);

    // 2. Generate Account
    const username = `alvin_${getRandomString(7)}`;
    const address = `${username}@${domain}`;
    const password = `Pass_${getRandomString(10)}!`;

    process.stdout.write(`✉️  Creating account: ${address}... `);
    const regRes = await request('https://api.mail.tm/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { address, password });

    // 3. Get JWT Token
    const tokenRes = await request('https://api.mail.tm/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { address, password });

    const token = tokenRes.body.token;
    if (!token) throw new Error('Failed to obtain authentication token');
    console.log('OK!\n');

    console.log('------------------------------------------------------');
    console.log(`👉 TEMPORARY EMAIL:  \x1b[32m\x1b[1m${address}\x1b[0m`);
    console.log('------------------------------------------------------');
    console.log('📋 Copy the email above and use it to sign up on Embarko or any service.');
    console.log('⏳ Listening for incoming verification emails (polling every 3s)...\n');

    const seenMessageIds = new Set();
    const verifiedLinks = new Set();

    while (true) {
      await new Promise(r => setTimeout(r, 3000));

      const msgsRes = await request('https://api.mail.tm/messages', {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      const messages = msgsRes.body['hydra:member'] || [];
      for (const msg of messages) {
        if (!seenMessageIds.has(msg.id)) {
          seenMessageIds.add(msg.id);

          console.log(`\n📬 [${new Date().toLocaleTimeString()}] NEW EMAIL RECEIVED!`);
          console.log(`From:    ${msg.from.name || ''} <${msg.from.address}>`);
          console.log(`Subject: ${msg.subject}`);

          // Fetch full message
          const fullRes = await request(`https://api.mail.tm/messages/${msg.id}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });

          const fullMsg = fullRes.body;
          const content = (fullMsg.text || '') + ' ' + (Array.isArray(fullMsg.html) ? fullMsg.html.join(' ') : (fullMsg.html || ''));

          // Match verification link
          const embarkoMatch = content.match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=[a-zA-Z0-9_\-]+/i);
          const genericMatch = content.match(/https?:\/\/[^\s"'<>]+(?:verify|verification|confirm|confirmation|activate|auth\/confirm|token=|code=)[^\s"'<>]+/i);

          const verifyUrl = embarkoMatch ? embarkoMatch[0] : (genericMatch ? genericMatch[0] : null);

          if (verifyUrl && !verifiedLinks.has(verifyUrl)) {
            verifiedLinks.add(verifyUrl);
            console.log('\n======================================================');
            console.log(`🚀 VERIFICATION LINK DETECTED:`);
            console.log(`\x1b[36m\x1b[4m${verifyUrl}\x1b[0m`);
            console.log('======================================================\n');

            if (autoClick) {
              process.stdout.write('⚡ Auto-clicking verification link in background... ');
              try {
                const clickRes = await request(verifyUrl);
                console.log(`DONE! (HTTP ${clickRes.status})`);
              } catch (e) {
                console.log(`Error: ${e.message}`);
              }
            } else {
              console.log('💡 Tip: Hold Ctrl and click the link above to open in your browser, or run with --auto-click\n');
            }
          }

          // Match OTP
          const otpMatch = content.match(/(?:code|otp|pin|verification code)[\s:\-—]+([0-9]{4,8})\b/i) || content.match(/\b([0-9]{6})\b/);
          if (otpMatch) {
            console.log(`🔑 DETECTED OTP CODE: \x1b[33m\x1b[1m${otpMatch[1]}\x1b[0m\n`);
          }
        }
      }
    }

  } catch (err) {
    console.error('\n❌ Error:', err.message);
  }
}

main();
