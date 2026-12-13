"""Serve mode of the restore VM (guest side). Loaded by guest.py only when the host passed /serve.json.

After the restored database passes every guest audit, this starts, inside the guest:
- Supabase Auth (GoTrue) and PostgREST from pinned release binaries, connected over the local socket,
- a prefix router on :8000 (`/auth/v1/*`, `/rest/v1/*`) standing in for the hosted API gateway,
- a psql bridge on :8001 for the host test suite (token required; runs psql as `postgres`, no superuser).

QEMU runs with `restrict=on`: the guest can open no connection outward; the host reaches only the two
forwarded ports on 127.0.0.1. Signing keys are generated per run by the host and live only in guest memory.
Only aggregate lines (`CT ...`) are printed; request bodies, rows and logs are never printed.
"""

import hmac
import http.client
import http.server
import json
import os
import socket
import struct
import subprocess
import threading
import time
import urllib.request

ROUTES = {"/auth/v1": 9999, "/rest/v1": 3000}
HOP = {"host", "connection", "content-length", "transfer-encoding", "keep-alive"}


def egress_blocked():
    # Host gateway, a public address and the slirp DNS: every outward connect must fail.
    for host, port in (("10.0.2.2", 445), ("1.1.1.1", 443), ("10.0.2.3", 53)):
        s = socket.socket()
        s.settimeout(3)
        try:
            s.connect((host, port))
            return False
        except OSError:
            pass
        finally:
            s.close()
    return True


class Router(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def proxy(self):
        prefix = next((p for p in ROUTES if self.path == p or self.path.startswith(p + "/") or self.path.startswith(p + "?")), None)
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        if prefix is None:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        rest = self.path[len(prefix):] or "/"
        if rest.startswith("?"):
            rest = "/" + rest
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        conn = http.client.HTTPConnection("127.0.0.1", ROUTES[prefix], timeout=120)
        try:
            conn.request(self.command, rest, body=body, headers=headers)
            r = conn.getresponse()
            data = r.read()
        except OSError:
            self.send_response(502)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        finally:
            conn.close()
        self.send_response(r.status)
        for k, v in r.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = do_HEAD = do_OPTIONS = proxy


def bridge(token, stop, counters):
    srv = socket.create_server(("0.0.0.0", 8001))
    srv.settimeout(1)

    def handle(conn):
        lock = threading.Lock()

        def frame(kind, data):
            with lock:
                conn.sendall(struct.pack(">BI", kind, len(data)) + data)

        try:
            f = conn.makefile("rb")
            head = json.loads(f.readline(4096))
            if not hmac.compare_digest(str(head.get("token", "")), token):
                counters["rejected"] += 1
                return
            args = head.get("args")
            if args == ["__poweroff__"]:
                stop.set()
                frame(3, b"0")
                return
            if not (isinstance(args, list) and args and args[0] == "psql" and all(isinstance(a, str) for a in args)):
                counters["rejected"] += 1
                return
            counters["sessions"] += 1
            p = subprocess.Popen(
                ["chroot", "/db", "/sbin/su-exec", "postgres", "psql", "-h", "/tmp", *args[1:]],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )

            def feed():
                try:
                    while chunk := f.read1(65536):
                        p.stdin.write(chunk)
                        p.stdin.flush()
                except OSError:
                    pass
                finally:
                    try:
                        p.stdin.close()
                    except OSError:
                        pass

            def pump(stream, kind):
                while chunk := stream.read1(65536):
                    frame(kind, chunk)

            threads = [threading.Thread(target=feed, daemon=True),
                       threading.Thread(target=pump, args=(p.stdout, 1)),
                       threading.Thread(target=pump, args=(p.stderr, 2))]
            for t in threads:
                t.start()
            code = p.wait()
            threads[1].join()
            threads[2].join()
            frame(3, str(code).encode())
        except (OSError, ValueError):
            counters["rejected"] += 1
        finally:
            conn.close()

    while not stop.is_set():
        try:
            conn, _ = srv.accept()
        except socket.timeout:
            continue
        threading.Thread(target=handle, args=(conn,), daemon=True).start()
    srv.close()


def ready(url, tries=120):
    for _ in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    return True
        except OSError:
            pass
        time.sleep(0.5)
    return False


def serve(say, require, admin_sql):
    cfg = json.loads(open("/serve.json", encoding="utf8").read())
    os.unlink("/serve.json")  # keys stay in this process only
    require(egress_blocked())
    say("serve egress blocked", True)
    # The hosted project's database is owned by `postgres` (checked read-only on the source); initdb made the
    # bootstrap role its owner. Align it so database-level settings behave as on the source.
    admin_sql("alter database postgres owner to postgres")
    say("serve database owner", admin_sql("select pg_get_userbyid(datdba) = 'postgres' from pg_database where datname = 'postgres'"))
    sock = "/db/tmp"
    base = {"PATH": "/usr/bin:/bin", "HOME": "/tmp"}
    auth_env = dict(base,
        GOTRUE_API_HOST="127.0.0.1", PORT="9999", API_EXTERNAL_URL=cfg["external"],
        GOTRUE_SITE_URL=cfg["external"], GOTRUE_DB_DRIVER="postgres", GOTRUE_DB_NAMESPACE="auth",
        DATABASE_URL="postgres://supabase_auth_admin@/postgres?host=" + sock + "&sslmode=disable",
        GOTRUE_DB_MIGRATIONS_PATH="/srv/auth-migrations",
        GOTRUE_JWT_ISSUER=cfg["external"] + "/auth/v1", GOTRUE_JWT_AUD="authenticated",
        GOTRUE_JWT_EXP="3600", GOTRUE_JWT_DEFAULT_GROUP_NAME="authenticated",
        GOTRUE_JWT_ADMIN_ROLES="service_role", GOTRUE_JWT_SECRET=cfg["legacySecret"],
        GOTRUE_JWT_KEYS=json.dumps([cfg["privateJwk"]]),
        GOTRUE_DISABLE_SIGNUP="false", GOTRUE_EXTERNAL_EMAIL_ENABLED="true",
        GOTRUE_MAILER_AUTOCONFIRM="true", GOTRUE_SMS_AUTOCONFIRM="true",
        GOTRUE_RATE_LIMIT_EMAIL_SENT="100000", GOTRUE_RATE_LIMIT_TOKEN_REFRESH="100000",
        GOTRUE_RATE_LIMIT_VERIFY="100000", GOTRUE_RATE_LIMIT_SSO="100000", GOTRUE_RATE_LIMIT_OTP="100000",
        GOTRUE_LOG_LEVEL="error")
    rest_env = dict(base,
        PGRST_DB_URI="postgres://authenticator@/postgres?host=" + sock,
        PGRST_DB_SCHEMAS="public,graphql_public,api", PGRST_DB_ANON_ROLE="anon",
        PGRST_JWT_SECRET=json.dumps({"keys": [cfg["publicJwk"]]}), PGRST_DB_USE_LEGACY_GUCS="false",
        PGRST_SERVER_HOST="127.0.0.1", PGRST_SERVER_PORT="3000", PGRST_ADMIN_SERVER_PORT="3001",
        PGRST_DB_CHANNEL_ENABLED="true", PGRST_LOG_LEVEL="crit")
    logs = {n: open("/tmp/" + n + ".log", "wb") for n in ("auth", "rest")}
    procs = [
        subprocess.Popen(["/srv/auth"], env=auth_env, stdin=subprocess.DEVNULL, stdout=logs["auth"], stderr=logs["auth"]),
        subprocess.Popen(["/srv/postgrest"], env=rest_env, stdin=subprocess.DEVNULL, stdout=logs["rest"], stderr=logs["rest"]),
    ]
    stop = threading.Event()
    counters = {"sessions": 0, "rejected": 0}
    router = http.server.ThreadingHTTPServer(("0.0.0.0", 8000), Router)
    threads = [threading.Thread(target=router.serve_forever, daemon=True),
               threading.Thread(target=bridge, args=(cfg["bridgeToken"], stop, counters), daemon=True)]
    started = False
    try:
        auth_up = ready("http://127.0.0.1:9999/health")
        rest_up = ready("http://127.0.0.1:3001/ready")
        say("serve auth", auth_up, "rest", rest_up)
        require(auth_up and rest_up)
        for t in threads:
            t.start()
        started = True
        print("VM-SERVING", flush=True)
        deadline = time.monotonic() + cfg.get("maxSeconds", 3000)
        while not stop.wait(2):
            require(all(p.poll() is None for p in procs))
            require(time.monotonic() < deadline)
        say("serve bridge sessions", counters["sessions"], "rejected", counters["rejected"])
    finally:
        stop.set()
        if started:
            router.shutdown()
        for p in procs:
            p.terminate()
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()
        for f in logs.values():
            f.close()
        say("serve log lines auth", sum(1 for _ in open("/tmp/auth.log", "rb")),
            "rest", sum(1 for _ in open("/tmp/rest.log", "rb")))
