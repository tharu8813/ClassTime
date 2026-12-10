"""CI only: independent psql connections, deliberate advisory-lock contention."""
import os
import re
import select
import subprocess
import sys
import time

if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_OS") != "Linux":
    raise SystemExit("CI fixture only")
if len(sys.argv) != 2 or not re.fullmatch(r"[a-f0-9]{12,64}", sys.argv[1]):
    raise SystemExit("Expected disposable container ID")
cmd = ["docker", "exec", "-i", sys.argv[1], "psql", "-X", "-qAt", "-U", "postgres",
       "-d", "classtime_recovery_fixture", "-v", "ON_ERROR_STOP=1"]
def query(sql):
    return subprocess.run(cmd, input=sql, text=True, capture_output=True, check=True, timeout=30).stdout.strip()

if query("select current_database();") != "classtime_recovery_fixture":
    raise RuntimeError("Wrong DB")
# The first transaction holds its actual RPC locks until the second connection
# is observed waiting. No scheduling guess or sleep-only race assertion.
def race(label, left, right, expected_left, expected_right):
    name = "review_race_" + label
    first = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    second = None
    try:
        first.stdin.write("BEGIN; SET LOCAL statement_timeout='20s'; SET LOCAL ROLE service_role;\n" + left + ";\n")
        first.stdin.flush()
        if not select.select([first.stdout], [], [], 15)[0]:
            raise RuntimeError(label + ": first connection did not answer")
        got = first.stdout.readline().strip()
        if got != expected_left:
            raise AssertionError((label, "first", got, expected_left))
        second = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        second.stdin.write("SET application_name='" + name + "'; SET statement_timeout='20s'; SET ROLE service_role;\n" + right + ";\n")
        second.stdin.flush()
        end = time.monotonic()+10
        while time.monotonic()<end:
            waiting = query("select exists(select 1 from pg_stat_activity where datname=current_database() "
                            "and application_name='"+name+"' and wait_event_type='Lock' and wait_event='advisory');")
            if waiting == "t":
                break
            if second.poll() is not None:
                raise RuntimeError(label + ": contender exited before blocking")
            time.sleep(0.05)
        else:
            raise RuntimeError(label + ": did not observe competing advisory lock")
        first.stdin.write("COMMIT;\n")
        first.stdin.flush()
        out, err = first.communicate(timeout=15)
        if first.returncode:
            raise RuntimeError(label + ": first commit failed: " + err)
        out, err = second.communicate(timeout=15)
        if second.returncode:
            raise RuntimeError(label + ": second transaction failed: " + err)
        if out.strip() != expected_right:
            raise AssertionError((label, "second", out.strip(), expected_right))
        print("PASS: " + label + " (observed separate connection waiting)", flush=True)
    finally:
        for proc in (first, second):
            if proc is not None and proc.poll() is None:
                proc.kill()
                proc.communicate(timeout=5)

# Use only synthetic IDs and server-side fixture values. Validate UUIDs before
# interpolating into SQL; provider IDs and event IDs are fixed constants.
row = query("select user_id||'|'||session_id||'|'||id from private.review_admin_email_challenges")
a,s,ch = row.split("|")
def uuid(value):
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", value):
        raise ValueError("Invalid fixture UUID")
    return "'" + value + "'::uuid"
a,s,ch = map(uuid,(a,s,ch))
# Capture exact lease timestamps under owner rights; service role calls only
# the public review RPC, not the private ledger or marker tables.
leases = query("select id||'|'||attempt_count||'|'||lease_until from public.email_deliveries order by request_id").splitlines()
assert len(leases)==2
def lease(line):
    i,n,t=line.split("|")
    if n!="1" or not re.fullmatch(r"[0-9 :.+-]+", t):
        raise ValueError("Invalid synthetic lease")
    return uuid(i)+","+n+",'"+t+"'::timestamptz"
l1,l2=map(lease,leases)
ah="encode(sha256(convert_to('concurrent-admin@example.invalid','UTF8')),'hex')"
uh="encode(sha256(convert_to('concurrent-student@example.invalid','UTF8')),'hex')"
admin="select api.review_email_send_permit('admin',"+ch+",1,"+a+","+s+","+ah+",1)"
def permit(l,cap):
    return "select api.review_outbox_permit("+l+","+uh+","+str(cap)+")"
race("shared_cap", admin, permit(l1,1), "allowed", "budget_exhausted")
assert query("select count(*) from private.review_email_send_permits;")=="1"
race("same_lease", permit(l1,85), permit(l1,85), "allowed", "duplicate")
assert query("select count(*) from private.review_email_send_permits;")=="2"
assert query("set role service_role; select api.review_complete_outbox("+l1+",'sent','race-provider-id',null,null);")=="t"
event="select duplicate::text||'|'||applied::text from api.review_apply_outbox_webhook('race-event','email.bounced','race-provider-id',repeat('a',64))"
race("same_webhook",event,event,"false|true","true|false")
assert query("select count(*) from public.email_webhook_events where event_id='race-event';")=="1"
assert query("select count(*) from public.email_suppressions where reason='bounced';")=="1"
assert query("select status from public.email_deliveries where provider_message_id='race-provider-id';")=="bounced"
print("PASS: shared permit cap, duplicate lease, duplicate bounce, durable ledger and suppression",flush=True)
