#!/bin/bash
set -euo pipefail
cd /opt/personal-agent
mountpoint -q /var/lib/pabrain
# The mission is shipped with the application, never read from the private vault.
test -s app/DREAMING.md && test ! -L app/DREAMING.md || { echo 'Missing trusted app/DREAMING.md' >&2; exit 1; }
for tool in gateway device backup; do install -m 755 "app/deploy/$tool" "$tool"; done
install -m 644 app/deploy/personal-agent*.service app/deploy/personal-agent-backup.timer /etc/systemd/system/
systemctl daemon-reload
if [[ ! -e engine/node_modules ]]; then ln -s ../pinned/node_modules engine/node_modules; fi
ln -sfn ../engine/node_modules app/node_modules
cd /var/lib/pabrain
install -d -m 700 -o pabrain -g pabrain tmp state dsh
install -m 600 -o pabrain -g pabrain /dev/null maintenance.lock
profile=dsh/profiles/personal
runuser -u pabrain -- mkdir -p "$profile/node_modules"
runuser -u pabrain -- ln -sfn /opt/personal-agent/app "$profile/node_modules/personal-agent-bundle"
runuser -u pabrain -- tee "$profile/package.json" >/dev/null <<'EOF'
{"name":"dsh-profile-personal","private":true,"dependencies":{"personal-agent-bundle":"link:/opt/personal-agent/app"},"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","personal-agent-bundle"]}}}
EOF
systemctl start personal-agent.service
