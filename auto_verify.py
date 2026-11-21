"""
TempMail Auto-Verification CLI (Python 3)
Requires only standard libraries (urllib, json, re, time).
"""

import urllib.request
import urllib.parse
import json
import re
import time
import random
import string
import sys

def api_request(url, method="GET", data=None, headers=None):
    if headers is None:
        headers = {}
    headers["User-Agent"] = "TempMail-Python-CLI/1.0"
    headers["Accept"] = "application/json, text/plain, */*"
    
    encoded_data = None
    if data is not None:
        if isinstance(data, dict):
            encoded_data = json.dumps(data).encode("utf-8")
            headers["Content-Type"] = "application/json"
        else:
            encoded_data = data.encode("utf-8")

    req = urllib.request.Request(url, data=encoded_data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=12) as response:
            body = response.read().decode("utf-8")
            try:
                return response.status, json.loads(body)
            except Exception:
                return response.status, body
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8")
        try:
            return e.code, json.loads(err_body)
        except Exception:
            return e.code, err_body

def random_string(n=8):
    return ''.join(random.choices(string.ascii_lowercase + string.digits, k=n))

def main():
    auto_click = "--auto-click" in sys.argv
    print("\n======================================================")
    print("⚡ TempMail Python Instant Verification Engine")
    print("======================================================\n")

    try:
        sys.stdout.write("🔍 Fetching active domains... ")
        sys.stdout.flush()
        status, data = api_request("https://api.mail.tm/domains")
        domains = [d["domain"] for d in data.get("hydra:member", []) if d.get("isActive")]
        if not domains:
            raise Exception("No active domains found")
        domain = domains[0]
        print(f"OK (@{domain})")

        username = f"user_{random_string(7)}"
        address = f"{username}@{domain}"
        password = f"P@{random_string(10)}!"

        sys.stdout.write(f"✉️  Creating account: {address}... ")
        sys.stdout.flush()
        api_request("https://api.mail.tm/accounts", method="POST", data={"address": address, "password": password})
        
        status, token_data = api_request("https://api.mail.tm/token", method="POST", data={"address": address, "password": password})
        token = token_data.get("token")
        if not token:
            raise Exception("Failed to get authorization token")
        print("OK!\n")

        print("------------------------------------------------------")
        print(f"👉 TEMPORARY EMAIL:  \033[92m\033[1m{address}\033[0m")
        print("------------------------------------------------------")
        print("📋 Copy this address and use it in your registration.")
        print("⏳ Polling for verification emails every 3 seconds...\n")

        seen_ids = set()
        auth_headers = {"Authorization": f"Bearer {token}"}

        while True:
            time.sleep(3)
            status, msgs_data = api_request("https://api.mail.tm/messages", headers=auth_headers)
            messages = msgs_data.get("hydra:member", []) if isinstance(msgs_data, dict) else []

            for msg in messages:
                msg_id = msg.get("id")
                if msg_id and msg_id not in seen_ids:
                    seen_ids.add(msg_id)
                    sender = msg.get("from", {}).get("address", "Unknown")
                    subject = msg.get("subject", "(No Subject)")
                    print(f"\n📬 NEW EMAIL RECEIVED from {sender}: {subject}")

                    # Fetch full email body
                    _, full_msg = api_request(f"https://api.mail.tm/messages/{msg_id}", headers=auth_headers)
                    text = full_msg.get("text", "")
                    html_parts = full_msg.get("html", [])
                    html = " ".join(html_parts) if isinstance(html_parts, list) else str(html_parts)
                    content = f"{text} {html}"

                    # Find Embarko or general verify link
                    embarko_match = re.search(r"https?://embarko\.ai/challenge/verify\?code=[a-zA-Z0-9_\-]+", content)
                    generic_match = re.search(r"https?://[^\s\"'<>]+(?:verify|verification|confirm|confirmation|activate|token=|code=)[^\s\"'<>]+", content)
                    verify_url = embarko_match.group(0) if embarko_match else (generic_match.group(0) if generic_match else None)

                    if verify_url:
                        print("\n======================================================")
                        print("🚀 VERIFICATION LINK DETECTED:")
                        print(f"\033[96m\033[4m{verify_url}\033[0m")
                        print("======================================================\n")

                        if auto_click:
                            sys.stdout.write("⚡ Auto-clicking verification link... ")
                            sys.stdout.flush()
                            try:
                                click_status, _ = api_request(verify_url)
                                print(f"DONE! (HTTP {click_status})")
                            except Exception as ce:
                                print(f"Error: {ce}")

                    # Find OTP
                    otp_match = re.search(r"(?:code|otp|pin|verification code)[\s:\-—]+([0-9]{4,8})\b", content, re.I) or re.search(r"\b([0-9]{6})\b", text)
                    if otp_match:
                        print(f"🔑 OTP CODE: \033[93m\033[1m{otp_match.group(1)}\033[0m\n")

    except KeyboardInterrupt:
        print("\nExiting.")
    except Exception as e:
        print(f"\n❌ Error: {e}")

if __name__ == "__main__":
    main()
