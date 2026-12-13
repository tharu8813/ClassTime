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


def entry(name, data, ino):
    name = name.encode() + b"\0"
    fields = [ino, stat.S_IFREG | 0o755, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(name), 0]
    head = b"070701" + b"".join(("%08x" % x).encode() for x in fields) + name
    return head + b"\0" * (-len(head) % 4) + data + b"\0" * (-len(data) % 4)


def boot(kit, work):
    manifest = json.loads(
        (HERE.parents[1] / "supabase/migration-manifest.json").read_text(encoding="utf8")
    )
    versions = "\n".join(row["version"] for row in manifest["remote_migrations"])
    files = [
        ("init", (HERE / "init.sh").read_bytes().replace(b"\r", b"")),
        ("check.py", (HERE / "guest.py").read_bytes()),
        ("expected", versions.encode()),
        ("TRAILER!!!", b""),
    ]
    data = b"".join(entry(n, b, i + 1) for i, (n, b) in enumerate(files))
    first = (kit / "init.gz").read_bytes()
    (work / "boot.gz").write_bytes(first + b"\0" * (-len(first) % 4) + gzip.compress(data))


def verify_kit(kit, seal):
    require(kit.is_absolute() and kit.drive.upper() in ("C:", "D:") and kit.resolve() == kit)
    require(re.fullmatch("[0-9a-f]{64}", seal) and digest(kit / "kit.json") == seal)
    spec = json.loads((kit / "kit.json").read_text(encoding="utf-8-sig"))
    require(spec["image"] == IMAGE)
    hashes = spec["files"]
    files = {"init.gz", "kernel", "pg.tar"} | {
        p.relative_to(kit).as_posix() for p in (kit / "qemu").rglob("*") if p.is_file()
    }
    require("qemu/qemu-system-x86_64.exe" in files and files == hashes.keys())
    for name in files:
        require(digest(kit / name) == hashes[name])


def run():
    require(os.name == "nt" and len(sys.argv) == 5 and sys.argv[1] == "--real")
    kit = Path(sys.argv[2])
    check()
    verify_kit(kit, sys.argv[3])
    with tempfile.TemporaryDirectory(prefix="ct-proof-", dir="R:/") as tmp:
        work = Path(tmp)
        boot(kit, work)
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
            "none",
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
        result = subprocess.run(
            cmd,
            cwd=kit,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=420,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        lines = result.stdout.decode(errors="replace").splitlines()
        require(result.returncode == 0 and "VM-ISOLATED" in lines and "VM-DONE" in lines)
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
