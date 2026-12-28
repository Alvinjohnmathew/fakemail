import json, urllib.request, urllib.error, sys

BASE = 'http://localhost:3111'

def post(path, body=None):
    req = urllib.request.Request(BASE + path,
        data=json.dumps(body or {}).encode(), headers={'Content-Type': 'application/json'}, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())

s, d = post('/api/registrations/batch', {"email": "alvinjohnmathew@gmail.com", "count": 10, "refCode": "ALVIND93"})
print('batch:', s, d.get('ok'), 'created', d.get('created'), 'failed', d.get('failed'), d.get('error'))
regs = d.get('registrations', [])
start = int(sys.argv[1]) if len(sys.argv) > 1 else 11

ok = 0
for i, reg in enumerate(regs):
    code = f"CODE{start+i:04d}XYZ"
    s2, d2 = post(f"/api/registrations/{reg['id']}/verify-mail", {"code": code})
    if d2.get('ok'): ok += 1
    else: print('verify fail slot', i+1, s2, d2.get('error'))
print('verified:', ok, '/', len(regs))

urls, ok2 = [], 0
for i, reg in enumerate(regs):
    s2, d2 = post(f"/api/registrations/{reg['id']}/submit-app", {})
    if d2.get('ok'):
        ok2 += 1; urls.append(d2.get('appUrl'))
    else:
        print('submit fail slot', i+1, s2, d2.get('error'))
print('submitted:', ok2, '/', len(regs))
print('unique app urls:', len(set(urls)) == len(urls), 'count:', len(urls))
for u in urls: print(' ', u)

if urls:
    s3, d3 = post('/api/registrations/batch', {"email": "alvinjohnmathew@gmail.com", "count": 1})
    r1 = d3['registrations'][0]
    post(f"/api/registrations/{r1['id']}/verify-mail", {"code": f"CODE{start+10:04d}XYZ"})
    s4, d4 = post(f"/api/registrations/{r1['id']}/submit-app", {"appUrl": urls[0]})
    print('dup manual link guard:', s4, d4.get('ok'), (d4.get('error') or '')[:70])
    # double-submit guard on slot 1
    s5, d5 = post(f"/api/registrations/{regs[0]['id']}/submit-app", {})
    print('double-submit guard:', s5, d5.get('ok'), (d5.get('error') or '')[:70])
