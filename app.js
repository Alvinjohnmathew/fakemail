/**
 * TempMail Studio & Verification Engine
 * Features:
 * - 10-Entry Bulk Verification Station
 * - Automatic Mail & Link Capture:
 *   1) Live Auto-Clipboard Streamer (Detects when you copy from Gmail / Outlook / Webmail)
 *   2) Built-in Live Disposable Mailbox (Mail.tm engine with auto-copy and auto-verify)
 *   3) Direct Gmail / IMAP Inbox Auto-Sync (Connects to your mail and streams links)
 *   4) Global Paste & Drop Support (Press Ctrl+V anywhere to extract links)
 * - Personal Account Submission (Alvin's legitimate App & Video)
 */

const SLOT_COUNT = 10;
const SUBMITTED_URLS_STORAGE_KEY = 'embarko_submitted_app_urls_v1';
const BASE_ALIAS_STORAGE_KEY = 'fakemail_base_alias_email_v1';
const MAILBOXES_STORAGE_KEY = 'fakemail_mailboxes_v1';
const TEMP_MAIL_PROVIDERS = ['https://api.mail.tm', 'https://api.mail.gw'];

const state = {
  refCode: 'ALVIND93',
  soundAlerts: true,
  autoVerifyIncoming: true,
  clipboardMonitoring: true,
  lastCapturedText: '',
  capturedLinksLog: [],
  submittedAppUrls: new Set(),
  generatedAliases: [],
  // Temp Mailbox state
  mailboxes: [],
  availableDomains: [],
  tempEmail: '',
  tempToken: '',
  tempDomain: '',
  tempApiBase: 'https://api.mail.tm',
  tempPollingTimer: null,
  tempPollingInFlight: false,
  seenTempMessageIds: new Set(),
  tempMessages: [],
  // IMAP Monitor state
  imapActive: false,
  imapPollingTimer: null,
  imapTotalScanned: 0
};

// Web Audio API Chime
function playChime() {
  if (!state.soundAlerts) return;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.5);
  } catch (e) {}
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span>${type === 'success' ? '✅' : type === 'warning' ? '⚠️' : 'ℹ️'}</span>
    <span>${escapeHtml(message)}</span>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    setTimeout(() => toast.remove(), 250);
  }, 3500);
}

async function copyToClipboard(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} to clipboard!`, 'success');
  } catch (err) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
    showToast(`${label} to clipboard!`, 'success');
  }
}

function getRandomString(length = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

async function safeFetch(url, options = {}) {
  try {
    const response = await fetch(url, options);
    if (!response.ok && response.status !== 401 && response.status !== 400 && response.status !== 422) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response;
  } catch (err) {
    if (window.location.protocol.startsWith('http') && !url.includes('/api/proxy')) {
      const proxyUrl = `/api/proxy?url=${encodeURIComponent(url)}`;
      return await fetch(proxyUrl, options);
    }
    throw err;
  }
}

/* ========================================================
   VERIFICATION LINK & OTP EXTRACTOR
======================================================== */
function cleanExtractedUrl(rawUrl) {
  if (!rawUrl) return '';
  return rawUrl
    .replace(/&amp;/gi, '&')
    .replace(/[.,);'"\]>]+$/, '')
    .trim();
}

function isSafeHttpUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

function extractOtpCode(text) {
  if (!text) return null;
  const otpMatch =
    text.match(/(?:code|otp|pin|verification code)[\s:\-—]+([0-9]{4,8})\b/i) ||
    text.match(/\b([0-9]{6})\b/);
  return otpMatch ? otpMatch[1] : null;
}

function renderSafeTextWithLinks(text) {
  if (!text) return '';
  const urlRegex = /https?:\/\/[^\s"'<>]+/gi;
  let result = '';
  let lastIndex = 0;
  let match;

  while ((match = urlRegex.exec(text)) !== null) {
    result += escapeHtml(text.slice(lastIndex, match.index));
    const raw = match[0];
    const clean = cleanExtractedUrl(raw);
    const trailing = raw.slice(clean.length);
    if (isSafeHttpUrl(clean)) {
      result += `<a href="${escapeHtml(clean)}" target="_blank" rel="noopener noreferrer" style="color: #60a5fa; text-decoration: underline; word-break: break-all;">${escapeHtml(clean)}</a>`;
    } else {
      result += escapeHtml(clean);
    }
    result += escapeHtml(trailing);
    lastIndex = urlRegex.lastIndex;
  }

  result += escapeHtml(text.slice(lastIndex));
  return result.replace(/\r?\n/g, '<br>');
}

function extractVerificationLinks(text) {
  if (!text) return [];
  const links = [];

  const pushClean = (raw) => {
    const clean = cleanExtractedUrl(raw);
    if (clean && isSafeHttpUrl(clean) && !links.includes(clean)) {
      links.push(clean);
    }
  };

  // 1. Embarko verify link
  const embarkoMatches = text.match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=[a-zA-Z0-9_\-]+/gi) || [];
  for (const m of embarkoMatches) pushClean(m);

  // 2. Generic verify / confirm / activate links
  const genericMatches = text.match(/https?:\/\/[^\s"'<>]+(?:verify|verification|confirm|confirmation|activate|token=|code=)[^\s"'<>]+/gi) || [];
  for (const gm of genericMatches) pushClean(gm);

  // 3. Raw 20-32 char code
  const codeMatch = text.match(/\b([a-zA-Z0-9_\-]{20,32})\b/);
  if (codeMatch && !links.length && !text.includes(' ') && text.trim().length <= 40) {
    pushClean(`https://embarko.ai/challenge/verify?code=${codeMatch[1]}`);
  }

  return links;
}

// Extract 24-character verification code from URL or text
function parseVerifyCode(inputStr) {
  if (!inputStr) return null;
  const str = inputStr.trim();
  const urlMatch = str.match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=([a-zA-Z0-9_\-]+)/i);
  if (urlMatch && urlMatch[1]) return urlMatch[1];

  const codeMatch = str.match(/code=([a-zA-Z0-9_\-]+)/i);
  if (codeMatch && codeMatch[1]) return codeMatch[1];

  if (str.length >= 20 && str.length <= 32 && !str.includes(' ') && !str.includes('/')) {
    return str;
  }
  return null;
}

/* ========================================================
   AUTOMATIC LINK INGESTION ENGINE
======================================================== */
async function autoIngestCapturedLink(link, source = 'Clipboard') {
  if (!link) return;
  link = link.trim();

  // Prevent duplicate ingestion within last 3 seconds
  if (state.capturedLinksLog.length > 0 && state.capturedLinksLog[0].link === link && (Date.now() - (state.capturedLinksLog[0].ts || 0)) < 3000) {
    return;
  }

  // Find next empty slot or cycle back
  let targetSlot = -1;
  for (let i = 1; i <= 10; i++) {
    const input = document.getElementById(`slotInput_${i}`);
    if (input && !input.value.trim()) {
      targetSlot = i;
      break;
    }
  }
  if (targetSlot === -1) {
    targetSlot = 1; // cycle back
  }

  const input = document.getElementById(`slotInput_${targetSlot}`);
  const statusEl = document.getElementById(`slotStatus_${targetSlot}`);
  if (input) {
    input.value = link;
    if (statusEl) {
      statusEl.innerHTML = `<span style="color: #60a5fa; font-weight: 600;">📥 Auto-filled (${escapeHtml(source)})</span>`;
    }
  }

  if (source.toLowerCase().includes('mailbox') && state.tempEmail) {
    const emailInput = document.getElementById(`slotEmail_${targetSlot}`);
    if (emailInput && !emailInput.value.trim()) {
      emailInput.value = state.tempEmail;
    }
  }

  // Ensure clean link is in clipboard
  try {
    await navigator.clipboard.writeText(link);
  } catch (e) {}

  // Log in captured activity feed
  const logItem = {
    link,
    source,
    slot: targetSlot,
    ts: Date.now(),
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    status: 'Pending'
  };
  state.capturedLinksLog.unshift(logItem);
  renderCapturedLog();

  playChime();
  showToast(`✨ Automatically copied link from ${source} into Slot #${targetSlot}!`, 'success');

  // If auto-verify is enabled, trigger verification
  if (state.autoVerifyIncoming) {
    setTimeout(async () => {
      const ok = await verifySlot(targetSlot);
      logItem.status = ok ? 'Verified ✅' : 'Failed ❌';
      renderCapturedLog();
    }, 450);
  }
}

function renderCapturedLog() {
  const container = document.getElementById('capturedActivityFeed');
  if (!container) return;

  if (state.capturedLinksLog.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; color: #64748b; font-size: 0.8rem; padding: 1.5rem;">
        No links captured yet. Copy an email/link in your mail, use the in-app mailbox, or connect Gmail below.
      </div>
    `;
    return;
  }

  container.innerHTML = state.capturedLinksLog.slice(0, 15).map(item => `
    <div style="background: rgba(15, 23, 42, 0.7); border: 1px solid var(--border-color); border-radius: 8px; padding: 0.6rem 0.85rem; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap;">
      <div style="display: flex; align-items: center; gap: 0.5rem; flex: 1; min-width: 240px;">
        <span style="background: #3b82f6; color: white; font-weight: 700; font-size: 0.7rem; padding: 0.15rem 0.45rem; border-radius: 4px;">Slot #${item.slot}</span>
        <span style="font-size: 0.75rem; color: #94a3b8;">${escapeHtml(item.source)} &bull; ${item.time}</span>
        <div style="font-family: var(--font-mono); font-size: 0.75rem; color: #34d399; overflow: hidden; text-overflow: ellipsis; max-width: 380px;">${escapeHtml(item.link)}</div>
      </div>
      <div style="display: flex; align-items: center; gap: 0.5rem;">
        <span style="font-size: 0.75rem; font-weight: 700; color: ${item.status.includes('Verified') ? '#34d399' : item.status.includes('Failed') ? '#f87171' : '#60a5fa'};">
          ${item.status}
        </span>
        <button class="btn btn-sm btn-outline" onclick="copyToClipboard('${escapeHtml(item.link)}', 'Link')" style="padding: 0.2rem 0.5rem; font-size: 0.72rem;">📋 Copy</button>
      </div>
    </div>
  `).join('');
}

/* ========================================================
   10-ENTRY CONFIRMATION LINK VERIFICATION STATION
======================================================== */
async function verifySlot(index) {
  const input = document.getElementById(`slotInput_${index}`);
  const statusEl = document.getElementById(`slotStatus_${index}`);
  const btn = document.getElementById(`slotBtn_${index}`);

  const val = input ? input.value.trim() : '';
  if (!val) {
    showToast(`Slot #${index} is empty!`, 'warning');
    return false;
  }

  const code = parseVerifyCode(val);
  if (!code) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color: #f87171;">⚠️ Invalid link/code</span>`;
    }
    showToast(`Slot #${index}: Could not find verification code in link`, 'warning');
    return false;
  }

  if (statusEl) statusEl.innerHTML = `<span style="color: #60a5fa;">⏳ Verifying...</span>`;
  if (btn) btn.disabled = true;

  try {
    const res = await safeFetch('https://embarko.ai/api/challenge/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });

    const data = await res.json();
    if (res.ok && data.ok) {
      const studentName = data.name || 'Friend';
      const statusText = data.already ? 'Already Confirmed' : 'Verified (+Points!)';
      if (statusEl) {
        statusEl.innerHTML = `<span style="color: #34d399; font-weight: 700;">✅ ${statusText} &bull; ${escapeHtml(studentName)}</span>`;
      }
      playChime();
      showToast(`Slot #${index}: ✅ Verified ${studentName}! Points credited to ALVIND93!`, 'success');
      return true;
    } else {
      const err = data.error || 'Link expired or invalid';
      if (statusEl) {
        statusEl.innerHTML = `<span style="color: #f87171;">❌ ${escapeHtml(err)}</span>`;
      }
      showToast(`Slot #${index}: ${err}`, 'warning');
      return false;
    }
  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color: #f87171;">❌ ${escapeHtml(err.message)}</span>`;
    }
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Verify all 10 slots in 1 click
async function verifyAll10Slots() {
  const masterBtn = document.getElementById('btnVerifyAllSlots');
  if (masterBtn) masterBtn.disabled = true;

  showToast('Starting verification of all filled slots...', 'info');

  let successCount = 0;
  let filledCount = 0;

  for (let i = 1; i <= 10; i++) {
    const input = document.getElementById(`slotInput_${i}`);
    if (input && input.value.trim()) {
      filledCount++;
      const ok = await verifySlot(i);
      if (ok) successCount++;
      await new Promise(r => setTimeout(r, 600));
    }
  }

  if (filledCount === 0) {
    showToast('Please paste or capture at least one verification link in the slots!', 'warning');
  } else {
    showToast(`🎉 Batch complete! Successfully verified ${successCount} of ${filledCount} entries!`, 'success');
    playChime();
  }

  if (masterBtn) masterBtn.disabled = false;
}

// Auto-fill all 10 slots from a multi-line pasted text
function autoDistributeLinks() {
  const pasteBox = document.getElementById('bulkPasteBox');
  if (!pasteBox) return;

  const text = pasteBox.value.trim();
  if (!text) {
    showToast('Please paste your links into the box above first!', 'warning');
    pasteBox.focus();
    return;
  }

  const matches = extractVerificationLinks(text);
  if (!matches || matches.length === 0) {
    showToast('No valid verification links found in pasted text', 'warning');
    return;
  }

  let filled = 0;
  for (let i = 0; i < Math.min(10, matches.length); i++) {
    const input = document.getElementById(`slotInput_${i + 1}`);
    const statusEl = document.getElementById(`slotStatus_${i + 1}`);
    if (input) {
      input.value = matches[i];
      if (statusEl) statusEl.innerHTML = `<span style="color: #94a3b8;">Ready to verify</span>`;
      filled++;
    }
  }

  showToast(`Distributed ${filled} link(s) across the verification bars below!`, 'success');
  pasteBox.value = '';
}

function clearAllSlots() {
  for (let i = 1; i <= SLOT_COUNT; i++) {
    const fields = [
      `slotInput_${i}`,
      `slotName_${i}`,
      `slotEmail_${i}`,
      `slotPhone_${i}`,
      `slotAppUrl_${i}`,
      `slotPostUrl_${i}`
    ];
    for (const id of fields) {
      const el = document.getElementById(id);
      if (el) el.value = '';
    }
    const appInput = document.getElementById(`slotAppUrl_${i}`);
    if (appInput) appInput.style.borderColor = '';

    const statusEl = document.getElementById(`slotStatus_${i}`);
    if (statusEl) statusEl.innerHTML = '';

    const submitStatusEl = document.getElementById(`slotSubmitStatus_${i}`);
    if (submitStatusEl) submitStatusEl.innerHTML = '';
  }
  showToast('Cleared all 10 slots', 'info');
}

/* ========================================================
   MODE 1: LIVE AUTO-CLIPBOARD STREAMER
======================================================== */
async function checkClipboardForMail(force = false) {
  if (!state.clipboardMonitoring && !force) return;
  try {
    const text = await navigator.clipboard.readText();
    if (!text) {
      if (force) showToast('Clipboard is empty', 'warning');
      return;
    }
    if (text === state.lastCapturedText && !force) return;

    const links = extractVerificationLinks(text);
    if (links.length > 0) {
      state.lastCapturedText = text;
      for (const link of links) {
        await autoIngestCapturedLink(link, 'Clipboard');
      }
    } else if (force) {
      showToast('No verification link found in clipboard content', 'warning');
    }
  } catch (err) {
    if (force) {
      showToast('Clipboard access was blocked. Please grant clipboard permission.', 'warning');
    }
  }
}

function toggleClipboardMonitor() {
  const toggle = document.getElementById('toggleClipboardSync');
  state.clipboardMonitoring = toggle ? toggle.checked : !state.clipboardMonitoring;
  const statusBadge = document.getElementById('clipboardStatusBadge');
  if (statusBadge) {
    if (state.clipboardMonitoring) {
      statusBadge.innerHTML = `<span class="pulse-dot"></span><span>Auto-Clipboard: ON</span>`;
      statusBadge.style.borderColor = '#10b981';
      showToast('🟢 Auto-Clipboard is ACTIVE: Copy any link in Gmail and it streams here automatically!', 'success');
    } else {
      statusBadge.innerHTML = `<span style="color: #94a3b8;">Auto-Clipboard: OFF</span>`;
      statusBadge.style.borderColor = 'var(--border-color)';
      showToast('Auto-Clipboard paused', 'info');
    }
  }
}

function toggleAutoVerifyIncoming() {
  const toggle = document.getElementById('toggleAutoVerify');
  state.autoVerifyIncoming = toggle ? toggle.checked : !state.autoVerifyIncoming;
  showToast(state.autoVerifyIncoming ? '⚡ Auto-Verify ON: Incoming links will verify automatically!' : 'Auto-Verify turned OFF', 'info');
}

// Window focus listener: whenever user copies in Gmail and clicks back on this tab
window.addEventListener('focus', () => {
  if (state.clipboardMonitoring) {
    checkClipboardForMail(false);
  }
});

// Global paste listener: user presses Ctrl+V anywhere on page
window.addEventListener('paste', (e) => {
  const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
  if (activeTag === 'textarea' || activeTag === 'input') return; // let input handle it

  const pastedText = (e.clipboardData || window.clipboardData)?.getData('text');
  if (pastedText) {
    const links = extractVerificationLinks(pastedText);
    if (links.length > 0) {
      e.preventDefault();
      links.forEach(l => autoIngestCapturedLink(l, 'Global Paste (Ctrl+V)'));
    }
  }
});

/* ========================================================
   MODE 2: BUILT-IN UNLIMITED LIVE DISPOSABLE MAILBOX
======================================================== */
function saveMailboxesToStorage() {
  try {
    const trimmed = state.mailboxes.slice(0, 40).map(mb => ({
      address: mb.address,
      password: mb.password,
      token: mb.token,
      domain: mb.domain,
      apiBase: mb.apiBase,
      createdAt: mb.createdAt,
      seenIds: Array.from(mb.seenIds || []),
      messages: (mb.messages || []).slice(0, 25)
    }));
    localStorage.setItem(MAILBOXES_STORAGE_KEY, JSON.stringify({
      activeAddress: state.tempEmail,
      mailboxes: trimmed
    }));
  } catch (e) {}
}

function loadMailboxesFromStorage() {
  try {
    const raw = localStorage.getItem(MAILBOXES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.mailboxes)) return null;
    state.mailboxes = parsed.mailboxes.map(mb => ({
      ...mb,
      apiBase: mb.apiBase || 'https://api.mail.tm',
      seenIds: new Set(mb.seenIds || []),
      messages: Array.isArray(mb.messages) ? mb.messages : []
    }));
    return parsed.activeAddress || (state.mailboxes[0] ? state.mailboxes[0].address : null);
  } catch (e) {
    return null;
  }
}

function getActiveMailbox() {
  return state.mailboxes.find(m => m.address === state.tempEmail) || null;
}

function syncActiveMailboxPointers(mb) {
  if (!mb) {
    state.tempEmail = '';
    state.tempToken = '';
    state.tempDomain = '';
    state.tempApiBase = 'https://api.mail.tm';
    state.tempMessages = [];
    state.seenTempMessageIds = new Set();
    return;
  }
  state.tempEmail = mb.address;
  state.tempToken = mb.token;
  state.tempDomain = mb.domain;
  state.tempApiBase = mb.apiBase || 'https://api.mail.tm';
  state.tempMessages = mb.messages;
  state.seenTempMessageIds = mb.seenIds;
}

async function loadAvailableDomains() {
  const select = document.getElementById('tempDomainSelect');
  const collected = [];

  for (const apiBase of TEMP_MAIL_PROVIDERS) {
    try {
      const domRes = await safeFetch(`${apiBase}/domains`);
      if (!domRes.ok) continue;
      const domData = await domRes.json();
      const active = (domData['hydra:member'] || [])
        .filter(d => d.isActive && d.domain)
        .map(d => ({ domain: d.domain, apiBase }));
      for (const item of active) {
        if (!collected.some(x => x.domain === item.domain)) {
          collected.push(item);
        }
      }
      if (collected.length > 0 && apiBase === 'https://api.mail.tm') {
        break;
      }
    } catch (e) {}
  }

  state.availableDomains = collected;

  if (select) {
    const current = select.value;
    select.innerHTML = `<option value="">Auto-select domain (${collected[0]?.domain || 'default'})</option>` +
      collected.map(d => `<option value="${escapeHtml(d.domain)}">@${escapeHtml(d.domain)}</option>`).join('');
    if (current && collected.some(d => d.domain === current)) {
      select.value = current;
    }
  }

  return collected;
}

async function initLiveMailbox(forceNew = false) {
  const addrEl = document.getElementById('tempEmailAddress');

  if (!forceNew) {
    const savedActive = loadMailboxesFromStorage();
    loadAvailableDomains();
    if (savedActive && state.mailboxes.length > 0) {
      selectMailbox(savedActive);
      return;
    }
  }

  if (addrEl) addrEl.textContent = 'Generating active mailbox...';

  try {
    let domains = state.availableDomains;
    if (!domains || domains.length === 0) {
      domains = await loadAvailableDomains();
    }
    if (!domains.length) throw new Error('No active temporary email domains available right now');

    const selectedDomain = document.getElementById('tempDomainSelect')?.value?.trim();
    const chosen = (selectedDomain && domains.find(d => d.domain === selectedDomain)) || domains[0];
    const apiBase = chosen.apiBase;

    const rawPrefix = document.getElementById('tempCustomUser')?.value?.trim().toLowerCase() || '';
    const cleanPrefix = rawPrefix.replace(/[^a-z0-9._-]/g, '');
    const username = cleanPrefix || `user_${getRandomString(8)}`;
    const password = `P@ss_${getRandomString(10)}!`;

    let address = `${username}@${chosen.domain}`;
    let accRes = await safeFetch(`${apiBase}/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, password })
    });

    if (accRes.status === 422) {
      address = `${username}_${getRandomString(4)}@${chosen.domain}`;
      accRes = await safeFetch(`${apiBase}/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, password })
      });
    }

    if (!accRes.ok) {
      const errData = await accRes.json().catch(() => ({}));
      throw new Error(errData['hydra:description'] || errData.detail || `Account creation failed (HTTP ${accRes.status})`);
    }

    const tokRes = await safeFetch(`${apiBase}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, password })
    });
    const tokData = await tokRes.json();
    if (!tokRes.ok || !tokData.token) {
      throw new Error(tokData.message || 'Failed to obtain mailbox token');
    }

    const newMailbox = {
      address,
      password,
      token: tokData.token,
      domain: chosen.domain,
      apiBase,
      createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      seenIds: new Set(),
      messages: []
    };

    state.mailboxes.unshift(newMailbox);
    syncActiveMailboxPointers(newMailbox);
    saveMailboxesToStorage();

    if (addrEl) addrEl.textContent = state.tempEmail;
    renderMailboxList();
    renderTempMessages();
    showToast(`Temporary email ready: ${state.tempEmail}`, 'success');

    startMailboxPolling();
  } catch (err) {
    if (addrEl) addrEl.textContent = 'Error creating mailbox (click Generate New Email to retry)';
    showToast(`Live mailbox error: ${err.message}`, 'warning');
  }
}

function startMailboxPolling() {
  if (state.tempPollingTimer) clearInterval(state.tempPollingTimer);
  state.tempPollingTimer = setInterval(() => pollTempMessages(false), 3000);
  pollTempMessages(false);
}

function selectMailbox(address) {
  const mb = state.mailboxes.find(m => m.address === address);
  if (!mb) return;
  syncActiveMailboxPointers(mb);
  saveMailboxesToStorage();

  const addrEl = document.getElementById('tempEmailAddress');
  if (addrEl) addrEl.textContent = mb.address;

  renderMailboxList();
  renderTempMessages();
  startMailboxPolling();
}

function selectMailboxByIndex(idx) {
  const mb = state.mailboxes[idx];
  if (mb) selectMailbox(mb.address);
}

function copyMailboxByIndex(idx) {
  const mb = state.mailboxes[idx];
  if (mb) copyToClipboard(mb.address, 'Email');
}

function deleteMailboxByIndex(idx) {
  const removed = state.mailboxes.splice(idx, 1)[0];
  if (!removed) return;

  if (removed.address === state.tempEmail) {
    if (state.mailboxes.length > 0) {
      selectMailbox(state.mailboxes[0].address);
      return;
    } else {
      syncActiveMailboxPointers(null);
      saveMailboxesToStorage();
      renderMailboxList();
      renderTempMessages();
      initLiveMailbox(true);
      return;
    }
  }

  saveMailboxesToStorage();
  renderMailboxList();
}

function clearSavedMailboxes() {
  state.mailboxes = [];
  syncActiveMailboxPointers(null);
  try { localStorage.removeItem(MAILBOXES_STORAGE_KEY); } catch (e) {}
  renderMailboxList();
  renderTempMessages();
  initLiveMailbox(true);
}

function renderMailboxList() {
  const container = document.getElementById('tempMailboxList');
  const countEl = document.getElementById('tempMailboxCount');
  if (countEl) countEl.textContent = String(state.mailboxes.length);
  if (!container) return;

  if (state.mailboxes.length === 0) {
    container.innerHTML = `<span style="font-size: 0.78rem; color: #64748b;">No generated mailboxes yet.</span>`;
    return;
  }

  container.innerHTML = state.mailboxes.map((mb, idx) => {
    const isActive = mb.address === state.tempEmail;
    const msgCount = (mb.messages || []).length;
    return `
      <div style="display: inline-flex; align-items: center; gap: 0.35rem; background: ${isActive ? 'rgba(59, 130, 246, 0.22)' : 'rgba(30, 41, 59, 0.7)'}; border: 1px solid ${isActive ? '#3b82f6' : 'var(--border-color)'}; border-radius: 9999px; padding: 0.22rem 0.55rem; font-size: 0.76rem;">
        <button onclick="selectMailboxByIndex(${idx})" style="background: none; border: none; color: ${isActive ? '#93c5fd' : '#cbd5e1'}; font-family: var(--font-mono); font-size: 0.75rem; cursor: pointer; font-weight: ${isActive ? '700' : '500'};">
          ${escapeHtml(mb.address)}
        </button>
        <span style="background: ${msgCount > 0 ? '#10b981' : '#334155'}; color: white; font-size: 0.68rem; font-weight: 700; padding: 0.05rem 0.35rem; border-radius: 9999px;">${msgCount}</span>
        <button onclick="copyMailboxByIndex(${idx})" title="Copy address" style="background: none; border: none; color: #94a3b8; cursor: pointer; font-size: 0.72rem;">📋</button>
        <button onclick="deleteMailboxByIndex(${idx})" title="Remove" style="background: none; border: none; color: #f87171; cursor: pointer; font-size: 0.72rem;">✕</button>
      </div>
    `;
  }).join('');
}

async function refreshMailboxToken(mb) {
  if (!mb || !mb.address || !mb.password) return false;
  try {
    const tokRes = await safeFetch(`${mb.apiBase || 'https://api.mail.tm'}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: mb.address, password: mb.password })
    });
    const tokData = await tokRes.json();
    if (tokRes.ok && tokData.token) {
      mb.token = tokData.token;
      if (mb.address === state.tempEmail) state.tempToken = tokData.token;
      saveMailboxesToStorage();
      return true;
    }
  } catch (e) {}
  return false;
}

async function pollTempMessages(manual = false) {
  const mb = getActiveMailbox();
  if (!mb || !mb.token) return;
  if (state.tempPollingInFlight) return;
  state.tempPollingInFlight = true;
  const apiBase = mb.apiBase || 'https://api.mail.tm';

  try {
    let res = await safeFetch(`${apiBase}/messages`, {
      headers: { 'Authorization': `Bearer ${mb.token}` }
    });

    if (res.status === 401) {
      const refreshed = await refreshMailboxToken(mb);
      if (!refreshed) return;
      res = await safeFetch(`${apiBase}/messages`, {
        headers: { 'Authorization': `Bearer ${mb.token}` }
      });
    }

    if (!res.ok) return;
    const data = await res.json();
    const messages = data['hydra:member'] || [];
    let newCount = 0;

    for (const msg of messages) {
      if (!mb.seenIds.has(msg.id)) {
        const fullRes = await safeFetch(`${apiBase}/messages/${msg.id}`, {
          headers: { 'Authorization': `Bearer ${mb.token}` }
        });
        if (!fullRes.ok) continue;
        const fullMsg = await fullRes.json();
        mb.seenIds.add(msg.id);
        newCount++;

        const textBody = fullMsg.text || '';
        const htmlBody = Array.isArray(fullMsg.html) ? fullMsg.html.join('\n') : (fullMsg.html || '');
        const content = `${textBody}\n${htmlBody}`;

        const links = extractVerificationLinks(content);
        const otp = extractOtpCode(content);

        const emailRecord = {
          id: msg.id,
          from: msg.from?.address || 'Unknown',
          subject: msg.subject || '(No Subject)',
          links,
          otp,
          textBody,
          htmlBody,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        };
        mb.messages.unshift(emailRecord);

        if (links.length > 0 && state.autoVerifyIncoming) {
          for (const l of links) {
            autoIngestCapturedLink(l, 'In-App Live Mailbox');
          }
        } else {
          playChime();
          showToast(`📬 New email received from ${emailRecord.from}`, 'success');
        }
      }
    }

    if (newCount > 0) {
      if (mb.address === state.tempEmail) {
        state.tempMessages = mb.messages;
      }
      saveMailboxesToStorage();
      renderMailboxList();
      renderTempMessages();
    } else if (manual) {
      showToast('Inbox checked — no new emails yet', 'info');
    }
  } catch (e) {
    if (manual) showToast(`Inbox check error: ${e.message}`, 'warning');
  } finally {
    state.tempPollingInFlight = false;
  }
}

function copyMessageLink(msgIdx, linkIdx) {
  const link = state.tempMessages[msgIdx]?.links?.[linkIdx];
  if (link) copyToClipboard(link, 'Verification Link');
}

function sendMessageLinkToStation(msgIdx, linkIdx) {
  const link = state.tempMessages[msgIdx]?.links?.[linkIdx];
  if (link) autoIngestCapturedLink(link, 'In-App Mailbox');
}

function copyMessageOtp(msgIdx) {
  const otp = state.tempMessages[msgIdx]?.otp;
  if (otp) copyToClipboard(otp, 'OTP Code');
}

function renderTempMessages() {
  const container = document.getElementById('tempMessagesList');
  if (!container) return;

  if (!state.tempMessages || state.tempMessages.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; color: #64748b; font-size: 0.82rem; padding: 1.5rem;">
        ⏳ Waiting for incoming emails at <strong style="color: #60a5fa;">${escapeHtml(state.tempEmail || '...')}</strong> — checking every 3s.
      </div>
    `;
    return;
  }

  container.innerHTML = state.tempMessages.map((item, msgIdx) => {
    const linksHtml = (item.links || []).map((link, linkIdx) => `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; background: rgba(0,0,0,0.35); padding: 0.45rem 0.65rem; border-radius: 6px; border: 1px solid rgba(16, 185, 129, 0.25);">
        <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" style="font-family: var(--font-mono); font-size: 0.76rem; color: #34d399; word-break: break-all; flex: 1; min-width: 200px; text-decoration: underline;">
          ${escapeHtml(link)}
        </a>
        <div style="display: flex; gap: 0.35rem; flex-wrap: wrap;">
          <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-accent" style="padding: 0.22rem 0.55rem; font-size: 0.72rem;">🔗 Open & Verify ↗</a>
          <button class="btn btn-sm btn-outline" onclick="copyMessageLink(${msgIdx}, ${linkIdx})" style="padding: 0.22rem 0.55rem; font-size: 0.72rem;">📋 Copy</button>
          <button class="btn btn-sm btn-primary" onclick="sendMessageLinkToStation(${msgIdx}, ${linkIdx})" style="padding: 0.22rem 0.55rem; font-size: 0.72rem;">⚡ Send to Bar</button>
        </div>
      </div>
    `).join('');

    const bodyPreview = item.textBody
      ? renderSafeTextWithLinks(item.textBody)
      : (item.htmlBody ? '<em style="color: #94a3b8;">(HTML-only email — expand Formatted HTML view below)</em>' : '<em style="color: #64748b;">(Empty message body)</em>');

    const htmlFrame = item.htmlBody
      ? `
        <details style="margin-top: 0.4rem;">
          <summary style="cursor: pointer; font-size: 0.75rem; color: #93c5fd;">🌐 View Formatted HTML Email</summary>
          <iframe sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc="${escapeHtml(item.htmlBody)}" style="width: 100%; height: 220px; border: 1px solid var(--border-color); border-radius: 6px; background: white; margin-top: 0.35rem;"></iframe>
        </details>
      `
      : '';

    return `
      <div style="background: rgba(15, 23, 42, 0.85); border: 1px solid var(--border-color); border-radius: 10px; padding: 0.85rem 1rem; display: flex; flex-direction: column; gap: 0.5rem;">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
          <div>
            <span style="font-weight: 700; color: #f8fafc; font-size: 0.88rem;">From: ${escapeHtml(item.from)}</span>
            <div style="font-size: 0.85rem; color: #e2e8f0; font-weight: 600; margin-top: 2px;">${escapeHtml(item.subject)}</div>
          </div>
          <div style="display: flex; align-items: center; gap: 0.45rem;">
            ${item.otp ? `<button class="btn btn-sm btn-outline" onclick="copyMessageOtp(${msgIdx})" style="padding: 0.18rem 0.5rem; font-size: 0.72rem; border-color: #f59e0b; color: #fbbf24;">🔑 OTP: ${escapeHtml(item.otp)}</button>` : ''}
            <span style="font-size: 0.72rem; color: #94a3b8;">${escapeHtml(item.time)}</span>
          </div>
        </div>

        ${linksHtml || '<span style="font-size: 0.75rem; color: #94a3b8;">No dedicated verification link detected — check clickable links in the message body below.</span>'}

        <div style="background: rgba(2, 6, 23, 0.55); border: 1px solid rgba(255,255,255,0.06); border-radius: 8px; padding: 0.65rem 0.8rem; font-size: 0.8rem; color: #cbd5e1; line-height: 1.5; max-height: 220px; overflow-y: auto;">
          ${bodyPreview}
        </div>
        ${htmlFrame}
      </div>
    `;
  }).join('');
}

/* ========================================================
   MODE 3: DIRECT GMAIL / IMAP INBOX SYNC
======================================================== */
async function fetchImapInbox() {
  const user = document.getElementById('imapUser')?.value?.trim();
  const pass = document.getElementById('imapPass')?.value?.trim();
  const host = document.getElementById('imapHost')?.value?.trim() || 'imap.gmail.com';
  const port = document.getElementById('imapPort')?.value?.trim() || '993';

  if (!user || !pass) {
    showToast('Please enter your email and App Password', 'warning');
    return;
  }

  try {
    localStorage.setItem('alvin_imap_user', user);
    localStorage.setItem('alvin_imap_host', host);
  } catch (e) {}

  showToast('Connecting to your mail inbox...', 'info');
  try {
    const res = await fetch('/api/imap/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, pass, host, port, limit: 5 })
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);

    const msgs = data.messages || [];
    showToast(`Scanned ${msgs.length} recent emails from your inbox!`, 'success');

    let linkCount = 0;
    for (const m of msgs) {
      if (m.links && m.links.length > 0) {
        for (const l of m.links) {
          autoIngestCapturedLink(l, 'Gmail / IMAP');
          linkCount++;
        }
      }
    }
    if (linkCount === 0) {
      showToast('No new verification links found in recent emails', 'info');
    }
  } catch (err) {
    showToast(`IMAP Error: ${err.message}`, 'warning');
  }
}

async function toggleImapAutoCheck() {
  const btn = document.getElementById('btnToggleImap');
  const user = document.getElementById('imapUser')?.value?.trim();
  const pass = document.getElementById('imapPass')?.value?.trim();
  const host = document.getElementById('imapHost')?.value?.trim() || 'imap.gmail.com';
  const port = document.getElementById('imapPort')?.value?.trim() || '993';

  if (state.imapActive) {
    // Stop
    await fetch('/api/imap/monitor/stop', { method: 'POST' });
    if (state.imapPollingTimer) clearInterval(state.imapPollingTimer);
    state.imapActive = false;
    if (btn) btn.innerHTML = `<span>🚀</span><span>Start Live Auto-Check (Every 5s)</span>`;
    showToast('Stopped Gmail / IMAP monitoring', 'info');
    updateImapStatusBadge(false);
  } else {
    // Start
    if (!user || !pass) {
      showToast('Please enter your email and App Password first', 'warning');
      return;
    }

    try {
      localStorage.setItem('alvin_imap_user', user);
      localStorage.setItem('alvin_imap_host', host);
    } catch (e) {}

    showToast('Starting background Gmail / IMAP monitor...', 'info');
    const res = await fetch('/api/imap/monitor/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, pass, host, port, interval: 5000 })
    });
    const data = await res.json();
    if (!data.ok) {
      showToast(`Error: ${data.error}`, 'warning');
      return;
    }

    state.imapActive = true;
    if (btn) btn.innerHTML = `<span>⏹️</span><span>Stop Live Auto-Check</span>`;
    showToast('🟢 Background Gmail / IMAP monitor is ACTIVE!', 'success');
    updateImapStatusBadge(true);

    if (state.imapPollingTimer) clearInterval(state.imapPollingTimer);
    state.imapPollingTimer = setInterval(pollImapStatus, 3000);
  }
}

function updateImapStatusBadge(active) {
  const el = document.getElementById('imapStatusPill');
  if (!el) return;
  if (active) {
    el.innerHTML = `<span class="pulse-dot"></span><span>Gmail Monitor: Active (Every 5s)</span>`;
    el.style.borderColor = '#10b981';
  } else {
    el.innerHTML = `<span>Gmail Monitor: Idle</span>`;
    el.style.borderColor = 'var(--border-color)';
  }
}

async function pollImapStatus() {
  if (!state.imapActive) return;
  try {
    const res = await fetch('/api/imap/monitor/status');
    const data = await res.json();
    if (data.newLinks && data.newLinks.length > 0) {
      for (const item of data.newLinks) {
        autoIngestCapturedLink(item.link, 'Gmail Auto-Monitor');
      }
    }
  } catch (e) {}
}

/* ========================================================
   MAIN EMAIL ALIAS GENERATOR & PER-SLOT UNIQUE LIVE APP SUBMISSION
======================================================== */
function generateAliasesFromMainEmail() {
  const emailInput = document.getElementById('mainAliasBaseEmail');
  const tagInput = document.getElementById('mainAliasTag');
  const rawEmail = emailInput?.value?.trim().toLowerCase() || '';

  const atIndex = rawEmail.indexOf('@');
  if (!rawEmail || atIndex <= 0 || atIndex === rawEmail.length - 1 || !rawEmail.slice(atIndex + 1).includes('.')) {
    showToast('Please enter a valid main email address (e.g. yourname@gmail.com)', 'warning');
    if (emailInput) emailInput.focus();
    return [];
  }

  try {
    localStorage.setItem(BASE_ALIAS_STORAGE_KEY, rawEmail);
  } catch (e) {}

  const imapUserEl = document.getElementById('imapUser');
  if (imapUserEl && !imapUserEl.value.trim()) {
    imapUserEl.value = rawEmail;
  }

  const localPart = rawEmail.slice(0, atIndex).split('+')[0];
  const domain = rawEmail.slice(atIndex + 1);
  const rawTag = (tagInput?.value?.trim().toLowerCase() || 'reg').replace(/[^a-z0-9_-]/g, '') || 'reg';
  const batchId = getRandomString(3);

  const aliases = [];
  for (let i = 1; i <= SLOT_COUNT; i++) {
    const alias = `${localPart}+${rawTag}${batchId}_${i}@${domain}`;
    aliases.push(alias);
    const slotEmailEl = document.getElementById(`slotEmail_${i}`);
    if (slotEmailEl) slotEmailEl.value = alias;
  }

  state.generatedAliases = aliases;
  renderGeneratedAliases();
  showToast(`Generated ${aliases.length} alias emails from ${rawEmail} into Slots #1-#10!`, 'success');
  return aliases;
}

function copyGeneratedAliasByIndex(idx) {
  const alias = state.generatedAliases[idx];
  if (alias) copyToClipboard(alias, `Slot #${idx + 1} Email`);
}

function copyAllGeneratedAliases() {
  if (!state.generatedAliases || state.generatedAliases.length === 0) {
    showToast('Generate alias emails first!', 'warning');
    return;
  }
  copyToClipboard(state.generatedAliases.join('\n'), 'All 10 Alias Emails');
}

function renderGeneratedAliases() {
  const box = document.getElementById('generatedAliasesBox');
  if (!box) return;
  if (!state.generatedAliases || state.generatedAliases.length === 0) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }

  box.style.display = 'flex';
  box.innerHTML = state.generatedAliases.map((alias, idx) => `
    <button onclick="copyGeneratedAliasByIndex(${idx})" title="Click to copy alias" style="background: rgba(30, 41, 59, 0.85); border: 1px solid rgba(59, 130, 246, 0.35); color: #93c5fd; font-family: var(--font-mono); font-size: 0.74rem; padding: 0.25rem 0.55rem; border-radius: 9999px; cursor: pointer;">
      #${idx + 1}: ${escapeHtml(alias)} 📋
    </button>
  `).join('');
}

function renderVerificationSlots() {
  const container = document.getElementById('verificationSlotsContainer');
  if (!container) return;

  const cards = [];
  for (let i = 1; i <= SLOT_COUNT; i++) {
    cards.push(`
      <div style="background: rgba(30, 41, 59, 0.45); border: 1px solid var(--border-color); border-radius: 10px; padding: 0.75rem 0.9rem; display: flex; flex-direction: column; gap: 0.6rem;">
        <div style="display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap;">
          <div style="background: #3b82f6; color: white; font-weight: 800; font-size: 0.75rem; padding: 0.2rem 0.55rem; border-radius: 6px;">#${i}</div>
          <input type="text" id="slotInput_${i}" class="input-text" placeholder="Paste Verification Link #${i} (https://embarko.ai/challenge/verify?code=...)" style="flex: 1; min-width: 240px;">
          <div id="slotStatus_${i}" style="min-width: 150px; font-size: 0.8rem;"></div>
          <button class="btn btn-sm btn-outline" id="slotBtn_${i}" onclick="verifySlot(${i})">⚡ Verify</button>
        </div>

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.5rem; align-items: center; padding-top: 0.5rem; border-top: 1px solid rgba(255, 255, 255, 0.06);">
          <input type="text" id="slotName_${i}" class="input-text" placeholder="Name #${i}" style="font-size: 0.8rem; padding: 0.4rem 0.65rem;">
          <input type="email" id="slotEmail_${i}" class="input-text" placeholder="Alias / Registered Email #${i}" style="font-size: 0.8rem; padding: 0.4rem 0.65rem;">
          <input type="tel" id="slotPhone_${i}" class="input-text" placeholder="Phone #${i}" style="font-size: 0.8rem; padding: 0.4rem 0.65rem;">
          <input type="url" id="slotAppUrl_${i}" class="input-text" placeholder="Unique Live App URL (https://...)" oninput="validateUniqueAppUrlInput(${i})" style="font-size: 0.8rem; padding: 0.4rem 0.65rem;">
          <input type="url" id="slotPostUrl_${i}" class="input-text" placeholder="Post / Video URL (optional)" style="font-size: 0.8rem; padding: 0.4rem 0.65rem;">
          <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
            <button class="btn btn-sm btn-accent" id="slotSubmitBtn_${i}" onclick="submitSlotApp(${i})">📤 Submit App</button>
            <div id="slotSubmitStatus_${i}" style="font-size: 0.78rem; color: #94a3b8;"></div>
          </div>
        </div>
      </div>
    `);
  }
  container.innerHTML = cards.join('');
}

function loadSubmittedAppUrls() {
  try {
    const raw = localStorage.getItem(SUBMITTED_URLS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        state.submittedAppUrls = new Set(parsed.filter(Boolean));
      }
    }
  } catch (e) {}
  updateSubmittedHistoryBadge();
}

function saveSubmittedAppUrl(normalizedUrl) {
  state.submittedAppUrls.add(normalizedUrl);
  try {
    localStorage.setItem(SUBMITTED_URLS_STORAGE_KEY, JSON.stringify([...state.submittedAppUrls]));
  } catch (e) {}
  updateSubmittedHistoryBadge();
}

function updateSubmittedHistoryBadge() {
  const countEl = document.getElementById('submittedHistoryCount');
  if (countEl) countEl.textContent = String(state.submittedAppUrls.size);
}

function clearSubmittedUrlHistory() {
  state.submittedAppUrls.clear();
  try {
    localStorage.removeItem(SUBMITTED_URLS_STORAGE_KEY);
  } catch (e) {}
  updateSubmittedHistoryBadge();
  revalidateAllAppUrlInputs();
  showToast('Cleared saved submitted URL history', 'info');
}

function normalizeHttpUrl(rawUrl) {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${cleanPath}${parsed.search}${parsed.hash}`;
  } catch (e) {
    return null;
  }
}

function getAppUrlInputElement(slotKey) {
  return slotKey === 'personal'
    ? document.getElementById('inputAppUrl')
    : document.getElementById(`slotAppUrl_${slotKey}`);
}

function getSubmitStatusElement(slotKey) {
  return slotKey === 'personal'
    ? document.getElementById('personalSubmitStatus')
    : document.getElementById(`slotSubmitStatus_${slotKey}`);
}

function findDuplicateAppUrl(normalizedUrl, currentSlotKey = null) {
  if (state.submittedAppUrls.has(normalizedUrl)) {
    return { duplicate: true, reason: 'Already submitted previously' };
  }

  const keys = ['personal'];
  for (let i = 1; i <= SLOT_COUNT; i++) keys.push(i);

  for (const key of keys) {
    if (String(key) === String(currentSlotKey)) continue;
    const otherInput = getAppUrlInputElement(key);
    if (!otherInput || !otherInput.value.trim()) continue;
    const otherNormalized = normalizeHttpUrl(otherInput.value);
    if (otherNormalized && otherNormalized === normalizedUrl) {
      const targetName = key === 'personal' ? 'Personal Entry' : `Slot #${key}`;
      return { duplicate: true, reason: `Duplicate of ${targetName}` };
    }
  }

  return { duplicate: false };
}

function validateUniqueAppUrlInput(slotKey, cascade = true) {
  const input = getAppUrlInputElement(slotKey);
  const statusEl = getSubmitStatusElement(slotKey);
  if (!input) return { valid: false, reason: 'Missing input' };

  const raw = input.value.trim();
  if (!raw) {
    input.style.borderColor = '';
    if (statusEl && statusEl.dataset.state === 'validation') {
      statusEl.innerHTML = '';
      delete statusEl.dataset.state;
    }
    if (cascade) revalidateAllAppUrlInputs(slotKey);
    return { valid: false, reason: 'Live App URL is required' };
  }

  const normalized = normalizeHttpUrl(raw);
  if (!normalized) {
    input.style.borderColor = '#ef4444';
    if (statusEl) {
      statusEl.dataset.state = 'validation';
      statusEl.innerHTML = `<span style="color: #f87171;">⚠️ Enter a valid http(s) URL</span>`;
    }
    if (cascade) revalidateAllAppUrlInputs(slotKey);
    return { valid: false, reason: 'Enter a valid http(s) Live App URL' };
  }

  const dup = findDuplicateAppUrl(normalized, slotKey);
  if (dup.duplicate) {
    input.style.borderColor = '#ef4444';
    if (statusEl) {
      statusEl.dataset.state = 'validation';
      statusEl.innerHTML = `<span style="color: #f87171;">❌ ${escapeHtml(dup.reason)}</span>`;
    }
    if (cascade) revalidateAllAppUrlInputs(slotKey);
    return { valid: false, reason: `${dup.reason} — each registration requires a unique Live App URL` };
  }

  input.style.borderColor = '#10b981';
  if (statusEl && statusEl.dataset.state === 'validation') {
    statusEl.innerHTML = `<span style="color: #34d399;">✓ Unique URL</span>`;
  }
  if (cascade) revalidateAllAppUrlInputs(slotKey);
  return { valid: true, normalized };
}

function revalidateAllAppUrlInputs(skipKey = null) {
  const keys = ['personal'];
  for (let i = 1; i <= SLOT_COUNT; i++) keys.push(i);
  for (const key of keys) {
    if (String(key) === String(skipKey)) continue;
    validateUniqueAppUrlInput(key, false);
  }
}

function formatPhone(phone) {
  const trimmed = (phone || '').trim();
  if (trimmed.startsWith('+')) return trimmed;
  return trimmed.length === 10 ? `+91${trimmed}` : trimmed;
}

async function submitChallengeEntry({ name, email, phone, appUrl, postUrl, slotKey, statusEl, buttonEl, label }) {
  if (!name || !email || !phone || !appUrl) {
    const msg = `${label}: Name, Email, Phone, and Live App URL are required`;
    if (statusEl) {
      delete statusEl.dataset.state;
      statusEl.innerHTML = `<span style="color: #f87171;">⚠️ Missing required fields</span>`;
    }
    showToast(msg, 'warning');
    return false;
  }

  const check = validateUniqueAppUrlInput(slotKey, false);
  if (!check.valid) {
    if (statusEl) {
      delete statusEl.dataset.state;
      statusEl.innerHTML = `<span style="color: #f87171;">❌ ${escapeHtml(check.reason)}</span>`;
    }
    showToast(`${label}: ${check.reason}`, 'warning');
    return false;
  }

  const cleanPostUrl = (postUrl || '').trim();
  if (cleanPostUrl && !normalizeHttpUrl(cleanPostUrl)) {
    if (statusEl) {
      delete statusEl.dataset.state;
      statusEl.innerHTML = `<span style="color: #f87171;">⚠️ Invalid Post/Video URL</span>`;
    }
    showToast(`${label}: Post / Video URL must be a valid http(s) URL`, 'warning');
    return false;
  }

  if (statusEl) {
    delete statusEl.dataset.state;
    statusEl.innerHTML = `<span style="color: #60a5fa;">⏳ Submitting...</span>`;
  }
  if (buttonEl) buttonEl.disabled = true;

  try {
    const res = await safeFetch('https://embarko.ai/api/challenge/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        email,
        phone: formatPhone(phone),
        appUrl: appUrl.trim(),
        postUrls: cleanPostUrl ? [cleanPostUrl] : []
      })
    });

    const data = await res.json();
    if (res.ok && data.ok) {
      saveSubmittedAppUrl(check.normalized);
      revalidateAllAppUrlInputs(slotKey);
      playChime();
      showToast(`🎉 ${label}: Live App submitted!`, 'success');

      if (statusEl) {
        if (slotKey === 'personal') {
          statusEl.innerHTML = `
            <div style="background: rgba(16, 185, 129, 0.2); border: 1px solid rgba(16, 185, 129, 0.4); padding: 0.75rem; border-radius: 8px; color: #34d399; font-size: 0.85rem; margin-top: 0.5rem;">
              ✅ <strong>Personal Submission Complete!</strong><br>
              App: <code>${escapeHtml(appUrl.trim())}</code><br>
              ${cleanPostUrl ? `Video: <code>${escapeHtml(cleanPostUrl)}</code><br>` : ''}
              Your entry is submitted!
            </div>
          `;
        } else {
          statusEl.innerHTML = `<span style="color: #34d399; font-weight: 700;">✅ Submitted Live</span>`;
        }
      }
      return true;
    }

    const err = data.error || 'Submission failed. Ensure details match registration.';
    if (statusEl) {
      statusEl.innerHTML = `<span style="color: #f87171;">❌ ${escapeHtml(err)}</span>`;
    }
    showToast(`${label}: ${err}`, 'warning');
    return false;
  } catch (e) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color: #f87171;">❌ ${escapeHtml(e.message)}</span>`;
    }
    showToast(`${label}: ${e.message}`, 'warning');
    return false;
  } finally {
    if (buttonEl) buttonEl.disabled = false;
  }
}

async function submitSlotApp(index) {
  return submitChallengeEntry({
    name: document.getElementById(`slotName_${index}`)?.value?.trim(),
    email: document.getElementById(`slotEmail_${index}`)?.value?.trim(),
    phone: document.getElementById(`slotPhone_${index}`)?.value?.trim(),
    appUrl: document.getElementById(`slotAppUrl_${index}`)?.value?.trim(),
    postUrl: document.getElementById(`slotPostUrl_${index}`)?.value?.trim(),
    slotKey: index,
    statusEl: document.getElementById(`slotSubmitStatus_${index}`),
    buttonEl: document.getElementById(`slotSubmitBtn_${index}`),
    label: `Slot #${index}`
  });
}

async function submitAllSlotApps() {
  const masterBtn = document.getElementById('btnSubmitAllApps');
  if (masterBtn) masterBtn.disabled = true;

  let attempted = 0;
  let succeeded = 0;

  for (let i = 1; i <= SLOT_COUNT; i++) {
    const hasAppUrl = document.getElementById(`slotAppUrl_${i}`)?.value?.trim();
    const hasContact =
      document.getElementById(`slotName_${i}`)?.value?.trim() ||
      document.getElementById(`slotPhone_${i}`)?.value?.trim();

    if (hasAppUrl || hasContact) {
      attempted++;
      const ok = await submitSlotApp(i);
      if (ok) succeeded++;
      await new Promise(r => setTimeout(r, 500));
    }
  }

  if (attempted === 0) {
    showToast('Fill at least one slot with Name, Email, Phone, and a unique Live App URL first.', 'warning');
  } else {
    showToast(`Submitted ${succeeded} of ${attempted} registration app(s).`, succeeded === attempted ? 'success' : 'warning');
  }

  if (masterBtn) masterBtn.disabled = false;
}

async function submitPersonalAccount() {
  return submitChallengeEntry({
    name: document.getElementById('personalName')?.value?.trim(),
    email: document.getElementById('personalEmail')?.value?.trim(),
    phone: document.getElementById('personalPhone')?.value?.trim(),
    appUrl: document.getElementById('inputAppUrl')?.value?.trim(),
    postUrl: document.getElementById('inputPostUrl')?.value?.trim(),
    slotKey: 'personal',
    statusEl: document.getElementById('personalSubmitStatus'),
    buttonEl: document.getElementById('btnPersonalSubmit'),
    label: 'Personal Entry'
  });
}

// Tab switcher for Auto-Capture Hub
function switchCaptureTab(tabId) {
  document.querySelectorAll('.capture-tab-content').forEach(el => el.style.display = 'none');
  document.querySelectorAll('.capture-tab-btn').forEach(btn => {
    btn.classList.remove('active');
    btn.style.color = '#94a3b8';
    btn.style.borderBottomColor = 'transparent';
  });

  const targetContent = document.getElementById(`captureTab_${tabId}`);
  const targetBtn = document.getElementById(`btnCaptureTab_${tabId}`);
  if (targetContent) targetContent.style.display = 'block';
  if (targetBtn) {
    targetBtn.classList.add('active');
    targetBtn.style.color = '#3b82f6';
    targetBtn.style.borderBottomColor = '#3b82f6';
  }
}

/* ========================================================
   INITIALIZATION
======================================================== */
document.addEventListener('DOMContentLoaded', () => {
  // Load saved credentials & base alias email
  try {
    const savedUser = localStorage.getItem('alvin_imap_user');
    const savedHost = localStorage.getItem('alvin_imap_host');
    const savedBaseAlias = localStorage.getItem(BASE_ALIAS_STORAGE_KEY);
    if (savedUser && document.getElementById('imapUser')) {
      document.getElementById('imapUser').value = savedUser;
    }
    if (savedHost && document.getElementById('imapHost')) {
      document.getElementById('imapHost').value = savedHost;
    }
    if (savedBaseAlias && document.getElementById('mainAliasBaseEmail')) {
      document.getElementById('mainAliasBaseEmail').value = savedBaseAlias;
    }
  } catch (e) {}

  // Render slots and load submitted URL history
  renderVerificationSlots();
  loadSubmittedAppUrls();

  // Initialize live mailbox (restores saved mailboxes or creates first one)
  initLiveMailbox(false);

  // Initial captured log render
  renderCapturedLog();
});
