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
test "$(wc -l </proc/swaps)" = 1
if [ -e /serve.json ]; then
  # Serve mode: one NIC behind QEMU restrict=on (no outward connections). serve.py re-checks egress.
  modprobe virtio_net
  sleep 1
  test "$(ls /sys/class/net | tr '\n' ' ')" = "eth0 lo "
  ip link set lo up
  ip addr add 10.0.2.15/24 dev eth0
  ip link set eth0 up
  # A real default route, so the egress check proves QEMU blocks traffic, not that no route exists.
  ip route add default via 10.0.2.2
  echo VM-RESTRICTED
else
  test ! -e /sys/class/net/eth0
  test "$(ls /sys/class/net)" = lo
  echo VM-ISOLATED
fi
tar xf /dev/vda -C /db 2>/dev/null
echo VM-DB
mount --bind /dev /db/dev
mount -t proc proc /db/proc
export PATH=/nix/var/nix/profiles/default/bin:/usr/lib/postgresql/bin:$PATH

mkdir -p /db/verify
tar xf /dev/vdb -C /db/verify 2>/dev/null
python3 -IB /check.py 2>/dev/null
echo VM-DONE