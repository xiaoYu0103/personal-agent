# Verify locally without writing plaintext. Requires PowerShell 7.4+ binary pipes.
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion -lt [Version]'7.4') {throw 'Use PowerShell 7.4 or newer'}
$dir = "$HOME/.personal-agent/backups"
[void][IO.Directory]::CreateDirectory($dir)
$name = ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes grid 'cd /var/backups/personal-agent && ls -1 brain-*.tar.gz.age | sort | tail -1'
if ($LASTEXITCODE -or $name -notmatch '^brain-\d{8}T\d{6}Z\.tar\.gz\.age$') {throw 'No backup'}
$target = Join-Path $dir $name
scp -q -o BatchMode=yes -o StrictHostKeyChecking=yes "grid:/var/backups/personal-agent/$name" "$target.partial"
if ($LASTEXITCODE) {throw 'Backup transfer failed'}
$age = "$env:LOCALAPPDATA/Programs/personal-agent-runtime/backup-tools/age/age.exe"
$PSNativeCommandUseErrorActionPreference = $true
$members = & $age -d -i "$HOME/.ssh/brain_backup" "$target.partial" | tar -tzf -
if ($LASTEXITCODE -or $members -notcontains 'brain/MEMORY.md' -or $members -notcontains 'brain/.git/HEAD' -or $members -notcontains 'state/runtime.sqlite' -or ($members -notmatch '^(brain/|state/runtime\.sqlite(-wal|-shm)?$)')) {throw 'Backup verification failed'}
Move-Item -LiteralPath "$target.partial" -Destination $target -Force
Write-Output "Verified $name"
