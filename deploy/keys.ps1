# Send only the two provider secrets over a host-verified admin channel.
$ErrorActionPreference = 'Stop'
if (!$env:ARK_API_KEY) {throw 'Missing ARK_API_KEY'}
$secret = ConvertTo-SecureString -String ([IO.File]::ReadAllText("$HOME/.personal-agent/deepseek.dpapi"))
try {
    $payload = @{ark=$env:ARK_API_KEY;deepseek=[Net.NetworkCredential]::new('', $secret).Password.Trim()} | ConvertTo-Json -Compress
    $payload | ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes grid 'set -eu; cd /var/lib/pabrain; mountpoint -q .; umask 077; runuser -u pabrain -- sh -c "cat > keys.new && chmod 600 keys.new && mv -T keys.new keys.json"'
    if ($LASTEXITCODE) {throw 'Key transfer failed'}
} finally {
    $secret.Dispose()
    Remove-Variable -Name payload -ErrorAction SilentlyContinue
}
