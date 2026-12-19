"""Checks the whole server: a real local Worker and database, with a fake Telegram.

    npm run test:api
"""
import sys, json, time, threading, subprocess, urllib.request, urllib.error, os, tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
root = str(Path(__file__).parent.parent)
temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
S = temp.name
Path(S, "vars").write_text("BOT_TOKEN=123:test\nTELEGRAM_API=http://127.0.0.1:9911\n")
sys.path[:0] = [root + "/tests", root + "/backend/worker"]
from test_logic import signed
from logic import webhook_secret
calls=[]; mode={"status":200}
class H(BaseHTTPRequestHandler):
    def do_POST(s):
        b=json.loads(s.rfile.read(int(s.headers["Content-Length"]))); calls.append((s.path.split("/")[-1],b))
        s.send_response(mode["status"]); s.end_headers(); s.wfile.write(b'{"ok":true}')
    def log_message(s,*a): pass
threading.Thread(target=HTTPServer(("127.0.0.1",9911),H).serve_forever,daemon=True).start()
B="http://127.0.0.1:8792"
log=open(S+"/dev.log","w")
node="node"
args=[node, root+"/node_modules/wrangler/bin/wrangler.js"]
P=["--persist-to",S+"/state"]
subprocess.run(args+["d1","migrations","apply","smart-task-scheduler","--local"]+P,cwd=root,stdout=log,stderr=log,check=True)
p=subprocess.Popen(args+["dev","--port","8792","--test-scheduled","--env-file",S+"/vars"]+P,cwd=root,stdout=log,stderr=log)
def req(m,path,body=None,auth=None,h={}):
    hd={"Content-Type":"application/json",**h}
    if auth: hd["Authorization"]="tma "+auth
    r=urllib.request.Request(B+path,method=m,headers=hd,data=None if body is None else (body if isinstance(body,bytes) else json.dumps(body).encode()))
    try:
        with urllib.request.urlopen(r,timeout=60) as x: t=x.read(); c=x.status
    except urllib.error.HTTPError as e: t=e.read(); c=e.code
    try: return c,json.loads(t)
    except ValueError: return c,t.decode()[:200]
bad=0
def ok(name,cond,info=""):
    global bad; bad+=not cond; print("PASS" if cond else "FAIL",name,"" if cond else info)
try:
    end=time.time()+120
    while True:
        try: urllib.request.urlopen(B+"/",timeout=5).read(); break
        except Exception:
            if time.time()>end or p.poll() is not None: log.flush(); raise SystemExit("server did not start\n"+open(S+"/dev.log",encoding="utf8",errors="replace").read()[-2000:])
            time.sleep(.3)
    now=int(time.time()); a=signed(auth_date=now,user_id=42); b=signed(auth_date=now,user_id=77)
    r=req("GET","/api/tasks"); ok("no login -> 401",r[0]==401,r)
    r=req("GET","/api/tasks",auth=a.replace("42","43")); ok("forged login -> 401",r[0]==401,r)
    r=req("GET","/api/tasks",auth=a); ok("empty list",r==(200,[]),r)
    r=req("POST","/api/tasks",{"title":"Қўнғироқ <b>","priority":1,"due_at":now+900,"remind_before":15},a); ok("create",r[0]==201 and r[1]["description"] is None,r); t=r[1]
    r=req("POST","/api/tasks",{"title":"plain"},a); ok("create no date",r[0]==201 and r[1]["due_at"] is None,r)
    r=req("POST","/api/tasks",{"title":""},a); ok("empty title -> 422",r[0]==422,r)
    r=req("POST","/api/tasks",b"{bad",a); ok("bad json -> 400",r[0]==400,r)
    r=req("GET","/api/tasks",auth=b); ok("other user sees nothing",r==(200,[]),r)
    r=req("PUT",f"/api/tasks/{t['id']}",{**t,"title":"x"},b); ok("other user cannot edit",r[0]==404,r)
    r=req("DELETE",f"/api/tasks/{t['id']}",auth=b); ok("other user cannot delete",r[0]==404,r)
    r=req("DELETE","/api/tasks/abc",auth=a); ok("bad id -> 404",r[0]==404,r)
    cron=lambda: req("GET","/cdn-cgi/local/scheduled")
    mode["status"]=500; cron(); ok("reminder tried",len(calls)==1,calls)
    mode["status"]=200; cron(); ok("retried after Telegram error",len(calls)==2 and calls[1][1]["chat_id"]==42 and "Due in 15 min" in calls[1][1]["text"],calls)
    cron(); ok("not sent twice",len(calls)==2,calls)
    req("PUT",f"/api/tasks/{t['id']}",{**t,"remind_before":60},a); cron(); ok("new time reminds again",len(calls)==3,calls)
    req("PUT",f"/api/tasks/{t['id']}",{**t,"remind_before":60,"title":"Call"},a); cron(); ok("renaming does not remind again",len(calls)==3,calls)
    req("POST","/api/tasks",{"title":"later","due_at":now+7200,"remind_before":60},a); cron(); ok("future reminder waits",len(calls)==3,calls)
    r=req("PUT","/api/language",{"lang":"uz"}); ok("language needs login",r[0]==401,r)
    r=req("PUT","/api/language",{"lang":"de"},b); ok("unknown language -> 422",r[0]==422,r)
    for l in ("ru","uz"): r=req("PUT","/api/language",{"lang":l},b)
    ok("language saved",r==(200,{"lang":"uz"}),r)
    req("POST","/api/tasks",{"title":"uz task","due_at":now+900,"remind_before":15},b); cron()
    ok("reminder in Uzbek","daqiqa qoldi" in calls[-1][1]["text"] and "Bajarildi" in json.dumps(calls[-1][1]),calls[-1])
    calls.clear(); h={"X-Telegram-Bot-Api-Secret-Token":webhook_secret("123:test")}
    r=req("POST","/telegram/webhook",{"message":{}}); ok("fake webhook -> 403",r[0]==403,r)
    r=req("POST","/telegram/webhook",{"message":{"chat":{"id":42,"type":"private"},"text":"/start"}},h=h); ok("/start replies",r[0]==200 and calls and "web_app" in json.dumps(calls[-1]),(r,calls))
    req("POST","/telegram/webhook",{"message":{"chat":{"id":55,"type":"private"},"from":{"id":55,"language_code":"ru"},"text":"/start"}},h=h); ok("/start in Russian","Открыть" in json.dumps(calls[-1],ensure_ascii=False),calls[-1])
    cb=lambda uid:{"callback_query":{"id":"1","from":{"id":uid},"data":f"done:{t['id']}","message":{"message_id":5,"chat":{"id":uid}}}}
    req("POST","/telegram/webhook",cb(77),h=h); ok("other user's button does nothing",calls[-1][1]["text"]=="Bu vazifa endi mavjud emas",calls)
    req("POST","/telegram/webhook",cb(42),h=h); ok("Mark done button",calls[-1][1]["text"]=="Marked done",calls)
    r=req("GET","/api/tasks",auth=a); ok("done task is last",r[1][-1]["id"]==t["id"] and r[1][-1]["done"]==1,r)
    r=req("DELETE",f"/api/tasks/{t['id']}",auth=a); ok("delete",r[0]==200,r)
finally:
    if os.name=="nt": subprocess.run(["taskkill","/PID",str(p.pid),"/T","/F"],capture_output=True)
    else: p.terminate()
    p.wait(20); log.close()
print("failures:",bad); sys.exit(bool(bad))
