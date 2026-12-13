"""Opt-in Windows launcher. No input paths other than a sealed kit and a direct X: child."""

import ctypes
import gzip
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
IMAGE = "sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7"


def require(ok):
    if not ok:
        raise ValueError()


def digest(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def check():
    import winreg

    k = ctypes.windll.kernel32
    k.SetErrorMode(3)

    def reg(key, name):
        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE, "SYSTEM\\CurrentControlSet\\Control\\" + key
        ) as h:
            return winreg.QueryValueEx(h, name)[0]

    require(reg("Power", "HibernateEnabled") == 0 and not os.path.exists("C:/hiberfil.sys"))
    require(
        reg("FileSystem", "NtfsEncryptPagingFile") == 1 and reg("CrashControl", "CrashDumpEnabled") == 0
    )
    for user in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        key = r"SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps"
        for suffix in ("", "\\python.exe", "\\qemu-system-x86_64.exe"):
            try:
                with winreg.OpenKey(user, key + suffix) as h:
                    require(not suffix and winreg.QueryInfoKey(h)[1] == 0)
            except FileNotFoundError:
                pass
    for d in ("X", "R"):
        b = ctypes.create_unicode_buffer(256)
        require(k.QueryDosDeviceW(d + ":", b, 256) and b.value == "\\Device\\VeraCryptVolume" + d)
        f = ctypes.c_ulong()
        require(k.GetVolumeInformationW(d + ":\\", None, 0, None, None, ctypes.byref(f), None, 0))
        require(bool(f.value & 0x80000) == (d == "X"))
    require(shutil.disk_usage("R:/").free > 2 * 1024**3)


def stage(src, dst):
    require(src.parent == Path("X:/") and re.fullmatch(r"CT-[0-9TZ]+", src.name))
    require(src.is_dir() and not src.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    total = 0
    with tarfile.open(dst, "x", format=tarfile.PAX_FORMAT) as tar:
        for folder, dirs, files in os.walk(src, onerror=lambda e: require(False)):
            for n in dirs + files:
                p = Path(folder, n)
                require(not p.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
            for n in files:
                p = Path(folder, n)
                total += p.stat().st_size
                require(total < 1024**3 and p.is_file() and p.stat().st_nlink == 1)
                tar.add(p, arcname=p.relative_to(src).as_posix(), recursive=False)
    check()
    with tarfile.open(dst, "r") as tar:
        for f in tar:
            require(f.isfile() and not Path(f.name).anchor and ".." not in Path(f.name).parts)
            with tar.extractfile(f) as b:
                require(digest(src / f.name) == hashlib.file_digest(b, "sha256").hexdigest())


def entry(name, data, ino, directory=False):
    name = name.encode() + b"\0"
    mode = (stat.S_IFDIR if directory else stat.S_IFREG) | 0o755
    fields = [ino, mode, 0, 0, 2 if directory else 1, 0, len(data), 0, 0, 0, 0, len(name), 0]
    head = b"070701" + b"".join(("%08x" % x).encode() for x in fields) + name
    return head + b"\0" * (-len(head) % 4) + data + b"\0" * (-len(data) % 4)


def boot(kit, work, serve=None):
    manifest = json.loads(
        (HERE.parents[1] / "supabase/migration-manifest.json").read_text(encoding="utf8")
    )
    versions = "\n".join(row["version"] for row in manifest["remote_migrations"])
    files = [
        ("init", (HERE / "init.sh").read_bytes().replace(b"\r", b"")),
        ("check.py", (HERE / "guest.py").read_bytes()),
        ("expected", versions.encode()),
    ]
    dirs = set()
    if serve is not None:
        # Serve mode: pinned Auth/PostgREST from the sealed kit, the serve module and this run's config.
        files += [("serve.json", serve), ("serve.py", (HERE / "serve.py").read_bytes()),
                  ("srv/auth", (kit / "bin/auth").read_bytes()), ("srv/postgrest", (kit / "bin/postgrest").read_bytes())]
        dirs = {"srv", "srv/auth-migrations"}
        files += [("srv/auth-migrations/" + p.name, p.read_bytes()) for p in sorted((kit / "bin/auth-migrations").iterdir())]
    entries = [entry(d, b"", i + 1, True) for i, d in enumerate(sorted(dirs))]
    entries += [entry(n, b, len(dirs) + i + 1) for i, (n, b) in enumerate(files + [("TRAILER!!!", b"")])]
    data = b"".join(entries)
    first = (kit / "init.gz").read_bytes()
    (work / "boot.gz").write_bytes(first + b"\0" * (-len(first) % 4) + gzip.compress(data))


def verify_kit(kit, seal):
    require(kit.is_absolute() and kit.drive.upper() in ("C:", "D:") and kit.resolve() == kit)
    require(re.fullmatch("[0-9a-f]{64}", seal) and digest(kit / "kit.json") == seal)
    spec = json.loads((kit / "kit.json").read_text(encoding="utf-8-sig"))
    require(spec["image"] == IMAGE)
    hashes = spec["files"]
    files = {"init.gz", "kernel", "pg.tar"} | {
        p.relative_to(kit).as_posix() for d in ("qemu", "bin") for p in (kit / d).rglob("*") if p.is_file()
    }
    require("qemu/qemu-system-x86_64.exe" in files and files == hashes.keys())
    for name in files:
        require(digest(kit / name) == hashes[name])


def run():
    serving = len(sys.argv) == 7 and sys.argv[1] == "--serve"
    require(os.name == "nt" and (serving or (len(sys.argv) == 5 and sys.argv[1] == "--real")))
    kit = Path(sys.argv[2])
    serve = None
    if serving:
        ports = [int(sys.argv[5]), int(sys.argv[6])]
        require(all(1024 < p < 65536 for p in ports) and ports[0] != ports[1])
        # This run's keys and bridge token arrive on stdin and are written only into the boot image on R:.
        serve = sys.stdin.buffer.read(65536)
        cfg = json.loads(serve)
        require(cfg["external"] == "http://127.0.0.1:%d" % ports[0] and len(cfg["bridgeToken"]) >= 32)
    check()
    verify_kit(kit, sys.argv[3])
    with tempfile.TemporaryDirectory(prefix="ct-proof-", dir="R:/") as tmp:
        work = Path(tmp)
        boot(kit, work, serve)
        stage(Path(sys.argv[4]), work / "input.tar")
        cmd = [
            kit / "qemu/qemu-system-x86_64.exe",
            "-L",
            "qemu/share",
            "-nodefaults",
            "-no-user-config",
            "-no-reboot",
            "-display",
            "none",
            "-monitor",
            "none",
            "-serial",
            "stdio",
            "-nic",
            # restrict=on: the guest cannot open any connection; only the host's 127.0.0.1 ports forward in.
            "user,model=virtio-net-pci,restrict=on,hostfwd=tcp:127.0.0.1:%d-:8000,hostfwd=tcp:127.0.0.1:%d-:8001" % tuple(ports)
            if serving else "none",
            "-machine",
            "q35,accel=whpx",
            "-smp",
            "2",
            "-m",
            "6144",
            "-kernel",
            "kernel",
            "-initrd",
            work / "boot.gz",
            "-append",
            "console=ttyS0 quiet panic=1 random.trust_cpu=on",
            "-drive",
            "if=virtio,file=pg.tar,format=raw,readonly=on",
            "-drive",
            "if=virtio,file=" + str(work / "input.tar") + ",format=raw,readonly=on",
        ]
        env = {
            "TEMP": tmp,
            "TMP": tmp,
            "SystemRoot": os.environ["SystemRoot"],
            "SystemDrive": os.environ["SystemDrive"],
            "PATH": str(kit / "qemu") + ";" + os.environ["SystemRoot"] + "/System32",
        }
        check()
        proc = subprocess.Popen(
            cmd,
            cwd=kit,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        timer = threading.Timer(3600 if serving else 420, proc.kill)
        timer.start()
        lines = []
        try:
            for raw in proc.stdout:
                line = raw.decode(errors="replace").rstrip("\r\n")
                lines.append(line)
                if serving and (line.startswith(("CT ", "VM-"))):
                    # The host test runner waits for VM-SERVING; only marker and aggregate lines are relayed.
                    print(line, flush=True)
            code = proc.wait()
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()
        marker = "VM-RESTRICTED" if serving else "VM-ISOLATED"
        require(code == 0 and marker in lines and "VM-DONE" in lines)
        reports = [line[3:] for line in lines if line.startswith("CT ")]
        require(reports and re.fullmatch(r"EVIDENCE_ONLY \d+", reports[-1]))
        return reports


if __name__ == "__main__":
    report = dict(
        WriteFreezeVerified=False,
        RestoreVerified=False,
        CanRestore=False,
        DeploymentAuthorized=False,
        BackupStatus="PRELIMINARY_ONLY",
    )
    try:
        report["evidence"] = run()
        report["result"] = "REVIEW_REQUIRED"
        code = 2
    except Exception:
        report["result"] = "BLOCKED"
        code = 1
    print(json.dumps(report))
    sys.exit(code)
