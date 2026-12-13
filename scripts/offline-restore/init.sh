#!/bin/sh
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
exec </dev/null >/dev/ttyS0 2>&1
trap 'poweroff -f' EXIT
set -e
ulimit -c 0
modprobe virtio_pci
modprobe virtio_blk
sleep 1
echo VM-START
test ! -e /sys/class/net/eth0
test "$(wc -l </proc/swaps)" = 1
test "$(ls /sys/class/net)" = lo
echo VM-ISOLATED
tar xf /dev/vda -C /db 2>/dev/null
echo VM-DB
mount --bind /dev /db/dev
mount -t proc proc /db/proc
export PATH=/nix/var/nix/profiles/default/bin:/usr/lib/postgresql/bin:$PATH

mkdir -p /db/verify
tar xf /dev/vdb -C /db/verify 2>/dev/null
python3 -IB /check.py 2>/dev/null
echo VM-DONE