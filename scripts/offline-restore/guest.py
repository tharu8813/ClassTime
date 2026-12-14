"""Private PG17 VM verifier. No connections outside the guest or raw data output."""

import collections
import hashlib
import json
import os
import pathlib
import re
import subprocess

P = pathlib.Path

# pg_restore creates extensions as the bootstrap superuser, so pg_init_privs names it as grantor.
# The managed source records the member owner instead. pg_dump writes ACLs as a difference from
# pg_init_privs, so align only the members whose ownership was replayed. Effective ACLs do not change.
# tests/offline-restore.test.cjs runs this exact block against the pinned Supabase image.
# BEGIN ALIGN_INIT_PRIVS
ALIGN_INIT_PRIVS = """
update pg_catalog.pg_init_privs i
set initprivs = regexp_replace(i.initprivs::text, '(^|[{,=/])' || b.rolname || '(?=[=/,}])', '\\1' || o.rolname, 'g')::aclitem[]
from pg_catalog.pg_depend d
join pg_catalog.pg_extension e on e.oid = d.refobjid
cross join (select rolname from pg_catalog.pg_roles where oid = 10) b
cross join lateral (
  select r.rolname from pg_catalog.pg_roles r
  where r.oid = coalesce(
    (select c.relowner from pg_catalog.pg_class c where d.classid = 'pg_catalog.pg_class'::regclass and c.oid = d.objid),
    (select p.proowner from pg_catalog.pg_proc p where d.classid = 'pg_catalog.pg_proc'::regclass and p.oid = d.objid))
) o
where d.refclassid = 'pg_catalog.pg_extension'::regclass and d.deptype = 'e'
  and e.extname in ('pgcrypto', 'pg_stat_statements', 'uuid-ossp')
  and i.classoid = d.classid and i.objoid = d.objid and i.objsubid = 0 and i.privtype = 'e'
  and b.rolname ~ '^[a-z_][a-z0-9_]*$' and o.rolname ~ '^[a-z_][a-z0-9_]*$' and o.rolname <> b.rolname;
"""
# END ALIGN_INIT_PRIVS


def say(*a):
    print("CT", *a, flush=True)


def require(ok):
    if not ok:
        raise ValueError()


def load(name):
    return json.loads(P(name).read_text(encoding="utf-8-sig"))


def sha(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def run(args, data=None):
    return subprocess.run(
        ["chroot", "/db", "/sbin/su-exec", "postgres"] + args,
        input=data,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=90,
    )


SERVE = P("/serve.json").exists()


def inspect():
    require(os.getpid() > 1 and P("/sys/class/net/lo").exists())
    # Serve mode adds one NIC behind QEMU restrict=on (serve.py checks that nothing leaves the guest).
    nics = {n.name for n in P("/sys/class/net").iterdir()}
    require(
        nics == ({"lo", "eth0"} if SERVE else {"lo"})
        and len(P("/proc/swaps").read_text().splitlines()) == 1
    )
    require(
        P("/sys/block/vda/ro").read_text().strip() == "1"
        and P("/sys/block/vdb/ro").read_text().strip() == "1"
    )
    os.chdir("/db/verify")
    before, wanted, keys = verify_files()
    restore_archive(before, wanted, keys)


def verify_files():
    m = load("sha256-manifest.json")
    actual = {p.as_posix(): p for p in P(".").rglob("*") if p.is_file()}
    say("manifest", type(m).__name__, len(m))
    wanted = {}
    for row in m:
        key = row["Path"].replace("\\", "/")
        require(key and key not in wanted and not key.startswith("/") and ".." not in key.split("/"))
        wanted[key] = row
    missing = wanted.keys() - actual.keys()
    extra = actual.keys() - wanted.keys()
    mismatch = sum(
        sha(actual[k]) != wanted[k]["SHA256"].lower() or actual[k].stat().st_size != wanted[k]["Bytes"]
        for k in wanted.keys() & actual.keys()
    )
    say(
        "missing",
        len(missing),
        "mismatch",
        mismatch,
        "extras",
        len(extra),
        "self",
        "sha256-manifest.json" in extra,
        "summary",
        "summary.json" in extra,
    )
    s = load("summary.json")
    say("summary fields", len(s))
    say(
        "summary",
        s.get("R2DownloadCheck") == "PASS",
        s.get("R2ListingStable") is True,
        s.get("WriteFreezeVerified") is True,
    )
    before = load("r2-inventory-before.json")
    after = load("r2-inventory-after.json")
    say("r2", type(before).__name__, len(before), len(after), before == after)
    if isinstance(before, list) and before:
        say(
            "fields",
            *[
                k
                for k in (
                    "Path",
                    "Name",
                    "Size",
                    "Hashes",
                    "ModTime",
                    "Metadata",
                    "IsDir",
                    "MimeType",
                    "ETag",
                    "Key",
                )
                if k in before[0]
            ],
        )
    say(
        "objects",
        sum(k.startswith("r2/") for k in actual),
        "covered",
        sum(k.startswith("r2/") for k in wanted),
    )
    roles = P("database/roles-no-passwords.sql").read_text(encoding="utf-8-sig")
    say(
        "roles",
        len(re.findall("^CREATE ROLE ", roles, re.M)),
        "alters",
        len(re.findall("^ALTER ROLE ", roles, re.M)),
        "grants",
        len(re.findall("^GRANT ", roles, re.M)),
        "password clauses",
        len(re.findall(r"\bPASSWORD\b", roles, re.I)),
    )
    say("log empty", sum(p.stat().st_size == 0 for p in P(".").glob("rclone*.log")))
    require(not missing and not mismatch and extra == {"sha256-manifest.json", "summary.json"})
    require(
        before == after
        and len(before) > 0
        and s["R2Objects"] == len(before)
        and s["R2Bytes"] == sum(r["Size"] for r in before)
    )
    keys = {"r2/" + r["Path"] for r in before}
    require(
        len(keys) == len(before)
        and keys == {k for k in actual if k.startswith("r2/")}
        and keys <= wanted.keys()
    )
    require(s.get("R2DownloadCheck") == "PASS" and s.get("R2ListingStable") is True)
    verified = 0
    for r in before:
        p = actual["r2/" + r["Path"]]
        require(r["Size"] == p.stat().st_size and not r["IsDir"])
        require(
            any(a.lower() in ("md5", "sha1", "sha256") and b for a, b in (r.get("Hashes") or {}).items())
        )
        for a, b in (r.get("Hashes") or {}).items():
            if a.lower() in ("md5", "sha1", "sha256") and b:
                require(hashlib.new(a.lower(), p.read_bytes()).hexdigest() == b.lower())
                verified += 1
    say("inventory hashed", verified, "metadata", sum(bool(r.get("Metadata")) for r in before))
    return before, wanted, keys


def restore_archive(before, wanted, keys):
    roles = P("database/roles-no-passwords.sql").read_text(encoding="utf-8-sig")
    for p in [P("."), P("database")]:
        p.chmod(0o755)
    P("database/postgres.dump").chmod(0o444)
    dump = "/verify/database/postgres.dump"

    def restore(*args):
        return run(["pg_restore", *args, dump])

    toc = restore("-l")
    say("toc exit", toc.returncode, "errbytes", len(toc.stderr))
    require(toc.returncode == 0 and not toc.stderr.strip())
    t = toc.stdout.decode()

    def entries(txt):
        return [l for l in txt.splitlines() if l and l[0].isdigit()]

    old = P("database/archive-toc.txt").read_text(encoding="utf-8-sig")
    say(
        "toc",
        len(entries(t)),
        len(entries(old)),
        entries(t) == entries(old),
        "17.12",
        t.count("17.12"),
        "custom",
        "Format: CUSTOM" in t,
    )
    require("Format: CUSTOM" in t and t.count("17.12") >= 2)
    say(
        "known extensions",
        *[
            k
            for k in [
                "supabase_vault",
                "pgcrypto",
                "pg_stat_statements",
                "uuid-ossp",
                "pgsodium",
                "pg_net",
                "pg_cron",
            ]
            if " EXTENSION - " + k + " " in t
        ],
    )
    x = restore("-f", "/dev/null")
    say("full read", x.returncode, "stderr", len(x.stderr))
    require(x.returncode == 0 and not x.stderr.strip())
    x = restore("-a", "-f", "-")
    require(x.returncode == 0 and not x.stderr.strip())
    rows = {}
    current = None
    for l in x.stdout.split(b"\n"):
        if current is not None:
            if l == b"\\.":
                current = None
            else:
                rows[current] += 1
        elif l.startswith(b"COPY "):
            current = l.split()[1].decode()
            rows[current] = 0
    require(current is None and len(rows) == t.count(" TABLE DATA "))
    say("copy tables", len(rows), "sum", sum(rows.values()))
    for k in [
        "vault.secrets",
        "storage.objects",
        "storage.buckets",
        "storage.migrations",
        "auth.users",
        "auth.schema_migrations",
        "supabase_migrations.schema_migrations",
        "public.storage_objects",
        "public.workspaces",
        "public.submissions",
    ]:
        say(k, rows.get(k, -1))
    say(
        "role admin",
        "CREATE ROLE postgres;" in roles,
        "superuser",
        "CREATE ROLE supabase_admin;" in roles,
    )
    require(
        rows.get("vault.secrets") == 0 and entries(t) == entries(old) and t.count(" EXTENSION - ") == 4
    )
    require(not re.search(r"\bPASSWORD\b", roles, re.I))
    require(
        all(
            l.startswith(("\\restrict ", "\\unrestrict "))
            for l in roles.splitlines()
            if l.lstrip().startswith("\\")
        )
    )

    def diag(tag, x):
        msg = x.stderr.decode(errors="replace")
        say(
            tag,
            x.returncode,
            "warnings",
            msg.count("WARNING:"),
            "errors",
            msg.count("ERROR:"),
            "bytes",
            len(msg),
        )
        if x.returncode or msg.strip():
            raise ValueError()
        return x.stdout

    db = "/var/lib/postgresql/ctdata"
    diag(
        "init",
        run(
            [
                "initdb",
                "-D",
                db,
                "-U",
                "supabase_admin",
                "--auth-local=trust",
                "--auth-host=reject",
                "--no-sync",
                "--locale=C",
                "--encoding=UTF8",
            ]
        ),
    )
    cfg = P("/db" + db + "/postgresql.conf")
    with cfg.open("a") as f:
        f.write(
            "\nlisten_addresses=''\nunix_socket_directories='/tmp'\nunix_socket_permissions=0700\nshared_preload_libraries='pg_stat_statements,supabase_vault'\nsession_preload_libraries='supautils'\ninclude='/etc/postgresql-custom/supautils.conf'\nwal_level=logical\nlogging_collector=off\nlog_statement='none'\nlog_min_error_statement=panic\n"
        )
    log = "/var/lib/postgresql/ct.log"
    server = run(["pg_ctl", "-D", db, "-w", "-l", log, "start"])
    if server.returncode:
        server.stderr += P("/db" + log).read_bytes()
    diag("start", server)
    try:
        conn = ["-h", "/tmp", "-U", "supabase_admin", "-w", "-d", "postgres"]

        def sql(q, tag=None):
            x = run(
                ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", *conn],
                q.encode(),
            )
            if tag or x.returncode or x.stderr.strip():
                diag(tag or "sql", x)
            return x.stdout.decode().strip()

        require(sql("show server_version_num") == "170012")
        require(
            "4"
            == sql(
                "select count(*) from pg_available_extensions where name in ('pg_stat_statements','uuid-ossp','pgcrypto','supabase_vault')"
            )
        )
        # Restore with the original bootstrap grantor. Its CREATE is satisfied by initdb.
        require(roles.splitlines().count("CREATE ROLE supabase_admin;") == 1)
        require(sql("select oid=10 and rolsuper from pg_roles where rolname='supabase_admin'") == "t")
        sql(
            "\n".join(l for l in roles.splitlines() if l != "CREATE ROLE supabase_admin;"), "role replay"
        )
        # Same TOC partition as scripts/classtime-db-recovery-rehearsal.sh.
        triggers = {
            m.group(1) for l in entries(t) if (m := re.search(r" EVENT TRIGGER - (\w+) postgres$", l))
        }
        ev = [
            l
            for l in entries(t)
            if any(
                " EVENT TRIGGER - " + k + " postgres" in l or " - EVENT TRIGGER " + k + " " in l
                for k in triggers
            )
        ]
        # pg_dump records extension member owners in the ACL TOC, not CREATE EXTENSION.
        acls = [l for l in entries(t) if re.search(r" ACL extensions (FUNCTION|TABLE) .+ postgres$", l)]
        main = [l for l in entries(t) if l not in ev and l not in acls]
        require(triggers and len(main) + len(ev) + len(acls) == len(entries(t)))
        say("audit event", len(triggers), len(ev), len(main))
        for group, opts in [(main, []), (acls, []), (ev, ["--role=postgres"])]:
            if group is acls:
                # Restrict ownership replay to actual extension members and exact TOC names.
                members = sql("""
                set search_path=pg_catalog;
                select case when p.oid is not null then 'FUNCTION '||p.oid::regprocedure::text
                     else 'VIEW '||c.oid::regclass::text end
                from pg_depend d join pg_extension e on d.refobjid=e.oid
                left join pg_proc p on d.classid='pg_proc'::regclass and d.objid=p.oid
                left join pg_class c on d.classid='pg_class'::regclass and d.objid=c.oid and c.relkind='v'
                where d.refclassid='pg_extension'::regclass and d.deptype='e'
                and e.extname in ('pgcrypto','pg_stat_statements','uuid-ossp')
                and coalesce(p.pronamespace,c.relnamespace)='extensions'::regnamespace
                """).splitlines()
                say("test members", len(members), len(acls))
                require(len(members) == len(acls) > 0)
                # TOC includes named OUT parameters. regprocedure uses only input types.
                expected_names = collections.Counter(
                    l.split(" ACL extensions ")[1].removesuffix(" postgres").split("(")[0] for l in acls
                )
                actual_names = collections.Counter(
                    m.replace("VIEW ", "TABLE ").replace("extensions.", "").split("(")[0]
                    for m in members
                )
                require(expected_names == actual_names)
                commands = []
                for member in members:
                    require(
                        re.fullmatch(
                            r"(?:FUNCTION|VIEW) extensions\.[a-z0-9_]+(?:\([a-z0-9 ,_\[\]]*\))?", member
                        )
                    )
                    commands.append("ALTER " + member + " OWNER TO postgres;")
                sql("BEGIN;" + "".join(commands) + ALIGN_INIT_PRIVS + "COMMIT;", "test extension owners")
                say(
                    "audit init privs bootstrap grantor",
                    sql(
                        "select count(*) from pg_init_privs i join pg_depend d on d.classid=i.classoid and d.objid=i.objoid"
                        " and d.refclassid='pg_extension'::regclass and d.deptype='e'"
                        " join pg_extension e on e.oid=d.refobjid and e.extname in ('pgcrypto','pg_stat_statements','uuid-ossp')"
                        " where i.initprivs::text ~ ('(^|[{,=/])' || (select rolname from pg_roles where oid=10) || '[=/,}]')"
                    ),
                )
            P("restore.list").write_text("\n".join(group) + "\n")
            P("restore.list").chmod(0o444)
            diag(
                "restore",
                restore(
                    "--exit-on-error",
                    "--single-transaction",
                    "--use-list=/verify/restore.list",
                    *opts,
                    *conn,
                ),
            )
        say(
            "audit event count",
            sql("select count(*) from pg_event_trigger where evtowner='postgres'::regrole"),
        )

        def number(q):
            return int(sql(q))

        allowed = [
            "public.profiles",
            "public.workspaces",
            "public.user_roles",
            "public.enrollments",
            "public.publications",
            "public.publication_snapshots",
            "public.student_progress",
            "public.problem_attempts",
            "public.submissions",
            "public.grading_runs",
            "public.grades",
            "public.student_feedback",
            "public.resubmission_requests",
            "private.classroom_owner",
            "public.course_teachers",
        ]
        for name in allowed:
            say("audit", name, rows.get(name, -1))
        require(all(re.fullmatch(r"\w+\.\w+", k) for k in rows))
        counts = dict(
            l.split("|")
            for l in sql(
                "\n".join("select '" + k + "',count(*) from " + k + ";" for k in rows)
            ).splitlines()
        )
        bad = sum(int(counts[k]) != v for k, v in rows.items())
        say("audit table mismatches", bad)
        for key, q in {
            "teachers": "select count(*) from public.user_roles where role='teacher'",
            "students": "select count(*) from public.user_roles where role='student'",
            "active": "select count(*) from public.enrollments where status='active'",
            "missingProfiles": "select count(*) from auth.users u left join public.profiles p on p.id=u.id where p.id is null",
            "invalidIndex": "select count(*) from pg_index where not indisvalid or not indisready",
            "unvalidated": "select count(*) from pg_constraint where not convalidated",
            "rlsOff": "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity",
            "apiDirect": "select count(*) from pg_proc where pronamespace='api'::regnamespace and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))",
            "vaultDependencies": "select count(*) from pg_proc where pronamespace in ('api'::regnamespace,'public'::regnamespace,'private'::regnamespace) and prosrc ilike '%vault.%'",
            "disabledTriggers": "select count(*) from pg_trigger where tgenabled='D' and not tgisinternal",
            "dbBytes": "select pg_database_size(current_database())",
            "roles": "select count(*) from pg_roles where rolname !~ '^pg_'",
            "roleGrants": "select count(*) from pg_auth_members where member in (select oid from pg_roles where rolname !~ '^pg_')",
            "extensions": "select count(*) from pg_extension where extname in ('uuid-ossp','pg_stat_statements','pgcrypto','supabase_vault')",
            "vault032": "select count(*) from pg_extension where extname='supabase_vault' and extversion='0.3.2'",
            "vaultRows": "select count(*) from vault.secrets",
            "postAuthTrigger": "select count(*) from pg_trigger where tgname='classtime_on_auth_user_created' and tgenabled<>'D'",
        }.items():
            say("audit", key, number(q))
        for kind in [
            "FUNCTION",
            "TRIGGER",
            "INDEX",
            "CONSTRAINT",
            "FK CONSTRAINT",
            "POLICY",
            "ROW SECURITY",
            "SEQUENCE SET",
            "ACL",
            "TABLE",
        ]:
            say(
                "audit archive",
                kind,
                sum(bool(re.match(r"^\d+; \d+ \d+ " + kind + r" ", l)) for l in entries(t)),
            )
        reg = {}
        stats = collections.Counter()
        for line in sql(
            "select json_build_array(object_key,status,size_bytes,sha256) from public.storage_objects"
        ).splitlines():
            k, status, size, digest = json.loads(line)
            reg[k] = (size, digest, status)
            require(status in ("ready", "reserved", "delete_pending", "deleted"))
            stats[(status, ("r2/" + k) in keys)] += 1
        for k, v in stats.items():
            say("audit registry", *k, v)
        orphans = sum(k[3:] not in reg for k in keys)
        wrong = sum(
            reg[k[3:]][:2] != (wanted[k]["Bytes"], wanted[k]["SHA256"].lower())
            for k in keys
            if k[3:] in reg
        )
        say("audit orphans", orphans, "mismatches", wrong)
        versions = set(sql("select version from supabase_migrations.schema_migrations").splitlines())
        say("audit ledger", len(versions))
        for key, q in {
            "submissionRefs": "select count(*) from public.submissions s left join public.storage_objects o on o.object_key=s.manifest_object_key where o.object_key is null or o.status<>'ready' or o.sha256<>s.manifest_sha256 or o.size_bytes<>s.size_bytes",
            "draftRefs": "select count(*) from public.student_progress s left join public.storage_objects o on o.object_key=s.draft_object_key where s.draft_object_key is not null and (o.object_key is null or o.status<>'ready' or o.sha256<>s.draft_sha256 or o.size_bytes<>s.draft_size_bytes)",
            "rpc": "select count(*) from pg_proc where pronamespace='api'::regnamespace",
            "multi": "select count(*) from pg_class where relname in ('course_teachers','workspace_teachers','classroom_teachers','teacher_approvals','course_members')",
        }.items():
            say("audit", key, number(q))
        live = collections.defaultdict(set)
        for line in sql(
            "select json_build_array(object_key,source) from public.storage_live_references"
        ).splitlines():
            k, source = json.loads(line)
            live[k].add(source)
        absent = {k for k in reg if reg[k][2] == "ready" and "r2/" + k not in keys}
        bypurpose = collections.Counter()
        workspace = set()
        for l in sql(
            "select json_build_array(object_key,purpose,workspace_id) from public.storage_objects"
        ).splitlines():
            k, p, w = json.loads(l)
            if k in absent:
                bypurpose[p] += 1
                workspace.add(w)
        for p, n in bypurpose.items():
            say(
                "audit missing",
                p
                if p
                in "workspace_file private_material test library publication_student publication_private student_draft submission grading workspace_version student_version backup attachment organization_logo".split()
                else "other",
                n,
            )
        say(
            "audit missingBytes",
            sum(reg[k][0] for k in absent),
            "workspaces",
            len(workspace),
            "liveAbsent",
            len(absent & live.keys()),
            "liveTotal",
            len(live),
            "unregistered",
            len(live.keys() - reg.keys()),
            "liveNotReady",
            sum(reg[k][2] != "ready" for k in live.keys() & reg.keys()),
        )
        present = {reg[j][:2] for j in reg.keys() - absent}
        say("audit duplicateBytes", sum(reg[k][:2] in present for k in absent))
        for source in "problem_project_nodes problem_private_materials problem_tests workspace_libraries publication_student publication_private student_progress submissions grading_runs organizations workspace_versions student_code_versions workspace_backups manifest_dependency".split():
            matches = {k for k in live if source in live[k]}
            if matches:
                say("audit live", source, len(matches), len(matches & absent))
        say(
            "audit shares",
            number("select count(*) from public.workspace_shares where revoked_at is null"),
        )
        say(
            "audit live enrollments",
            number(
                "select count(*) from public.enrollments e join public.publication_status p on p.publication_id=e.publication_id where p.is_live and e.status='active'"
            ),
        )
        say(
            "audit pending constraint",
            sql(
                "select count(*) filter(where connamespace='auth'::regnamespace),count(*) filter(where connamespace='storage'::regnamespace),count(*) filter(where connamespace='public'::regnamespace) from pg_constraint where not convalidated"
            ),
        )
        for stmt in sql(
            "select format('ALTER TABLE %s VALIDATE CONSTRAINT %I',conrelid::regclass,conname) from pg_constraint where not convalidated and conrelid<>0"
        ).splitlines():
            require(re.fullmatch(r"ALTER TABLE [a-z0-9_.]+ VALIDATE CONSTRAINT [a-zA-Z0-9_]+", stmt))
            sql("begin;" + stmt + ";rollback;", "test constraint")
        say(
            "audit public schema ACL",
            number(
                "select count(*) from pg_namespace where nspname='public' and has_schema_privilege('authenticated',oid,'usage')"
            ),
        )
        cleanup = set(sql("select object_key from public.storage_cleanup_candidates").splitlines())
        say("audit absent cleanup candidates", len(cleanup & absent))
        require(not any(k in live for k in absent))
        result = sql(
            """
begin;
create temp table cases on commit drop as
select e.id,e.student_id,w.created_by,w.id wid,a.request_id student_req,b.request_id private_req,
(select u.user_id from public.user_roles u where u.role='student' and u.user_id<>e.student_id and u.user_id<>w.created_by limit 1) stranger
from public.enrollments e join public.publication_status ps on ps.publication_id=e.publication_id
join public.workspaces w on w.id=e.workspace_id join public.publication_snapshots s on s.id=ps.snapshot_id
join public.storage_objects a on a.object_key=s.student_manifest_key
join public.storage_objects b on b.object_key=s.private_manifest_key
where e.status='active' and ps.is_live;
create temp table handins on commit drop as
select s.id,s.workspace_id,w.created_by,s.enrollment_id,e.student_id,w.deleted_at is not null deleted,private.can_grade_workspace(s.workspace_id,w.created_by) permitted from public.submissions s join public.enrollments e on e.id=s.enrollment_id join public.workspaces w on w.id=s.workspace_id;
grant select on cases,handins to service_role;
set local role service_role;
select count(*),count(*) filter(where exists(select from api.get_student_lesson(c.student_id,c.id) l where l.manifest_request_id=c.student_req)),
 count(*) filter(where exists(select from api.get_storage_object_for_actor(c.student_id,c.student_req,false))),
 count(*) filter(where exists(select from api.get_storage_object_for_actor(c.student_id,c.private_req,false))),
 count(*) filter(where exists(select from api.get_storage_object_for_actor(c.created_by,c.private_req,false))),
 count(*) filter(where exists(select from api.get_storage_object_for_actor(c.stranger,c.private_req,false))),
 count(*) filter(where api.get_workspace_gradebook(c.created_by,c.wid) is not null)
from cases c;
do $$
declare c record;
begin
 for c in select * from cases loop
   if c.stranger is null then raise exception 'missing fixture'; end if;
   begin
     perform * from api.get_student_lesson(c.stranger,c.id);
     raise exception 'cross account access';
   exception when raise_exception then
     if sqlerrm<>'Enrollment missing' then raise; end if;
   end;
 end loop;
end $$;
select count(*),count(api.get_my_submission(student_id,enrollment_id,id)),count(*) filter(where deleted) from handins;
select count(*),count(*) filter(where permitted),count(api.get_workspace_submission_detail(created_by,workspace_id,id)) filter(where permitted) from handins;
do $$
declare h record;
begin
 for h in select * from handins where not permitted loop
   begin
     perform api.get_my_submission((select stranger from cases where stranger<>h.student_id limit 1),h.enrollment_id,h.id);
     raise exception 'unexpected student read';
   exception when raise_exception then
     if sqlerrm<>'Enrollment missing' then raise; end if;
   end;
   begin
     perform api.get_workspace_submission_detail(h.created_by,h.workspace_id,h.id);
     raise exception 'unexpected read';
   exception when raise_exception then
     if sqlerrm<>'Authorized grader required' then raise; end if;
   end;
 end loop;
end $$;
rollback;
""",
            "test rpc",
        )
        lessons, submissions, graders = [
            [int(v) for v in line.split("|")] for line in result.splitlines()
        ]
        n = lessons[0]
        require(n > 0 and lessons == [n, n, n, 0, n, 0, n])
        require(submissions[0] == submissions[1] > 0 and graders[1] == graders[2])
        for line in result.splitlines():
            require(re.fullmatch(r"[0-9|]+", line))
            say("audit rpc results", line)
        rls = sql(
            """
begin;
do $$
declare actor uuid; sid uuid; enabled boolean;
begin
 for actor,enabled in select p.id,u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()) from public.profiles p join auth.users u on u.id=p.id loop
  perform set_config('request.jwt.claims','{}',true);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  set local role authenticated;
  if exists(select from public.profiles) or exists(select from public.user_roles) then raise exception 'missing session'; end if;
  reset role;
  sid:=gen_random_uuid();
  insert into auth.sessions(id,user_id,created_at,updated_at) values(sid,actor,now(),now());
  perform set_config('request.jwt.claims',json_build_object('sub',actor,'session_id',sid,'role','authenticated')::text,true);
  set local role authenticated;
  if (select count(*) from public.profiles)<>enabled::int or exists(select from public.profiles where id<>actor)
     or exists(select from public.user_roles where user_id<>actor) then raise exception 'RLS mismatch'; end if;
  reset role;
 end loop;
end $$;
rollback;""",
            "test rls",
        )
        say(
            "audit profile isolation",
            number(
                "select count(*) from auth.users where deleted_at is null and (banned_until is null or banned_until<=now())"
            ),
        )
        seq = 0
        for name, value, called in re.findall(
            r"SELECT pg_catalog.setval\('([a-zA-Z0-9_.]+)', (\d+), (true|false)\);", x.stdout.decode()
        ):
            require(sql("select last_value,is_called::text from " + name) == value + "|" + called)
            seq += 1
        say("audit sequence", seq)
        say(
            "audit auth deleted",
            number("select count(*) from auth.users where deleted_at is not null"),
            "banned",
            number("select count(*) from auth.users where banned_until>now()"),
        )
        say(
            "audit auth live enrollments",
            number(
                "select count(*) from public.enrollments e join auth.users u on u.id=e.student_id join public.publication_status p on p.publication_id=e.publication_id where p.is_live and e.status='active' and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())"
            ),
        )
        say(
            "audit auth schemas",
            number(
                "select count(*) from pg_constraint where not convalidated and connamespace='pg_catalog'::regnamespace"
            ),
        )
        expected = set(P("/expected").read_text().splitlines())
        say("audit versions", len(expected - versions), len(versions - expected))

        def fingerprints(stream):
            out = {}
            for block in stream.split(b"\nCOPY ")[1:]:
                head, body = block.split(b"\n", 1)
                require(head.endswith(b" FROM stdin;") and head not in out)
                data, end, _ = body.partition(b"\n\\.\n")
                require(end or body.startswith(b"\\.\n"))
                if not end:
                    data = b""
                out[head] = sorted(hashlib.sha256(row).digest() for row in data.split(b"\n"))
            return out

        one = fingerprints(x.stdout)
        archive = diag("test reexport", run(["pg_dump", "-Fc", *conn]))
        two = fingerprints(diag("test data", run(["pg_restore", "-a", "-f", "-"], archive)))
        replay = diag("test toc", run(["pg_restore", "-l"], archive)).decode()

        def catalog(text):
            return collections.Counter(re.sub(r"^\d+; \d+ \d+ ", "", line) for line in entries(text))

        original, restored = catalog(t), catalog(replay)
        say("audit catalog", sum((original - restored).values()), sum((restored - original).values()))

        def acl(data):
            return collections.Counter(
                x
                for x in data.splitlines()
                if x.startswith((b"GRANT ", b"REVOKE ", b"ALTER DEFAULT PRIVILEGES "))
            )

        a = acl(diag("test acl", restore("-s", "-f", "-")))
        b = acl(diag("test acl", run(["pg_restore", "-s", "-f", "-"], archive)))
        say(
            "audit catalog grants",
            sum(a.values()),
            sum(b.values()),
            sum((a - b).values()),
            sum((b - a).values()),
        )
        require(original == restored)
        stats = rb"(REVOKE|GRANT) [A-Z]+ ON (FUNCTION|TABLE) extensions[.]pg_stat_statements(?:_reset|_info)?[ (]"
        say(
            "audit catalog grants stats-only",
            sum(v for k, v in (a - b).items() if re.match(stats, k)),
            sum(v for k, v in (b - a).items() if re.match(stats, k)),
        )
        # Semantic equality is now exact: no tolerated statistics grant differences remain.
        require(a == b)
        reset = number("""select count(*) from pg_proc p cross join pg_roles r
            where p.pronamespace='extensions'::regnamespace and p.proname='pg_stat_statements_reset'
            and r.rolname in ('anon','authenticated','service_role','authenticator')
            and has_function_privilege(r.oid,p.oid,'EXECUTE')""")
        say("audit reset privileges", reset)
        readers = number("""select count(*) from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator')
            and (pg_has_role(r.oid,'pg_read_all_stats','USAGE') or pg_has_role(r.oid,'pg_monitor','USAGE'))""")
        say("audit stats readers", readers)
        require(reset == 0 and readers == 0)
        say(
            "audit stats views",
            number("""select count(*) from pg_class c where c.relnamespace='extensions'::regnamespace
            and c.relname in ('pg_stat_statements','pg_stat_statements_info') and
            has_table_privilege('authenticated',c.oid,'SELECT')"""),
        )
        require(number("select count(*) from vault.secrets") == 0)
        require(number("select count(*) from pg_index where not indisvalid or not indisready") == 0)
        require(
            number(
                "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity"
            )
            == 0
        )
        require(
            number("select count(*) from pg_authid where rolname !~ '^pg_' and rolpassword is not null")
            == 0
        )
        require(
            not any(
                marker in P("/db" + log).read_bytes() for marker in (b"WARNING:", b"ERROR:", b"FATAL:")
            )
        )
        require(one == two and len(one) == len(rows) and bad == 0)
        require(len(versions) > 0 and versions == expected)
        require(seq > 0 and seq == sum(" SEQUENCE SET " in l for l in entries(t)))
        require(not orphans and not wrong and not live.keys() - reg.keys())
        say(
            "audit compare COPY",
            len(one),
            len(two),
            len(one.keys() - two.keys()),
            sum(v != two.get(k) for k, v in one.items()),
        )
        say(
            "audit compare log warnings",
            P("/db" + log).read_bytes().count(b"WARNING:"),
            "errors",
            P("/db" + log).read_bytes().count(b"ERROR:"),
        )
        say("audit compare r2hash", sum(bool(r["Hashes"].get("md5")) for r in before))
        say(
            "audit compare acl",
            number("select count(*) from pg_authid where rolname !~ '^pg_' and rolpassword is not null"),
        )
        say("audit compare backups", number("select count(*) from public.workspace_backups"))
        say(
            "audit auth live teacher",
            number(
                "select count(*) from auth.users u join public.user_roles r on r.user_id=u.id where r.role='teacher' and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())"
            ),
        )
        say(
            "audit auth eligible owner",
            number(
                "select count(*) from public.workspaces w join auth.users u on u.id=w.created_by where w.deleted_at is null and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())"
            ),
        )
        say(
            "audit auth eligible graded",
            number(
                "select count(*) from public.submissions s join public.enrollments e on e.id=s.enrollment_id join auth.users u on u.id=e.student_id where u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())"
            ),
        )
        say(
            "audit compare constraints pending",
            sql(
                "select count(*) filter(where contype='c'),count(*) filter(where contype='f'),count(*) filter(where connamespace='vault'::regnamespace),count(*) filter(where connamespace='private'::regnamespace) from pg_constraint where not convalidated"
            ),
        )
        say(
            "audit log",
            P("/db" + log).read_bytes().count(b"WARNING:"),
            P("/db" + log).read_bytes().count(b"ERROR:"),
        )
        if SERVE:
            # Only after every audit above passed: expose the restored database to the host tests.
            import importlib.util

            spec = importlib.util.spec_from_file_location("serve", "/serve.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            mod.serve(say, require, sql)
    finally:
        diag("stop", run(["pg_ctl", "-D", db, "-m", "fast", "-w", "stop"]))
    say("EVIDENCE_ONLY", len(absent))


if __name__ == "__main__":
    try:
        inspect()
    except Exception:
        say("BLOCKED")
        raise SystemExit(1)
