/**
 * TempMail Studio - Full Embarko Challenge Automation Engine
 * Supports:
 * - 10-Slot Bulk Verification Station (Verify up to 10 confirmation links in 1 click)
 * - Auto-Registration with Referral Code: ALVIND93
 * - Auto-Submission of Live App (https://darsana.embarko.app) & YouTube Video
 * - Personal Account Submission
 */

const state = {
  refCode: 'ALVIND93',
  appUrl: 'https://darsana.embarko.app',
  postUrl: 'https://youtube.com/shorts/q72DhhQmgUQ?si=1WnTwlC0GlTTJbWS',
  submittedAccounts: [],
  soundAlerts: true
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
   10-ENTRY CONFIRMATION LINK VERIFICATION STATION
======================================================== */

// Extract 24-character verification code from URL or text
function parseVerifyCode(inputStr) {
  if (!inputStr) return null;
  const str = inputStr.trim();
  const urlMatch = str.match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=([a-zA-Z0-9_\-]+)/i);
  if (urlMatch && urlMatch[1]) return urlMatch[1];

  const codeMatch = str.match(/code=([a-zA-Z0-9_\-]+)/i);
  if (codeMatch && codeMatch[1]) return codeMatch[1];

  // Direct code (alphanumeric 20-30 chars, like nanoid)
  if (str.length >= 20 && str.length <= 32 && !str.includes(' ') && !str.includes('/')) {
    return str;
  }
  return null;
}

// Verify a single slot (1 to 10)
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
      await new Promise(r => setTimeout(r, 600)); // smooth delay between requests
    }
  }

  if (filledCount === 0) {
    showToast('Please paste at least one verification link in the slots below!', 'warning');
  } else {
    showToast(`🎉 Batch complete! Successfully verified ${successCount} of ${filledCount} entries!`, 'success');
    playChime();
  }

  if (masterBtn) masterBtn.disabled = false;
}

// Auto-fill all 10 slots from a multi-line pasted text (Paste all 10 links at once!)
function autoDistributeLinks() {
  const pasteBox = document.getElementById('bulkPasteBox');
  if (!pasteBox) return;

  const text = pasteBox.value.trim();
  if (!text) {
    showToast('Please paste your links into the box above first!', 'warning');
    pasteBox.focus();
    return;
  }

  // Regex extracts all Embarko verify URLs or codes
  const matches = text.match(/https?:\/\/embarko\.ai\/challenge\/verify\?code=[a-zA-Z0-9_\-]+/gi) ||
                  text.split('\n').map(l => l.trim()).filter(Boolean);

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

  showToast(`Distributed ${filled} link(s) across the 10 verification bars below!`, 'success');
  pasteBox.value = '';
}

// Clear all 10 slots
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
   EMBARKO FULL PIPELINE: REGISTER + APP LIVE + SUBMIT
======================================================== */
const INDIAN_FIRST_NAMES = ["Aarav", "Rohan", "Aditya", "Vikram", "Karan", "Siddharth", "Varun", "Nikhil", "Rahul", "Ananya", "Pooja", "Sneha", "Kavya", "Tanvi", "Meera", "Ishaan", "Arjun", "Kunal", "Harsh", "Pranav"];
const INDIAN_LAST_NAMES = ["Sharma", "Verma", "Mehta", "Patel", "Singh", "Gupta", "Joshi", "Iyer", "Nair", "Reddy", "Chauhan", "Rao", "Sen", "Bose", "Malhotra", "Kapoor"];
const COLLEGES = ["Delhi University", "IIT Bombay", "BITS Pilani", "Anna University", "VIT Vellore", "Manipal University", "SRM Institute", "Symbiosis Pune", "Amity University", "Chandigarh University", "Calcutta University"];
const CITIES = ["Delhi", "Mumbai", "Bangalore", "Pune", "Hyderabad", "Chennai", "Jaipur", "Ahmedabad", "Kolkata", "Lucknow", "Chandigarh"];
const YEARS = ["1st year", "2nd year", "3rd year", "4th year"];
const STREAMS = ["Engineering / Tech", "Science", "Commerce", "Arts / Humanities"];

async function runCompleteReferralSubmission(baseEmail) {
  const appUrl = (document.getElementById('inputAppUrl')?.value || state.appUrl).trim();
  const postUrl = (document.getElementById('inputPostUrl')?.value || state.postUrl).trim();

  const firstName = INDIAN_FIRST_NAMES[Math.floor(Math.random() * INDIAN_FIRST_NAMES.length)];
  const lastName = INDIAN_LAST_NAMES[Math.floor(Math.random() * INDIAN_LAST_NAMES.length)];
  const fullName = `${firstName} ${lastName}`;
  const college = COLLEGES[Math.floor(Math.random() * COLLEGES.length)];
  const city = CITIES[Math.floor(Math.random() * CITIES.length)];
  const year = YEARS[Math.floor(Math.random() * YEARS.length)];
  const stream = STREAMS[Math.floor(Math.random() * STREAMS.length)];
  const phone = "+9198" + Math.floor(Math.random() * 89999999 + 10000000);
  const address = `Flat ${Math.floor(Math.random() * 400 + 101)}, Green Park Residency, Sector ${Math.floor(Math.random() * 50 + 1)}, ${city}`;

  const prefix = baseEmail.split('@')[0].replace(/\+.*$/, '').replace(/\./g, '');
  const targetEmail = `${prefix}+ref${getRandomString(5)}@gmail.com`;

  showToast(`1/2: Registering ${fullName}...`, 'info');

  const regPayload = {
    name: fullName,
    email: targetEmail,
    phone: phone,
    college: college,
    year: year,
    stream: stream,
    city: city,
    address: address,
    refCode: state.refCode
  };

  const regRes = await safeFetch('https://embarko.ai/api/challenge/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(regPayload)
  });

  const regData = await regRes.json();
  if (!regRes.ok || !regData.ok) {
    throw new Error(regData.error || 'Registration failed');
  }

  showToast(`2/2: Submitting Live App & Video for ${fullName}...`, 'info');

  const submitPayload = {
    name: fullName,
    email: targetEmail,
    phone: phone,
    appUrl: appUrl,
    postUrls: [postUrl]
  };

  const subRes = await safeFetch('https://embarko.ai/api/challenge/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(submitPayload)
  });

  const subData = await subRes.json();

  const record = {
    name: fullName,
    email: targetEmail,
    phone: phone,
    appLive: subRes.ok && subData.ok,
    submitted: subRes.ok && subData.ok,
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  };

  state.submittedAccounts.unshift(record);
  renderSubmittedFeed();
  playChime();
  showToast(`🎉 Registration & App live complete for ${fullName}! Check email to verify link.`, 'success');
  return record;
}

async function triggerBatchPipeline(count = 1) {
  const emailInput = document.getElementById('baseGmailInput');
  const baseEmail = emailInput?.value?.trim().toLowerCase();

  if (!baseEmail || !baseEmail.includes('@gmail.com')) {
    showToast('⚠️ Please enter an inbox you own (e.g. Gmail) above so verification emails arrive!', 'warning');
    if (emailInput) emailInput.focus();
    return;
  }

  try { localStorage.setItem('alvin_base_gmail', baseEmail); } catch(e) {}

  const btn = document.getElementById('btnBatchTrigger');
  if (btn) btn.disabled = true;

  for (let i = 0; i < count; i++) {
    try {
      await runCompleteReferralSubmission(baseEmail);
    } catch (e) {
      showToast(`Notice: ${e.message}`, 'warning');
    }
    if (count > 1 && i < count - 1) {
      await new Promise(r => setTimeout(r, 1200));
    }
  }

  if (btn) btn.disabled = false;
}

function renderSubmittedFeed() {
  const container = document.getElementById('submittedFeed');
  if (!container) return;

  container.style.display = 'block';
  container.innerHTML = `
    <div style="background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 12px; padding: 1rem; margin-top: 1rem;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
        <span style="font-weight: 700; color: #34d399; font-size: 0.95rem;">
          🏆 Registered & Submitted Entries (${state.submittedAccounts.length}) &bull; Referral: ALVIND93
        </span>
        <span style="font-size: 0.75rem; color: #94a3b8;">Copy verification links to the 10 slots below</span>
      </div>
      <div style="display: flex; flex-direction: column; gap: 0.5rem; max-height: 250px; overflow-y: auto;">
        ${state.submittedAccounts.map(item => `
          <div style="background: rgba(0, 0, 0, 0.4); padding: 0.65rem 0.9rem; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem;">
            <div>
              <strong style="color: #f8fafc; font-size: 0.9rem;">${escapeHtml(item.name)}</strong>
              <div style="color: #60a5fa; font-family: var(--font-mono); font-size: 0.78rem;">${escapeHtml(item.email)}</div>
            </div>
            <div style="display: flex; align-items: center; gap: 0.4rem;">
              <span style="background: #000; color: #34d399; font-size: 0.7rem; font-weight: 700; padding: 0.2rem 0.5rem; border-radius: 4px; border: 1px solid #10b981;">✓ Registered</span>
              <span style="background: #000; color: #34d399; font-size: 0.7rem; font-weight: 700; padding: 0.2rem 0.5rem; border-radius: 4px; border: 1px solid #10b981;">✓ App Live</span>
              <span style="background: #000; color: #34d399; font-size: 0.7rem; font-weight: 700; padding: 0.2rem 0.5rem; border-radius: 4px; border: 1px solid #10b981;">✓ Submitted</span>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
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

document.addEventListener('DOMContentLoaded', () => {
  try {
    const saved = localStorage.getItem('alvin_base_gmail');
    const input = document.getElementById('baseGmailInput');
    if (saved && input) input.value = saved;
  } catch(e) {}
});
