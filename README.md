# ⚡ TempMail Studio - Unlimited Disposable Email & Instant Verification Engine

A temporary email application engineered to receive verification emails, automatically extract confirmation/verification links (like **Embarko AI** challenge verification links), and verify them with 1 click or completely hands-free.

---

## 🚀 Quick Start (Choose Any Method)

### Method 1: Instant Launch (Recommended for Windows)
Just **double-click** `start.bat`.
It will start the server and open the web dashboard in your browser at `http://localhost:3000`.

### Method 2: Direct Browser Launch (Zero Install)
Just **double-click** `index.html` in file explorer. It will open directly in Chrome, Edge, or Firefox.

### Method 3: Via NPM / Node
```bash
npm start
```

### Method 4: Automated Terminal Mode (CLI)
If you prefer working from PowerShell or Terminal:
```bash
# Interactive mode (creates email and prints verification links)
node cli-verifier.js

# Auto-Click mode (automatically confirms verification links via background HTTP request)
node cli-verifier.js --auto-click
```

Or using Python:
```bash
python auto_verify.py --auto-click
```

---

## 🎯 Designed for Verification Links (e.g., Embarko AI Challenge)

When you receive a verification email like this:
```text
Hi Alvin,
First, confirm your email: https://embarko.ai/challenge/verify?code=rG4ipOL_P6gtFtadKT9tGNyn
Referral points and your place on the leaderboard start once you do.
```

**TempMail Studio handles it automatically:**
1. **Live Push Polling**: Checks for incoming emails every 3 seconds with a visual pulse indicator and audio chime.
2. **Instant Link Detection**: The app scans incoming emails using regex and immediately extracts:
   - Primary Verification Link: `https://embarko.ai/challenge/verify?code=...`
   - One-Time Passwords (OTPs / 6-digit codes)
3. **1-Click Verification Banner**:
   - 🔗 **Open Link & Verify Now**: Opens the link in a new tab.
   - 📋 **Copy Link**: Copies the verification URL to your clipboard.
   - ⚡ **Verify in Background**: Pings the confirmation endpoint in the background without opening a new tab.
4. **Auto-Open Mode**: Toggle **"Auto-Open Verification Links"** ON in the top bar. Any incoming verification link will automatically open in a new tab as soon as the email arrives!

---

## ✨ Core Features

- ♾️ **Unlimited Temporary Emails**: Generate as many random or custom alias emails as you need (`@domain.com`).
- 🗂️ **Multi-Inbox Session Manager**: All created emails stay saved in your **Inboxes History** tab. Switch between multiple active inboxes anytime with 1 click.
- 📦 **Batch Email Generator**: Generate 5, 10, or 20 emails simultaneously and copy all of them at once.
- 🏆 **Built-in Referral Assistant**: Includes a dedicated assistant modal where you can store your referral link (`https://embarko.ai/challenge?cref=ALVIND93`) and quickly iterate through signups.
- 🌐 **Multi-Provider Support**: Switch between **Mail.tm**, **Mail.gw**, and **1SecMail** directly in the top navbar.
- 🔔 **Built-in Audio Chime**: Synthesized audio chime (Web Audio API) alerts you the moment an email arrives.
- 🛡️ **Safe Sandboxed Viewer**: Preview full HTML emails safely in an isolated sandbox, or switch to clean formatted plaintext.

---

## 📁 File Structure

- `index.html` - Main Web Dashboard UI
- `style.css` - Modern Dark-Slate responsive UI styles
- `app.js` - Core client-side engine (API providers, link extraction, session manager)
- `server.js` - Lightweight Node.js server with proxy and background verification endpoints
- `cli-verifier.js` - Node.js terminal CLI with optional `--auto-click`
- `auto_verify.py` - Python 3 alternative CLI
- `start.bat` - 1-Click launcher for Windows
