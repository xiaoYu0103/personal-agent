# Store the verified API key with Windows current-user DPAPI.
$ErrorActionPreference = 'Stop'
$secret = Read-Host 'New DeepSeek API key' -AsSecureString
try {
    $key = [System.Net.NetworkCredential]::new('', $secret).Password.Trim()
    if (-not $key) { throw 'Empty key' }
    $models = Invoke-RestMethod -Uri 'https://api.deepseek.com/models' -Headers @{ Authorization = "Bearer $key" } -MaximumRedirection 0 -TimeoutSec 15
    if ($models.data.id -notcontains 'deepseek-flash') { throw 'Model unavailable' }
    $dir = if ($env:BRAIN_HOME) { $env:BRAIN_HOME } else { Join-Path $HOME '.personal-agent' }
    [void][IO.Directory]::CreateDirectory($dir)
    [IO.File]::WriteAllText((Join-Path $dir 'deepseek.dpapi'), (ConvertFrom-SecureString -SecureString $secret))
    Write-Output 'DeepSeek fallback verified and encrypted.'
} catch {
    throw 'DeepSeek verification failed. No settings changed.'
} finally {
    $secret.Dispose()
    Remove-Variable -Name key -ErrorAction SilentlyContinue
}
