param([switch]$Initialize)
$ErrorActionPreference = 'Stop'
$secret = ConvertTo-SecureString -String ([IO.File]::ReadAllText("$HOME/.personal-agent/grid-volume.dpapi"))
try {
  $command = '/opt/personal-agent/unlock.sh'
  if ($Initialize) { $command += ' init' }
  $PSNativeCommandArgumentPassing = 'Standard'
  [Net.NetworkCredential]::new('', $secret).Password | ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes grid "tr -d '\r' | $command"
  if ($LASTEXITCODE) {throw 'Volume unlock failed'}
} finally {
  $secret.Dispose()
}
