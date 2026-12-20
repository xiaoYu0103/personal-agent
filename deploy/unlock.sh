#!/bin/bash
set -euo pipefail
umask 077
image=/var/lib/personal-agent.luks
dir=/var/lib/pabrain
if [[ ${1:-} == init ]]; then
  [[ ! -e $image && ! -e $dir ]] || exit 1
  install -d -m 700 "$dir"
  set -C
  : > "$image"
  truncate -s 2G "$image"
  IFS= read -r key
  [[ ${#key} == 64 ]]
  printf %s "$key" | cryptsetup luksFormat --batch-mode --type luks2 --pbkdf-memory 131072 --key-file - "$image"
  printf %s "$key" | cryptsetup open --key-file - "$image" pabrain
  unset key
  mkfs.ext4 -q /dev/mapper/pabrain
else
  if [[ ! -b /dev/mapper/pabrain ]]; then
    IFS= read -r key
    printf %s "$key" | cryptsetup open --key-file - "$image" pabrain
    unset key
  fi
fi
mountpoint -q "$dir" || mount -o nosuid,nodev /dev/mapper/pabrain "$dir"
[[ $(findmnt -n -o SOURCE --target "$dir") == /dev/mapper/pabrain ]]
chmod 700 "$dir"
chown pabrain:pabrain "$dir"
if [[ ${1:-} != init ]]; then
  systemctl start personal-agent.service
fi
