const http = require('http');
const https = require('https');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const url = require('url');

const crypto = require('crypto');
const DEFAULT_PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const EMBARKO_BASE = 'https://embarko.ai';
const MAILTM_BASE = 'https://api.mail.tm';
const SHIP_BASE = 'https://ship.embarko.ai';
// Test hook: when set, outbound Embarko/Ship/mail.tm calls hit a local stub instead.
const UPSTREAM_BASE = process.env.UPSTREAM_BASE || '';

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  return res.end(JSON.stringify(payload));
}

function randomAlphaNum(length) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += chars[bytes[i] % chars.length];
  return out;
}

function upstreamUrl(url) {
  if (!UPSTREAM_BASE) return url;
  const parsed = new URL(url);
  return UPSTREAM_BASE.replace(/\/$/, '') + parsed.pathname + parsed.search;
}

function httpsJson(url, { method = 'GET', body = null, headers = {}, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(upstreamUrl(url));
    const payload = body ? JSON.stringify(body) : null;
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(parsed, {
      method,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      },
      timeout: timeoutMs
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsedBody = data;
        try { parsedBody = JSON.parse(data); } catch (e) { /* plain text */ }
        resolve({ status: res.statusCode || 0, body: parsedBody, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    if (payload) req.write(payload);
    req.end();
  });
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 10) return `0${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return `0${digits.slice(2)}`;
  return digits;
}

// Embarko's known-good format (see submitPersonalAccount): phones go out as +91XXXXXXXXXX.
function toIntlPhone(value) {
  const normalized = normalizePhone(value);
  return normalized.startsWith('0') ? '+91' + normalized.slice(1) : normalized;
}

function validateRegistrationFields(body) {
  const errors = {};
  if (!body || !String(body.name || '').trim()) errors.name = 'Tell us your name.';
  // Email is optional: omitted => a fresh temp inbox is generated server-side.
  const email = String(body.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email, or leave it blank for a fresh temporary inbox.';
  if (!/^0\d{10}$/.test(normalizePhone(body.phone))) errors.phone = 'Enter a valid mobile number, like 98765 43210.';
  if (String(body.college || '').trim().length < 2) errors.college = 'Which school or college are you in?';
  if (!body.year) errors.year = 'Pick your year.';
  if (!body.stream) errors.stream = 'Pick your stream.';
  if (String(body.city || '').trim().length < 2) errors.city = 'Which city are you in?';
  if (String(body.address || '').trim().length < 10) errors.address = 'Add your full address, so we can send your prize.';
  return errors;
}

function isValidAppUrl(value) {
  try {
    const u = new URL(String(value || '').trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.');
  } catch (e) { return false; }
}

/* ------------------------------------------------------------------
   Temporary registration pipeline
   One registration = one fresh mail.tm inbox, one Embarko account,
   one mail-verification click. Optional app link is bound to that
   registration's email+phone and can only be submitted once.
------------------------------------------------------------------*/
const REGISTRATION_TTL_MS = 1000 * 60 * 60 * 24; // 24h window to verify + submit app
const MAX_REGISTRATIONS = 500;
const registrations = new Map(); // id -> record (in-memory; restarts reset it)
const registrationsByEmail = new Map(); // email -> id
const registrationsByStatus = new Map(); // status -> Set<id>
const submittedAppUrls = new Set(); // normalized app URL -> only one registration may claim it

function indexRegistration(rec) {
  registrations.set(rec.id, rec);
  if (rec.email) registrationsByEmail.set(rec.email.toLowerCase(), rec.id);
  if (rec.appUrl) submittedAppUrls.add(normalizeAppUrl(rec.appUrl));
  const set = registrationsByStatus.get(rec.status) || new Set();
  set.add(rec.id);
  registrationsByStatus.set(rec.status, set);
}

function unindexRegistration(rec) {
  registrations.delete(rec.id);
  if (rec.email) registrationsByEmail.delete(rec.email.toLowerCase());
  if (rec.appUrl) submittedAppUrls.delete(normalizeAppUrl(rec.appUrl));
  const set = registrationsByStatus.get(rec.status);
  if (set) set.delete(rec.id);
}

function transitionRegistration(rec, status) {
  const old = registrationsByStatus.get(rec.status);
  if (old) old.delete(rec.id);
  rec.status = status;
  rec.updatedAt = new Date().toISOString();
  const set = registrationsByStatus.get(status) || new Set();
  set.add(rec.id);
  registrationsByStatus.set(status, set);
}

function pruneRegistrations() {
  const cutoff = Date.now() - REGISTRATION_TTL_MS;
  for (const rec of [...registrations.values()]) {
    if ((rec.status === 'registered' || rec.status === 'verified') && new Date(rec.createdAt).getTime() < cutoff) {
      unindexRegistration(rec);
    }
  }
  while (registrations.size > MAX_REGISTRATIONS) {
    const oldest = registrations.values().next().value;
    if (!oldest) break;
    unindexRegistration(oldest);
  }
}

function normalizeAppUrl(value) {
  try {
    const u = new URL(String(value || '').trim());
    u.hash = '';
    let out = u.toString();
    if (out.endsWith('/')) out = out.slice(0, -1);
    return out;
  } catch (e) { return String(value || '').trim().toLowerCase(); }
}

function publicRegistration(rec) {
  return {
    id: rec.id,
    email: rec.email,
    status: rec.status,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    verifiedAt: rec.verifiedAt || null,
    appUrl: rec.appUrl || null,
    postUrl: rec.postUrl || null,
    appSubmittedAt: rec.appSubmittedAt || null,
    refCode: rec.refCodeUsed || null,
    referredBy: rec.referredBy || null,
    verifyStatus: rec.verifyStatus || null,
    appName: rec.appName || null,
    appExpiresAt: rec.appExpiresAt || null,
    appIdea: rec.appIdea || null,
    batchId: rec.batchId || null,
    slot: rec.slot != null ? rec.slot : null,
    error: rec.error || null
  };
}

function isTempInboxEmail(email) {
  return /@mail\.tm$/i.test(String(email || ''));
}

async function createTempInbox() {
  const domainsRes = await httpsJson(`${MAILTM_BASE}/domains`);
  const members = (domainsRes.body && domainsRes.body['hydra:member']) || [];
  const domain = (members.find(d => d.isActive) || {}).domain;
  if (!domain) throw new Error('No active mail.tm domain available right now.');
  const address = `alvin_${randomAlphaNum(10)}@${domain}`;
  const password = `P@ss_${randomAlphaNum(12)}!`;
  const accountRes = await httpsJson(`${MAILTM_BASE}/accounts`, { method: 'POST', body: { address, password } });
  if (accountRes.status >= 400) throw new Error(`mail.tm could not create inbox: ${JSON.stringify(accountRes.body).slice(0, 200)}`);
  const tokenRes = await httpsJson(`${MAILTM_BASE}/token`, { method: 'POST', body: { address, password } });
  const token = tokenRes.body && tokenRes.body.token;
  if (!token) throw new Error('mail.tm did not return an auth token.');
  return { email: address, password, token };
}

function extractVerifyInfoFromText(text) {
  const links = ((String(text || '')).match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=[a-zA-Z0-9_\-]+/gi) || [])
    .concat(((String(text || '')).match(/https?:\/\/[^\s"'<>]+(?:verify|verification|confirm|confirmation|activate|token=|code=)[^\s"'<>]+/gi) || []));
  const unique = [...new Set(links)];
  let code = null;
  if (unique.length) {
    const m = unique[0].match(/code=([a-zA-Z0-9_\-]+)/i);
    if (m) code = m[1];
  }
  const otpMatch = String(text || '').match(/(?:code|otp|pin|verification code)[\s:\-—]+([0-9]{4,8})\b/i);
  return { links: unique, code, otp: otpMatch ? otpMatch[1] : null };
}

async function pollInboxForEmail(inbox, { timeoutMs = 45000, intervalMs = 3000, seenIds = new Set(), manualCode = null } = {}) {
  if (manualCode) {
    const info = extractVerifyInfoFromText('https://embarko.ai/challenge/verify?code=' + manualCode);
    return { message: { subject: 'Pasted verification code', from: { address: null } }, links: info.links, code: info.code || manualCode, otp: null, manual: true };
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const listRes = await httpsJson(`${MAILTM_BASE}/messages`, { headers: { Authorization: `Bearer ${inbox.token}` } });
      const messages = (listRes.body && listRes.body['hydra:member']) || [];
      for (const msg of messages) {
        if (seenIds.has(msg.id)) continue;
        seenIds.add(msg.id);
        const fullRes = await httpsJson(`${MAILTM_BASE}/messages/${msg.id}`, { headers: { Authorization: `Bearer ${inbox.token}` } });
        const full = fullRes.body || {};
        const content = `${full.text || ''} ${Array.isArray(full.html) ? full.html.join(' ') : (full.html || '')}`;
        const info = extractVerifyInfoFromText(content);
        if (info.links.length || info.otp) return { message: full, ...info };
      }
    } catch (e) { /* keep polling until timeout */ }
    await new Promise(r => setTimeout(r, intervalMs));
  }
  return null;
}

async function ensureTempInbox(rec) {
  if (rec.inbox && rec.inbox.token) return rec.inbox;
  if (!isTempInboxEmail(rec.email)) throw new Error('This registration uses your own email, so there is no temp inbox to poll. Paste the verification code/link from that email instead.');
  const inbox = await createTempInbox();
  if (inbox.email.toLowerCase() !== String(rec.email).toLowerCase()) {
    throw new Error('Temp inbox token is unavailable for this registration. Paste the verification code/link from the email instead.');
  }
  rec.inbox = inbox;
  return inbox;
}

/* ------------------------------------------------------------------
   Auto-filled registration details + per-registration live app.
   Restored from the pre-revert batch pipeline (ec0b8d1^ app.js) and
   moved server-side so a batch of 10 can be created in one call:
   every slot gets its OWN name/phone/college/city/address and (via
   deployToEmbarko below) its OWN live *.embarko.app link.
------------------------------------------------------------------*/
const AUTO_FIRST_NAMES = ["Aarav", "Rohan", "Aditya", "Vikram", "Karan", "Siddharth", "Varun", "Nikhil", "Rahul", "Ananya", "Pooja", "Sneha", "Kavya", "Tanvi", "Meera", "Ishaan", "Arjun", "Kunal", "Harsh", "Pranav"];
const AUTO_LAST_NAMES = ["Sharma", "Verma", "Mehta", "Patel", "Singh", "Gupta", "Joshi", "Iyer", "Nair", "Reddy", "Chauhan", "Rao", "Sen", "Bose", "Malhotra", "Kapoor"];
const AUTO_COLLEGES = ["Delhi University", "IIT Bombay", "BITS Pilani", "Anna University", "VIT Vellore", "Manipal University", "SRM Institute", "Symbiosis Pune", "Amity University", "Chandigarh University", "Calcutta University"];
const AUTO_CITIES = ["Delhi", "Mumbai", "Bangalore", "Pune", "Hyderabad", "Chennai", "Jaipur", "Ahmedabad", "Kolkata", "Lucknow", "Chandigarh"];
const AUTO_YEARS = ["1st year", "2nd year", "3rd year", "4th year"];
const AUTO_STREAMS = ["Engineering / Tech", "Science", "Commerce", "Arts / Humanities"];
const AUTO_LOCALES = ["Green Park Residency", "Lake View Apartments", "Sunrise Enclave", "Maple Heights", "Palm Grove Residency", "Hillcrest Residency", "Cedar Court", "Orchid Residency"];
const AUTO_STREETS = ["MG Road", "Station Road", "College Street", "Park Avenue", "Gandhi Nagar Main Road", "Lakeview Road", "Model Town Road"];

function pickRandom(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

function generateAutoDetails() {
  const city = pickRandom(AUTO_CITIES);
  return {
    name: `${pickRandom(AUTO_FIRST_NAMES)} ${pickRandom(AUTO_LAST_NAMES)}`,
    phone: `+9198${String(Math.floor(10000000 + Math.random() * 89999999))}`,
    college: pickRandom(AUTO_COLLEGES),
    year: pickRandom(AUTO_YEARS),
    stream: pickRandom(AUTO_STREAMS),
    city,
    address: `Flat ${101 + Math.floor(Math.random() * 400)}, ${pickRandom(AUTO_LOCALES)}, Sector ${1 + Math.floor(Math.random() * 50)}, ${pickRandom(AUTO_STREETS)}, ${city}`
  };
}

// user's/mail (or a fresh temp inbox) -> per-registration alias address.
// Gmail/Outlook/Yahoo deliver local+tag@domain to the same inbox.
function makeAliasEmail(baseEmail, tag) {
  const email = String(baseEmail || '').trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at < 1) return email;
  const local = email.slice(0, at).split('+')[0].replace(/\./g, '');
  const domain = email.slice(at + 1);
  return `${local}+${tag}@${domain}`;
}

function httpsRaw(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(upstreamUrl(url));
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(parsed, { method, headers, timeout: 30000 }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsedBody = text;
        try { parsedBody = JSON.parse(text); } catch (e) { /* plain text */ }
        resolve({ status: res.statusCode || 0, body: parsedBody, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    if (body) req.write(body);
    req.end();
  });
}

// POSTs one static index.html to ship.embarko.ai -> https://<name>.embarko.app (live).
function sanitizeHeaderValue(value) {
  return String(value == null ? '' : value).replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Minimal ustar tar writer (single index.html) + gzip, no deps.
// Embarko requires a real .tar.gz of the app folder in the "source" field.
function buildTarGz(html) {
  const data = Buffer.from(String(html), 'utf8');
  const header = Buffer.alloc(512, 0);
  const writeStr = (off, len, str) => { Buffer.from(String(str), 'utf8').copy(header, off, 0, len); };
  writeStr(0, 100, 'index.html');
  writeStr(100, 8, '0000644\0');
  writeStr(108, 8, '0000000\0');
  writeStr(116, 8, '0000000\0');
  writeStr(124, 12, data.length.toString(8).padStart(11, '0') + ' ');
  writeStr(136, 12, '00000000000 ');
  writeStr(148, 8, '        ');
  writeStr(156, 1, '0');
  writeStr(257, 6, 'ustar\0');
  writeStr(263, 2, '00');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  writeStr(148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  const blocks = Math.ceil(data.length / 512);
  const content = Buffer.alloc(blocks * 512, 0);
  data.copy(content, 0);
  const end = Buffer.alloc(1024, 0);
  return require('zlib').gzipSync(Buffer.concat([header, content, end]));
}

async function deployToEmbarko(appName, html, { appType = 'Personal', appSummary = '', deployNote = '' } = {}) {
  const boundary = '----FakeMail' + crypto.randomBytes(12).toString('hex');
  const file = buildTarGz(html);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="source"; filename="app.tar.gz"\r\nContent-Type: application/gzip\r\n\r\n`, 'utf8');
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const headers = {
    'X-App-Name': appName,
    'X-Agent-Name': 'fakemail-batch',
    'Content-Type': `multipart/form-data; boundary=${boundary}`,
    'Content-Length': String(head.length + file.length + tail.length)
  };
  if (appType) headers['X-App-Type'] = appType;
  if (appSummary) headers['X-App-Summary'] = sanitizeHeaderValue(appSummary).slice(0, 500);
  if (deployNote) headers['X-Deploy-Note'] = sanitizeHeaderValue(deployNote).slice(0, 500);
  const res = await httpsRaw(`${SHIP_BASE}/apps`, { method: 'POST', headers, body: Buffer.concat([head, file, tail]) });
  const body = (res.body && typeof res.body === 'object') ? res.body : {};
  const appUrl = (body.links && body.links.app) || `https://${appName}.embarko.app`;
  return { status: res.status, body, appUrl, expiresAt: (body.app && body.app.expiresAt) || null };
}

const APP_IDEA_BANK = [
  { slug: 'pixel-portfolio', title: 'Portfolio Quest', emoji: '🎮', tagline: 'My projects as retro game levels, my skills as power-ups.', body: 'A playful portfolio where each project is a level you unlock and each skill is a power-up you collect as you scroll through the quest map.', theme: '#7c3aed' },
  { slug: 'birthday-surprise', title: 'Birthday Surprise', emoji: '🎂', tagline: 'Photos, inside jokes and a secret message at the end.', body: 'A countdown, a photo gallery, a quiz only your best friend can pass, and a secret message revealed at the end.', theme: '#ec4899' },
  { slug: 'fest-countdown', title: 'Fest Countdown', emoji: '🎉', tagline: 'College fest events, a live countdown, and a schedule that works on phones.', body: 'Every fest event with timings, venue and a live countdown to the opening ceremony, plus a personal schedule builder.', theme: '#f59e0b' },
  { slug: 'mess-menu-week', title: "This Week's Mess Menu", emoji: '🍽️', tagline: "Breakfast, lunch and dinner, rated by your floor.", body: 'The hostel mess menu for the whole week with star ratings from each floor and a favourite-dish poll.', theme: '#10b981' },
  { slug: 'family-recipes', title: 'Family Recipe Book', emoji: '👨‍🍳', tagline: "Big photos, simple steps, and a shopping list.", body: 'Family favourite recipes with big photos, step-by-step cooking and an auto-made shopping list for the market run.', theme: '#ef4444' },
  { slug: 'study-buddy', title: 'Study Buddy Planner', emoji: '📚', tagline: 'Turns your exam syllabus into a calm daily study plan.', body: 'Pick your subjects and exam date and get a day-wise revision plan with streaks, breaks and quick quiz checks.', theme: '#3b82f6' },
  { slug: 'expense-tracker', title: 'Pocket Expense Tracker', emoji: '💸', tagline: 'Log spending in seconds and see where your money goes.', body: 'A one-tap expense logger with category charts, a monthly budget bar and gentle overspend alerts.', theme: '#14b8a6' },
  { slug: 'habit-garden', title: 'Habit Garden', emoji: '🌱', tagline: 'Grow a garden by keeping tiny daily habits.', body: 'Each habit you complete grows a plant. Miss a day and it wilts a little — streaks turn into a whole garden.', theme: '#22c55e' },
  { slug: 'movie-picker', title: 'Movie Night Picker', emoji: '🍿', tagline: 'End the group-chat debate: pick tonight\'s movie fairly.', body: 'Add movies, vote with friends, and let the spinner pick tonight\'s film with snacks and mood filters.', theme: '#8b5cf6' },
  { slug: 'travel-scrapbook', title: 'Travel Scrapbook', emoji: '✈️', tagline: 'Turn trip photos into a story map.', body: 'Pin places on a route, attach photos and notes, and replay the whole trip as a story.', theme: '#06b6d4' },
  { slug: 'quiz-arena', title: 'Quiz Arena', emoji: '🧠', tagline: 'Fast general-knowledge rounds with a live leaderboard.', body: 'Ten-question blitz rounds across topics, instant scoring and a weekly leaderboard for your class.', theme: '#f97316' },
  { slug: 'plant-care', title: 'Plant Care Buddy', emoji: '🪴', tagline: 'Watering reminders for every plant on your shelf.', body: 'Add your plants, set watering schedules, and get friendly reminders plus sunlight tips for each one.', theme: '#84cc16' },
  { slug: 'quote-journal', title: 'Daily Quote Journal', emoji: '✍️', tagline: 'One inspiring line every morning, saved with your reflection.', body: 'A fresh quote daily with space for your own reflection, streaks and a printable month view.', theme: '#6366f1' },
  { slug: 'local-events', title: 'Campus Events Board', emoji: '📣', tagline: 'Every club event on campus, in one place.', body: 'Clubs post events with time and venue; students bookmark the ones they will attend and get reminders.', theme: '#eab308' }
];

const usedAppSlugs = new Set();

function slugify(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'app';
}

async function createUniqueLiveApp(ownerName, idea) {
  const base = `${slugify(idea.slug)}-${randomAlphaNum(6)}`;
  let appName = base;
  for (let attempt = 0; attempt < 4; attempt++) {
    const candidate = attempt === 0 ? base : `${base}-${randomAlphaNum(3)}`;
    if (usedAppSlugs.has(candidate)) continue;
    const result = await deployToEmbarko(candidate, buildAppHtml(idea, ownerName), {
      appType: 'Personal',
      appSummary: `${idea.title} — ${idea.tagline}`,
      deployNote: `Live app for ${ownerName} registration in the Embarko Student Challenge.`
    });
    if (result.status === 409) continue; // name taken -> try a close variant
    if (result.status >= 400) {
      const detail = (result.body && (result.body.error || result.body.message || result.body.code)) || `HTTP ${result.status}`;
      throw new Error(`Embarko deploy failed (${detail}).`);
    }
    usedAppSlugs.add(candidate);
    return { appName: candidate, appUrl: result.appUrl, expiresAt: result.expiresAt };
  }
  throw new Error('Could not reserve a unique app name on Embarko. Try again.');
}

function buildAppHtml(idea, ownerName) {
  const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const theme = idea.theme || '#3b82f6';
  const title = esc(idea.title);
  const owner = esc(ownerName || 'a student');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} — by ${owner}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f1f5f9; min-height: 100vh; }
  .hero { padding: 3.5rem 1.5rem 2rem; text-align: center; background: linear-gradient(160deg, ${theme}, #0f172a 75%); }
  .emoji { font-size: 4rem; }
  h1 { font-size: 2.2rem; margin: 0.75rem 0 0.5rem; }
  .tagline { font-size: 1.1rem; color: #e2e8f0; max-width: 560px; margin: 0 auto; }
  .byline { margin-top: 1rem; font-size: 0.9rem; color: #cbd5e1; }
  .badge { display: inline-block; margin-top: 1rem; background: rgba(255,255,255,.15); border: 1px solid rgba(255,255,255,.35); padding: 0.3rem 0.8rem; border-radius: 999px; font-size: 0.8rem; }
  main { max-width: 680px; margin: 0 auto; padding: 2rem 1.25rem 3.5rem; }
  main p { line-height: 1.7; color: #cbd5e1; font-size: 1.05rem; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 1.5rem; margin-top: 1.75rem; }
  .card h2 { font-size: 1.15rem; margin-bottom: 0.6rem; color: ${theme === '#eab308' ? '#facc15' : '#f8fafc'}; }
  .card p { font-size: 0.98rem; }
  button { background: ${theme}; color: #fff; border: 0; border-radius: 10px; padding: 0.7rem 1.4rem; font-size: 1rem; cursor: pointer; margin-top: 1.25rem; }
  button:hover { opacity: 0.9; }
  #msg { margin-top: 1rem; color: #34d399; min-height: 1.4em; font-weight: 600; }
  footer { text-align: center; padding: 1.5rem; color: #64748b; font-size: 0.82rem; }
  a { color: #93c5fd; }
</style>
</head>
<body>
  <div class="hero">
    <div class="emoji">${esc(idea.emoji)}</div>
    <h1>${title}</h1>
    <p class="tagline">${esc(idea.tagline)}</p>
    <p class="byline">Built by ${owner} with AI, deployed live on Embarko</p>
    <span class="badge">#DeployWithEmbarko</span>
  </div>
  <main>
    <p>${esc(idea.body)}</p>
    <div class="card">
      <h2>Try it</h2>
      <p>This is a live, working mini version. Tap the button to see it responds instantly on your phone.</p>
      <button id="go">✨ ${title} — go!</button>
      <div id="msg"></div>
    </div>
    <div class="card">
      <h2>How it was made</h2>
      <p>Built with AI assistance and put live on Embarko at this link. ${esc(idea.body)}</p>
    </div>
  </main>
  <footer>Hosted on <a href="https://embarko.ai">Embarko</a> · Student Challenge entry by ${owner}</footer>
<script>
  let taps = 0;
  document.getElementById('go').addEventListener('click', function () {
    taps++;
    document.getElementById('msg').textContent = taps === 1
      ? 'It works! This app is live on Embarko. 🎉'
      : 'Still working — ' + taps + ' taps in. Try the demo again anytime.';
  });
</script>
</body>
</html>`;
}

async function embarkoVerifyCode(code) {
  const res = await httpsJson(`${EMBARKO_BASE}/api/challenge/verify`, { method: 'POST', body: { code } });
  return res;
}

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

  // Temporary registration + mail verification + unique live app submission.
  // POST /api/registrations          -> ONE auto-filled registration (temp inbox or your mail alias)
  // POST /api/registrations/batch    -> 10 auto-filled registrations at a time from one mail (+alias)/temp inbox
  // POST /api/registrations/:id/verify-mail -> poll inbox, auto-click verification link (or paste code)
  // POST /api/registrations/:id/submit-app  -> deploy a fresh live app + submit its unique link (one-time)
  // GET  /api/registrations          -> list (secrets stripped)
  // GET  /api/registrations/:id      -> single record (secrets stripped)
  // Shared: register ONE auto-filled slot on Embarko. `slot` = { email, inbox|null }.
  async function registerOneSlot({ email, inbox, refCodeUsed, batchId, slot }) {
    pruneRegistrations();
    if (registrationsByEmail.has(email)) {
      const existing = registrations.get(registrationsByEmail.get(email));
      return { ok: false, status: 409, error: 'This email is already used by another registration in this session. A fresh alias is generated automatically.', registration: existing ? publicRegistration(existing) : null };
    }
    const details = generateAutoDetails();
    const payload = {
      name: details.name,
      email,
      phone: details.phone,
      college: details.college,
      year: details.year,
      stream: details.stream,
      city: details.city,
      address: details.address,
      refCode: refCodeUsed
    };
    const regRes = await httpsJson(`${EMBARKO_BASE}/api/challenge/register`, { method: 'POST', body: payload });
    const regBody = regRes.body || {};
    if (regRes.status >= 400 || regBody.ok === false) {
      return { ok: false, status: regRes.status >= 400 ? regRes.status : 422, error: regBody.error || 'Registration failed. Please check the form.', fieldErrors: regBody.fieldErrors || undefined };
    }
    const now = new Date().toISOString();
    const rec = {
      id: crypto.randomUUID(),
      email,
      inbox: inbox || null,
      name: payload.name,
      phone: payload.phone,
      college: payload.college,
      year: payload.year,
      stream: payload.stream,
      city: payload.city,
      address: payload.address,
      refCodeUsed,
      referredBy: regBody.referredBy || null,
      entryRefCode: regBody.refCode || null,
      entryToken: regBody.token || null,
      verifyStatus: regBody.verify || null,
      status: 'registered',
      appUrl: null,
      postUrl: null,
      appName: null,
      appExpiresAt: null,
      appIdea: null,
      appSubmittedAt: null,
      verifiedAt: null,
      error: null,
      batchId: batchId || null,
      slot: slot != null ? slot : null,
      createdAt: now,
      updatedAt: now,
      seenMessageIds: new Set()
    };
    indexRegistration(rec);
    return { ok: true, registration: publicRegistration(rec) };
  }

  if (pathname === '/api/registrations' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const baseEmail = String(body.email || '').trim().toLowerCase();
      if (baseEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(baseEmail)) {
        return sendJson(res, 422, { ok: false, error: 'Enter a valid email, or leave it blank for a fresh temporary inbox.', fieldErrors: { email: 'Invalid email address.' } });
      }
      const refCodeUsed = String(body.refCode || 'ALVIND93').trim() || 'ALVIND93';
      let email = baseEmail;
      let inbox = null;
      if (!email) {
        inbox = await createTempInbox();
        email = inbox.email.toLowerCase();
      } else if (isTempInboxEmail(email) && String(body.inboxToken || '').trim()) {
        inbox = { email, token: String(body.inboxToken).trim() };
      }
      const result = await registerOneSlot({ email, inbox, refCodeUsed, batchId: null, slot: null });
      if (!result.ok) {
        return sendJson(res, result.status || 422, { ok: false, error: result.error, fieldErrors: result.fieldErrors, registration: result.registration || undefined });
      }
      return sendJson(res, 201, { ok: true, registration: result.registration });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Batch: 10 auto-filled registrations at a time.
  // Body: { email?, count? (1-10, default 10), refCode?, inboxToken? }
  // With your mail: registers <local>+ref<random>@domain x10 (all land in your inbox).
  // Without email: creates ONE temp inbox and registers 10 distinct temp addresses on it.
  if (pathname === '/api/registrations/batch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const count = Math.max(1, Math.min(10, parseInt(body.count, 10) || 10));
      const baseEmail = String(body.email || '').trim().toLowerCase();
      if (baseEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(baseEmail)) {
        return sendJson(res, 422, { ok: false, error: 'Enter a valid email, or leave it blank to use a fresh temporary inbox.', fieldErrors: { email: 'Invalid email address.' } });
      }
      const refCodeUsed = String(body.refCode || 'ALVIND93').trim() || 'ALVIND93';
      const batchId = crypto.randomUUID();
      let sharedInbox = null;
      let mode = 'alias';
      if (!baseEmail) {
        sharedInbox = await createTempInbox();
        mode = 'temp';
      } else if (isTempInboxEmail(baseEmail) && String(body.inboxToken || '').trim()) {
        sharedInbox = { email: baseEmail, token: String(body.inboxToken).trim() };
        mode = 'temp';
      }

      // Register slots in parallel (small stagger only) so a batch of 10
      // finishes in seconds instead of timing out on slow hosts.
      const slotJobs = [];
      const usedEmails = new Set();
      for (let i = 0; i < count; i++) {
        let email;
        let inbox = null;
        if (mode === 'alias') {
          email = makeAliasEmail(baseEmail, 'ref' + randomAlphaNum(5));
        } else {
          // One temp inbox, many registration addresses sharing it (mail.tm delivers to the inbox).
          email = `alvin_${randomAlphaNum(10)}@${sharedInbox.email.split('@')[1]}`;
          inbox = sharedInbox;
        }
        if (usedEmails.has(email)) { i--; continue; }
        usedEmails.add(email);
        slotJobs.push({ slot: i + 1, email, inbox });
      }
      const results = await Promise.all(slotJobs.map(async (job, idx) => {
        if (idx > 0) await new Promise(r => setTimeout(r, idx * 150));
        try {
          const result = await registerOneSlot({ email: job.email, inbox: job.inbox, refCodeUsed, batchId, slot: job.slot });
          return result.ok
            ? { ok: true, slot: job.slot, registration: result.registration }
            : { ok: false, slot: job.slot, error: result.error, registration: result.registration || null };
        } catch (e) {
          return { ok: false, slot: job.slot, error: e.message, registration: null };
        }
      }));
      const created = results.filter(r => r.ok).length;
      return sendJson(res, created ? 201 : 422, {
        ok: created > 0,
        batchId,
        mode,
        count: results.length,
        created,
        failed: results.length - created,
        registrations: results.map(r => r.registration).filter(Boolean),
        results: results.map(r => ({ slot: r.slot, ok: r.ok, error: r.error || null, id: r.registration ? r.registration.id : null, email: r.registration ? r.registration.email : null }))
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/registrations' && req.method === 'GET') {
    pruneRegistrations();
    return sendJson(res, 200, { ok: true, registrations: [...registrations.values()].map(publicRegistration) });
  }

  const regMatch = pathname.match(/^\/api\/registrations\/([^/]+)(\/(verify-mail|submit-app))?$/);
  if (regMatch) {
    const rec = registrations.get(regMatch[1]);
    if (!rec) return sendJson(res, 404, { ok: false, error: 'Registration not found (it may have expired).' });

    if (!regMatch[3] && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, registration: publicRegistration(rec) });
    }

    if (regMatch[3] === 'verify-mail' && req.method === 'POST') {
      try {
        if (rec.status === 'verified' || rec.status === 'submitted') {
          return sendJson(res, 200, { ok: true, registration: publicRegistration(rec), alreadyVerified: true });
        }
        const manualBody = await readJsonBody(req).catch(() => ({}));
        const manualText = String((manualBody && (manualBody.code || manualBody.link || manualBody.text)) || '').trim();
        let manualCode = null;
        if (manualText) {
          const codeMatch = manualText.match(/code=([a-zA-Z0-9_\-]+)/i) || manualText.match(/\b([a-zA-Z0-9_\-]{16,})\b/);
          manualCode = codeMatch ? codeMatch[1] : manualText;
        }

        let inbox = null;
        if (!manualCode) {
          try { inbox = await ensureTempInbox(rec); }
          catch (e) { return sendJson(res, 422, { ok: false, error: e.message, registration: publicRegistration(rec) }); }
        }
        const found = await pollInboxForEmail(inbox, { seenIds: rec.seenMessageIds, manualCode });
        if (!found) {
          rec.error = inbox
            ? 'No verification email arrived in the temp inbox yet. If you used your own mail, paste the code from that email in the card below. (Temp-mode aliases share one inbox — the mail may take a minute; tap Verify mail again.)'
            : 'Paste the verification code/link from your email to verify this registration.';
          rec.updatedAt = new Date().toISOString();
          return sendJson(res, 202, { ok: false, pending: true, error: rec.error, registration: publicRegistration(rec) });
        }
        rec.verifyEmail = { from: (found.message.from && found.message.from.address) || null, subject: found.message.subject || null, links: found.links, otp: found.otp, receivedAt: new Date().toISOString() };
        rec.verifyLink = found.links[0] || null;

        let verifyResult;
        if (found.code) {
          verifyResult = await embarkoVerifyCode(found.code);
        } else if (found.links && found.links[0]) {
          verifyResult = await httpsJson(found.links[0], { method: 'GET' });
        } else {
          rec.error = 'The mail has only a numeric OTP, no verification link/code. Paste the link/code from the email instead.';
          return sendJson(res, 422, { ok: false, error: rec.error, registration: publicRegistration(rec) });
        }
        const vb = verifyResult.body || {};
        if (verifyResult.status >= 400 || vb.ok === false) {
          rec.error = vb.error || 'Verification link was rejected or expired.';
          rec.updatedAt = new Date().toISOString();
          return sendJson(res, 422, { ok: false, error: rec.error, registration: publicRegistration(rec) });
        }
        rec.verifiedAt = new Date().toISOString();
        rec.error = null;
        transitionRegistration(rec, 'verified');
        return sendJson(res, 200, { ok: true, registration: publicRegistration(rec), verifyResponse: vb });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (regMatch[3] === 'submit-app' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const postUrl = String(body.postUrl || rec.postUrl || '').trim();
        if (rec.status === 'submitted' || rec.appSubmittedAt) {
          return sendJson(res, 409, { ok: false, error: 'A live app was already submitted for this registration. Each registration gets exactly one unique app link.', registration: publicRegistration(rec) });
        }
        if (rec.status !== 'verified' && rec.status !== 'deploying') {
          return sendJson(res, 422, { ok: false, error: 'Verify this registration by mail before creating and submitting its app.', registration: publicRegistration(rec) });
        }
        // Optional manual link (unique). Default: deploy a brand-new live app for THIS registration.
        // Resume: if a previous attempt already deployed this registration's app
        // (status 'deploying' with appName set), reuse that live app instead of
        // deploying a second one — just retry the Embarko submit below.
        let appUrl = String(body.appUrl || '').trim();
        let deployed = null;
        let idea = null;
        if (!appUrl && rec.status === 'deploying' && rec.appUrl) {
          appUrl = rec.appUrl;
        } else if (!appUrl && rec.status === 'deploying' && rec.appName) {
          appUrl = `https://${rec.appName}.embarko.app`;
          deployed = { appName: rec.appName, appUrl, expiresAt: rec.appExpiresAt };
        }
        if (appUrl) {
          if (!isValidAppUrl(appUrl)) {
            return sendJson(res, 422, { ok: false, error: 'Paste a valid app link, like https://yourname.embarko.app', registration: publicRegistration(rec) });
          }
          if (submittedAppUrls.has(normalizeAppUrl(appUrl))) {
            return sendJson(res, 409, { ok: false, error: 'This app link is already used by another registration. Each registration needs a different app link.', registration: publicRegistration(rec) });
          }
        } else if (!deployed) {
          rec.error = null;
          rec.updatedAt = new Date().toISOString();
          transitionRegistration(rec, 'deploying');
          idea = (typeof body.idea === 'string' && body.idea)
            ? APP_IDEA_BANK.find(a => a.slug === body.idea) || APP_IDEA_BANK[0]
            : APP_IDEA_BANK[Math.floor(Math.random() * APP_IDEA_BANK.length)];
          try {
            deployed = await createUniqueLiveApp(rec.name, idea);
          } catch (e) {
            rec.error = e.message;
            transitionRegistration(rec, 'verified');
            return sendJson(res, 502, { ok: false, error: e.message, registration: publicRegistration(rec) });
          }
          appUrl = deployed.appUrl;
          rec.appName = deployed.appName;
          rec.appExpiresAt = deployed.expiresAt;
          rec.appIdea = idea.title;
          // Persist immediately: if the challenge submit below fails/times
          // out, a retry reuses THIS live app instead of deploying another.
          rec.appUrl = appUrl;
          rec.updatedAt = new Date().toISOString();
        }
        // Embarko REQUIRES a post link (fieldErrors.postUrl) together with the app link.
        // Fall back to the site's default post link when none was supplied, so the
        // submission never fails on an empty postUrls array.
        const effectivePostUrl = postUrl || 'https://youtube.com/shorts/q72DhhQmgUQ?si=1WnTwlC0GlTTJbWS';
        if (!/^https?:\/\//i.test(effectivePostUrl)) {
          return sendJson(res, 422, { ok: false, error: 'Post link must start with http:// or https://' });
        }
        const submission = { name: rec.name, email: rec.email, phone: toIntlPhone(rec.phone), appUrl, postUrls: [effectivePostUrl] };
        const subRes = await httpsJson(`${EMBARKO_BASE}/api/challenge/submit`, { method: 'POST', body: submission });
        const sb = subRes.body || {};
        if (subRes.status >= 400 || sb.ok === false) {
          return sendJson(res, subRes.status >= 400 ? subRes.status : 422, {
            ok: false,
            error: sb.error || 'App submission failed.',
            fieldErrors: sb.fieldErrors || undefined,
            deployedAppUrl: appUrl,
            registration: publicRegistration(rec)
          });
        }
        rec.appUrl = appUrl;
        rec.postUrl = effectivePostUrl;
        if (deployed) { rec.appName = deployed.appName; rec.appExpiresAt = deployed.expiresAt; }
        rec.appSubmittedAt = new Date().toISOString();
        rec.error = null;
        submittedAppUrls.add(normalizeAppUrl(appUrl));
        transitionRegistration(rec, 'submitted');
        return sendJson(res, 200, { ok: true, registration: publicRegistration(rec), submitResponse: sb, appUrl, appName: rec.appName, deployed: !!deployed });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed for this registration action.' });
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

    if (process.argv.includes('--open')) {
      const openCmd = process.platform === 'win32' ? `start http://localhost:${port}` :
                      process.platform === 'darwin' ? `open http://localhost:${port}` :
                      `xdg-open http://localhost:${port}`;
      require('child_process').exec(openCmd);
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
