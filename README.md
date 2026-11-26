# ⚡ TempMail Studio & Verification Hub

An automated verification link engine that extracts confirmation links (such as **Embarko AI** challenge verification links) directly from your mail and verifies them automatically.

---

## 🚀 Quick Start

### Method 1: Instant Launch (Recommended for Windows)
Just **double-click** `start.bat`.
It starts the Node.js server and opens the web dashboard at `http://localhost:3000`.

### Method 2: Direct Browser Launch
Double-click `index.html` in file explorer to open it in Chrome, Edge, or Firefox.

### Method 3: Via NPM
```bash
npm start
```

---

## 📬 Automatic Mail & Link Capture Features

The software provides 3 automatic ways to copy mail & confirmation links directly into the software without manual work:

### Mode 1: 📋 Live Auto-Clipboard Streamer (Gmail / Outlook / Webmail)
- **Zero-click ingestion**: Simply copy any verification link or email text in Gmail, Outlook, or your browser.
- When you switch back to this software (or click anywhere), it automatically captures the link, fills the next available slot (#1 to #10), copies the clean link, and automatically verifies it!
- You can also click **"Auto-Paste from Clipboard Now"** or press **Ctrl+V** anywhere on the page.

### Mode 2: 📧 Live In-App Disposable Mailbox
- Instantly generates an active temporary email address (`@mail.tm`).
- Polls incoming messages every 3 seconds.
- As soon as a verification email arrives, it displays the message, extracts the confirmation link, copies the link into the verification station, and clicks verify automatically.

### Mode 3: 🔒 Direct Gmail / IMAP Inbox Sync
- Connects directly to your mail inbox via secure IMAP.
- Enter your email address and Google App Password (16 characters).
- Click **"Start Live Auto-Check (Every 5s)"**: the backend continuously monitors your Gmail inbox in the background, extracts verification emails, and streams links straight into the station!

---

## ⚡ 10-Entry Batch Verification Station

- **10 Dedicated Slots**: Fill up to 10 verification links simultaneously.
- **Verify All 10 Entries at Once**: Verifies all filled slots in sequence with smooth spacing.
- **Multi-Line Auto-Distributor**: Paste full email bodies or multiple links at once; the engine automatically extracts the codes and distributes them across the slots.
- **Auto-Verify Toggle**: When toggled ON, any link captured from mail or clipboard verifies automatically the instant it arrives.

---

## 📁 File Structure

- `index.html` / `public/index.html` - Modern Web Dashboard UI
- `style.css` / `public/style.css` - Dark-Slate responsive cyberpunk UI styles
- `app.js` / `public/app.js` - Auto-Clipboard streamer, live temp mailbox & IMAP frontend engine
- `server.js` - Lightweight Node.js server with IMAP connection, webhook, proxy & verification endpoints
- `cli-verifier.js` - Terminal CLI verifier
- `auto_verify.py` - Python 3 alternative CLI verifier
- `start.bat` - 1-Click launcher for Windows
