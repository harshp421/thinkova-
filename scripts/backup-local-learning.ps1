param([ValidateSet('thinkova_learning','thinkova_learning_browser')][string]$Database = 'thinkova_learning', [string]$PostgresBin = 'C:\Program Files\PostgreSQL\15\bin', [int]$Port = 55440)
$ErrorActionPreference = 'Stop'
$Root = Join-Path (Split-Path $PSScriptRoot -Parent) '.uploads\learning-postgres'
$BackupDir = Join-Path $Root 'backups'
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$Timestamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssfffZ')
$File = Join-Path $BackupDir "$Database-$Timestamp.dump"
$Partial = "$File.partial"
try {
    $env:PGPASSWORD = [IO.File]::ReadAllText((Join-Path $Root 'runtime-password'))
    & (Join-Path $PostgresBin 'pg_dump.exe') -h 127.0.0.1 -p $Port -U thinkova_learning_runtime -d $Database --format=custom --no-owner --no-acl --file=$Partial
    if ($LASTEXITCODE -ne 0) { throw 'Learning backup failed.' }
    & (Join-Path $PostgresBin 'pg_restore.exe') --list $Partial | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Learning backup is unreadable.' }
    Move-Item -LiteralPath $Partial -Destination $File
    $Hash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
    Set-Content -LiteralPath "$File.sha256" -Value $Hash
    Write-Output "Verified backup: $File"
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
