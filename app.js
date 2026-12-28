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

const state = {
  registrations: [],
  refCode: 'ALVIND93',
  appUrl: 'https://darsana.embarko.app',
  postUrl: 'https://youtube.com/shorts/q72DhhQmgUQ?si=1WnTwlC0GlTTJbWS',
  soundAlerts: true,
  autoVerifyIncoming: true,
  clipboardMonitoring: true,
  lastCapturedText: '',
  capturedLinksLog: [],
  // Temp Mailbox state
  tempEmail: '',
  tempToken: '',
  tempDomain: '',
  tempPollingTimer: null,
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
function extractVerificationLinks(text) {
  if (!text) return [];
  const links = [];
  
  // 1. Embarko verify link
  const embarkoMatches = text.match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=[a-zA-Z0-9_\-]+/gi) || [];
  for (const m of embarkoMatches) {
    if (!links.includes(m)) links.push(m);
  }

  // 2. Generic verify links
  const genericMatches = text.match(/https?:\/\/[^\s"'<>]+(?:verify|verification|confirm|confirmation|activate|token=|code=)[^\s"'<>]+/gi) || [];
  for (const gm of genericMatches) {
    if (!links.includes(gm)) links.push(gm);
  }

  // 3. Raw 20-32 char code
  const codeMatch = text.match(/\b([a-zA-Z0-9_\-]{20,32})\b/);
  if (codeMatch && !links.length && !text.includes(' ') && text.trim().length <= 40) {
    links.push(`https://embarko.ai/challenge/verify?code=${codeMatch[1]}`);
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
  for (let i = 1; i <= 10; i++) {
    const input = document.getElementById(`slotInput_${i}`);
    const statusEl = document.getElementById(`slotStatus_${i}`);
    if (input) input.value = '';
    if (statusEl) statusEl.innerHTML = '';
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
   MODE 2: BUILT-IN LIVE DISPOSABLE MAILBOX (MAIL.TM)
======================================================== */
async function initLiveMailbox() {
  const addrEl = document.getElementById('tempEmailAddress');
  if (addrEl) addrEl.textContent = 'Generating active mailbox...';

  try {
    // 1. Get Domains
    const domRes = await safeFetch('https://api.mail.tm/domains');
    const domData = await domRes.json();
    const domains = (domData['hydra:member'] || []).filter(d => d.isActive).map(d => d.domain);
    if (!domains.length) throw new Error('No domains available');

    state.tempDomain = domains[0];
    const username = `alvin_${getRandomString(7)}`;
    state.tempEmail = `${username}@${state.tempDomain}`;
    const password = `P@ss_${getRandomString(9)}!`;

    // 2. Create Account
    await safeFetch('https://api.mail.tm/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: state.tempEmail, password })
    });

    // 3. Get JWT Token
    const tokRes = await safeFetch('https://api.mail.tm/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: state.tempEmail, password })
    });
    const tokData = await tokRes.json();
    state.tempToken = tokData.token;

    if (addrEl) addrEl.textContent = state.tempEmail;
    showToast(`Live mailbox active: ${state.tempEmail}`, 'success');

    // Start polling every 3 seconds
    if (state.tempPollingTimer) clearInterval(state.tempPollingTimer);
    state.seenTempMessageIds.clear();
    state.tempMessages = [];
    renderTempMessages();
    state.tempPollingTimer = setInterval(pollTempMessages, 3000);
    pollTempMessages();
  } catch (err) {
    if (addrEl) addrEl.textContent = 'Error creating mailbox (click to retry)';
    showToast(`Live mailbox error: ${err.message}`, 'warning');
  }
}

async function pollTempMessages() {
  if (!state.tempToken) return;
  try {
    const res = await safeFetch('https://api.mail.tm/messages', {
      headers: { 'Authorization': `Bearer ${state.tempToken}` }
    });
    const data = await res.json();
    const messages = data['hydra:member'] || [];

    for (const msg of messages) {
      if (!state.seenTempMessageIds.has(msg.id)) {
        state.seenTempMessageIds.add(msg.id);

        // Fetch full message
        const fullRes = await safeFetch(`https://api.mail.tm/messages/${msg.id}`, {
          headers: { 'Authorization': `Bearer ${state.tempToken}` }
        });
        const fullMsg = await fullRes.json();
        const content = `${fullMsg.text || ''} ${JSON.stringify(fullMsg.html || '')}`;

        const links = extractVerificationLinks(content);
        const emailRecord = {
          id: msg.id,
          from: msg.from?.address || 'Unknown',
          subject: msg.subject || '(No Subject)',
          links: links,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        };
        state.tempMessages.unshift(emailRecord);
        renderTempMessages();

        if (links.length > 0) {
          for (const l of links) {
            autoIngestCapturedLink(l, 'In-App Live Mailbox');
          }
        }
      }
    }
  } catch (e) {}
}

function renderTempMessages() {
  const container = document.getElementById('tempMessagesList');
  if (!container) return;

  if (state.tempMessages.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; color: #64748b; font-size: 0.8rem; padding: 1.25rem;">
        ⏳ Waiting for incoming emails... Polling every 3s. Send an email to the address above!
      </div>
    `;
    return;
  }

  container.innerHTML = state.tempMessages.map(item => `
    <div style="background: rgba(15, 23, 42, 0.7); border: 1px solid var(--border-color); border-radius: 8px; padding: 0.65rem 0.85rem; display: flex; flex-direction: column; gap: 0.35rem;">
      <div style="display: flex; justify-content: space-between; align-items: center;">
        <span style="font-weight: 700; color: #f8fafc; font-size: 0.85rem;">${escapeHtml(item.from)}</span>
        <span style="font-size: 0.72rem; color: #94a3b8;">${item.time}</span>
      </div>
      <div style="font-size: 0.8rem; color: #cbd5e1;">${escapeHtml(item.subject)}</div>
      ${item.links && item.links.length > 0 ? `
        <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(0,0,0,0.3); padding: 0.4rem 0.6rem; border-radius: 6px; margin-top: 0.25rem;">
          <span style="font-family: var(--font-mono); font-size: 0.72rem; color: #34d399; overflow: hidden; text-overflow: ellipsis; max-width: 380px;">${escapeHtml(item.links[0])}</span>
          <button class="btn btn-sm btn-primary" onclick="autoIngestCapturedLink('${escapeHtml(item.links[0])}', 'In-App Mailbox')" style="padding: 0.2rem 0.5rem; font-size: 0.72rem;">⚡ Copy & Verify</button>
        </div>
      ` : '<span style="font-size: 0.72rem; color: #94a3b8;">No link detected in this email</span>'}
    </div>
  `).join('');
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
   SUBMIT PERSONAL ACCOUNT (ALVIN'S MAIN ACCOUNT)
======================================================== */
async function submitPersonalAccount() {
  const name = document.getElementById('personalName')?.value?.trim();
  const email = document.getElementById('personalEmail')?.value?.trim();
  const phone = document.getElementById('personalPhone')?.value?.trim();
  const appUrl = (document.getElementById('inputAppUrl')?.value || state.appUrl).trim();
  const postUrl = (document.getElementById('inputPostUrl')?.value || state.postUrl).trim();

  if (!name || !email || !phone) {
    showToast('Please fill Name, Email, and Mobile Number', 'warning');
    return;
  }

  showToast('Submitting your personal entry to Embarko...', 'info');

  try {
    const formattedPhone = phone.startsWith('+91') ? phone : (phone.length === 10 ? `+91${phone}` : phone);
    const res = await safeFetch('https://embarko.ai/api/challenge/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name,
        email: email,
        phone: formattedPhone,
        appUrl: appUrl,
        postUrls: [postUrl]
      })
    });

    const data = await res.json();
    if (res.ok && data.ok) {
      showToast('🎉 SUCCESS! Your personal App is now LIVE & SUBMITTED!', 'success');
      playChime();
      const statusDiv = document.getElementById('personalSubmitStatus');
      if (statusDiv) {
        statusDiv.innerHTML = `
          <div style="background: rgba(16, 185, 129, 0.2); border: 1px solid rgba(16, 185, 129, 0.4); padding: 0.75rem; border-radius: 8px; color: #34d399; font-size: 0.85rem; margin-top: 0.5rem;">
            ✅ <strong>Personal Submission Complete!</strong><br>
            App: <code>${appUrl}</code><br>
            Video: <code>${postUrl}</code><br>
            Your account is now fully live and eligible for prizes!
          </div>
        `;
      }
    } else {
      showToast(data.error || 'Submission check failed. Ensure details match registration.', 'warning');
    }
  } catch (e) {
    showToast(`Error: ${e.message}`, 'warning');
  }
}

/* ========================================================
   TEMPORARY REGISTRATION -> MAIL VERIFICATION -> UNIQUE APP LINK
   Each registration: fresh mail.tm inbox (server-side) -> Embarko
   register (referral credited) -> poll inbox & auto-verify mail ->
   one-time app link submission bound to that registration.
======================================================== */
function regVal(id) {
  return document.getElementById(id)?.value?.trim() || '';
}

function setRegStatus(msg) {
  const el = document.getElementById('regStatus');
  if (el) el.textContent = msg || '';
  if (msg) showToast(msg, msg.startsWith('❌') ? 'warning' : 'info');
}

function registrationStatusBadge(status) {
  const map = {
    registered: ['⏳ Registered — awaiting mail verification', '#60a5fa'],
    verified: ['✅ Mail verified — app link pending', '#34d399'],
    deploying: ['🎨 Creating live app on Embarko…', '#fbbf24'],
    submitted: ['🚀 Live app submitted', '#c4b5fd']
  };
  const [label, color] = map[status] || [escapeHtml(status || 'unknown'), '#94a3b8'];
  return `<span style="font-size: 0.75rem; font-weight: 700; color: ${color};">${label}</span>`;
}

function renderRegistrations() {
  const container = document.getElementById('registrationsList');
  if (!container) return;
  if (!state.registrations.length) {
    container.innerHTML = `<div style="text-align: center; color: #64748b; font-size: 0.8rem; padding: 1rem;">No registrations yet. Enter your mail above and click “Create 10 Registrations”.</div>`;
    return;
  }
  container.innerHTML = state.registrations.map(reg => {
    const submitted = reg.status === 'submitted';
    const verified = reg.status === 'verified' || submitted;
    const slot = reg.slot != null ? `#${reg.slot}` : '';
    const appLine = reg.appIdea ? ` &bull; App idea: <strong style="color:#f8fafc;">${escapeHtml(reg.appIdea)}</strong>` : '';
    const pasteBox = !verified ? `
        <div style="display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center;">
          <input type="text" id="manualCode_${reg.id}" class="input-text" placeholder="Paste verification link/code from this mail (for your Gmail aliases)" style="flex:1; min-width:240px; font-size:0.78rem;">
          <button class="btn btn-sm btn-outline" onclick="verifyRegistrationMail('${escapeHtml(reg.id)}', true)" style="font-size:0.72rem;">↗ Verify with pasted code</button>
        </div>` : '';
    return `
    <div style="background: rgba(15, 23, 42, 0.7); border: 1px solid var(--border-color); border-radius: 10px; padding: 0.75rem 1rem; display: flex; flex-direction: column; gap: 0.5rem;">
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap;">
        <span style="font-family: var(--font-mono); font-size: 0.85rem; color: #60a5fa;">${slot ? `<span style="background:#8b5cf6;color:#fff;font-weight:800;font-size:0.7rem;padding:0.12rem 0.4rem;border-radius:4px;margin-right:0.4rem;">${slot}</span>` : ''}${escapeHtml(reg.email || '')}</span>
        ${registrationStatusBadge(reg.status)}
      </div>
      <div style="font-size: 0.75rem; color: #94a3b8;">
        ID <code>${escapeHtml(reg.id)}</code> &bull; Created ${escapeHtml(reg.createdAt || '')}
        ${reg.referredBy ? ` &bull; Referred by <strong style="color: #34d399;">${escapeHtml(reg.referredBy)}</strong>` : ''}
        ${reg.verifiedAt ? ` &bull; Verified ${escapeHtml(reg.verifiedAt)}` : ''}
        ${appLine}
        ${reg.error ? ` &bull; <span style="color: #f87171;">${escapeHtml(reg.error)}</span>` : ''}
      </div>
      <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center;">
        <button class="btn btn-sm btn-outline" onclick="copyToClipboard('${escapeHtml(reg.email)}', 'Registration email')" style="font-size: 0.72rem;">📋 Copy email</button>
        ${reg.status === 'registered' ? `<button class="btn btn-sm btn-primary" onclick="verifyRegistrationMail('${escapeHtml(reg.id)}')" style="font-size: 0.72rem;">📬 Verify mail now</button>` : ''}
        ${verified && !submitted ? `<button class="btn btn-sm btn-accent" onclick="submitRegistrationApp('${escapeHtml(reg.id)}')" style="font-size: 0.72rem;">🎨 Create live app &amp; submit link</button>` : ''}
        ${submitted ? `<span style="font-size: 0.75rem; color: #c4b5fd;">App: <a href="${escapeHtml(reg.appUrl || '#')}" target="_blank" rel="noopener" style="color:#93c5fd;"><code>${escapeHtml(reg.appUrl || '')}</code></a> (submitted ${escapeHtml(reg.appSubmittedAt || '')})</span>` : ''}
      </div>
      ${pasteBox}
    </div>`;
  }).join('');
}

async function loadRegistrations() {
  try {
    const res = await fetch('/api/registrations');
    const data = await res.json();
    if (data.ok) {
      state.registrations = data.registrations || [];
      renderRegistrations();
    }
  } catch (e) { /* server may be offline when opened as file:// */ }
}

function upsertRegistration(reg) {
  if (!reg || !reg.id) return;
  const i = state.registrations.findIndex(r => r.id === reg.id);
  if (i >= 0) state.registrations[i] = reg; else state.registrations.unshift(reg);
  renderRegistrations();
}

function getBaseEmail() {
  return regVal('baseGmailInput');
}

async function createBatchRegistrations() {
  const email = getBaseEmail();
  const count = Math.max(1, Math.min(10, parseInt(regVal('regCount') || '10', 10) || 10));
  const refCode = regVal('regRefCode') || state.refCode;
  const inboxToken = (email && /@mail\.tm$/i.test(email)) ? (state.tempToken || '') : '';

  const btn = document.getElementById('btnBatchCreate');
  if (btn) btn.disabled = true;
  setRegStatus(email ? `Creating ${count} auto-filled registrations from ${email}…` : `Creating ${count} registrations on a fresh temporary inbox…`);
  try {
    const res = await fetch('/api/registrations/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, count, refCode, inboxToken })
    });
    const data = await res.json().catch(() => ({}));
    if (data.registrations && data.registrations.length) {
      // Server returns oldest-first; prepend as a block so slot #1 stays on top.
      const existingIds = new Set(state.registrations.map(r => r.id));
      const fresh = data.registrations.filter(r => !existingIds.has(r.id));
      state.registrations = fresh.concat(state.registrations);
      renderRegistrations();
    }
    if (!res.ok || !data.ok) {
      const firstError = (data.results && data.results.find(r => !r.ok))?.error || data.error;
      setRegStatus(`❌ ${firstError || 'Batch creation failed.'}`);
      return;
    }
    setRegStatus(`✅ Created ${data.created} of ${data.count} registrations (${data.mode === 'temp' ? 'temporary inbox' : 'aliases of your mail'}). Names, mobiles, colleges auto-filled.`);
    playChime();

    if (document.getElementById('toggleRegAutoVerify')?.checked) {
      await verifyAllRegistrations();
    }
  } catch (err) {
    setRegStatus(`❌ Could not create registrations: ${err.message}. Start the server with npm start (this panel needs the local server, not file://).`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function createSingleRegistration() {
  const email = getBaseEmail();
  const refCode = regVal('regRefCode') || state.refCode;
  const inboxToken = (email && /@mail\.tm$/i.test(email)) ? (state.tempToken || '') : '';
  setRegStatus('Creating one auto-filled registration…');
  try {
    const res = await fetch('/api/registrations/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, count: 1, refCode, inboxToken })
    });
    const data = await res.json().catch(() => ({}));
    const reg = data.registrations && data.registrations[0];
    if (reg) upsertRegistration(reg);
    if (!res.ok || !data.ok) {
      const firstError = (data.results && data.results.find(r => !r.ok))?.error || data.error;
      setRegStatus(`❌ ${firstError || 'Registration failed.'}`);
      return;
    }
    setRegStatus(`✅ Registered ${reg.email} (details auto-filled).`);
    playChime();
    if (document.getElementById('toggleRegAutoVerify')?.checked && reg) {
      await verifyRegistrationMail(reg.id);
    }
  } catch (err) {
    setRegStatus(`❌ Could not create registration: ${err.message}. Start the server with npm start.`);
  }
}

async function createTempRegistration() {
  return createSingleRegistration();
}

async function verifyRegistrationMail(id, useManual = false) {
  const manualEl = document.getElementById(`manualCode_${id}`);
  const manual = useManual && manualEl ? manualEl.value.trim() : '';
  setRegStatus(manual ? 'Verifying with your pasted code…' : '📬 Polling the inbox for the verification email (temp mail auto-reads; for your own mail paste the code)…');
  try {
    const res = await fetch(`/api/registrations/${encodeURIComponent(id)}/verify-mail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(manual ? { code: manual } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (data.registration) upsertRegistration(data.registration);
    if (!res.ok || !data.ok) {
      setRegStatus(`❌ ${data.error || 'Mail verification failed.'}`);
      return false;
    }
    setRegStatus('✅ Mail verified for this registration!');
    playChime();
    if (document.getElementById('toggleRegAutoSubmitApp')?.checked) {
      return await submitRegistrationApp(id);
    }
    return true;
  } catch (err) {
    setRegStatus(`❌ Verify-mail error: ${err.message}`);
    return false;
  }
}

async function verifyAllRegistrations() {
  const pending = state.registrations.filter(r => r.status === 'registered');
  if (!pending.length) { setRegStatus('No registrations awaiting mail verification.'); return; }
  setRegStatus(`Verifying ${pending.length} registration mail(s)…`);
  let okCount = 0;
  for (const reg of pending) {
    if (await verifyRegistrationMail(reg.id)) okCount++;
  }
  setRegStatus(`📬 Mail verification sweep done: ${okCount} of ${pending.length} verified.`);
  if (document.getElementById('toggleRegAutoSubmitApp')?.checked) {
    await submitAllRegistrationApps();
  }
}

async function submitRegistrationApp(id) {
  const postUrl = regVal('regPostUrl') || state.postUrl;
  setRegStatus('🎨 Building a new app and putting it live on Embarko for this registration…');
  try {
    const res = await fetch(`/api/registrations/${encodeURIComponent(id)}/submit-app`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postUrl })
    });
    const data = await res.json().catch(() => ({}));
    if (data.registration) upsertRegistration(data.registration);
    if (!res.ok || !data.ok) {
      const deployedNote = data.deployedAppUrl ? ` (Live app deployed but not submitted: ${data.deployedAppUrl})` : '';
      setRegStatus(`❌ ${data.error || 'App creation/submission failed.'}${deployedNote}`);
      return false;
    }
    setRegStatus(`🚀 Live app created & submitted for this registration: ${data.appUrl || ''}`);
    playChime();
    return true;
  } catch (err) {
    setRegStatus(`❌ App error: ${err.message}`);
    return false;
  }
}

async function submitAllRegistrationApps() {
  const ready = state.registrations.filter(r => r.status === 'verified');
  if (!ready.length) { setRegStatus('No mail-verified registrations yet — verify mail first, then create their live apps.'); return; }
  setRegStatus(`🚀 Creating a different live app for each of ${ready.length} verified registration(s)…`);
  let okCount = 0;
  for (const reg of ready) {
    if (await submitRegistrationApp(reg.id)) okCount++;
    await new Promise(r => setTimeout(r, 800));
  }
  setRegStatus(`🎉 Done: created & submitted live apps for ${okCount} of ${ready.length} registrations. Each has a different *.embarko.app link.`);
  playChime();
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
  // Load saved credentials
  try {
    const savedUser = localStorage.getItem('alvin_imap_user');
    const savedHost = localStorage.getItem('alvin_imap_host');
    if (savedUser && document.getElementById('imapUser')) {
      document.getElementById('imapUser').value = savedUser;
    }
    if (savedHost && document.getElementById('imapHost')) {
      document.getElementById('imapHost').value = savedHost;
    }
  } catch (e) {}

  // Initialize live mailbox
  initLiveMailbox();

  // Initial captured log render
  renderCapturedLog();

  // Load temporary registrations from the server (if running via server.js)
  loadRegistrations();

  // Restore the user's mail in the batch panel
  try {
    const savedMail = localStorage.getItem('alvin_base_gmail');
    if (savedMail && document.getElementById('baseGmailInput')) {
      document.getElementById('baseGmailInput').value = savedMail;
    }
    const mailInput = document.getElementById('baseGmailInput');
    if (mailInput) {
      mailInput.addEventListener('change', () => {
        try { localStorage.setItem('alvin_base_gmail', mailInput.value.trim()); } catch (e) {}
      });
    }
  } catch (e) {}
});
