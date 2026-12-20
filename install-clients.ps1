param([switch]$Apply,[string]$UserRoot=$HOME)
$ErrorActionPreference='Stop'
$cli=Join-Path $PSScriptRoot 'brain.cmd'
if(!(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'dist/cli.js'))){throw 'Run pnpm run build first'}
$source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'skills/personal-memory/SKILL.md'))
$body=$source.TrimEnd()+"`n`nWindows PowerShell: "+[char]96+"& '"+$cli.Replace("'","''")+"' status"+[char]96+". Replace status with the command arguments above. Use this absolute path for every brain command.`n"
$targets=foreach($client in '.codex','.dsh'){Join-Path $UserRoot "$client/skills/personal-memory/SKILL.md"}
foreach($file in $targets){
 if((Test-Path -LiteralPath $file) -and [IO.File]::ReadAllText($file) -ne $body){throw "Existing skill differs: $file"}
 Write-Output $file
}
$guide=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'skills/global-memory.md')).Trim()
$guides=foreach($client in '.codex','.dsh'){Join-Path $UserRoot "$client/AGENTS.md"}
foreach($file in $guides){
 if((Test-Path -LiteralPath $file) -and ![IO.File]::ReadAllText($file).Contains($guide)){throw "Existing instructions differ: $file"}
 Write-Output $file
}
if(!$Apply){Write-Output 'Preview only. Use -Apply to install.';return}
foreach($file in $targets){
 if(Test-Path -LiteralPath $file){continue}
 [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
 $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew)
 try{$bytes=[Text.Encoding]::UTF8.GetBytes($body);$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
}
foreach($file in $guides){
 if(Test-Path -LiteralPath $file){continue}
 $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew)
 try{$bytes=[Text.Encoding]::UTF8.GetBytes($guide+"`n");$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
}
