param(
    [Parameter(Mandatory)][string]$BackupFile,
    [string]$PostgresBin = 'C:\Program Files\PostgreSQL\15\bin',
    [int]$Port = 55440
)
$ErrorActionPreference = 'Stop'
$Root = Join-Path (Split-Path $PSScriptRoot -Parent) '.uploads\learning-postgres'
$BackupDirectory = (Resolve-Path -LiteralPath (Join-Path $Root 'backups')).Path
$Backup = (Resolve-Path -LiteralPath $BackupFile).Path
if ((Split-Path $Backup -Parent) -ne $BackupDirectory -or [IO.Path]::GetExtension($Backup) -ne '.dump') {
    throw 'Select a local learning backup from the dedicated backups directory.'
}
$Expected = (Get-Content -LiteralPath "$Backup.sha256" -Raw).Trim()
if ($Expected -ne (Get-FileHash -LiteralPath $Backup -Algorithm SHA256).Hash) { throw 'Learning backup checksum mismatch.' }
$Restore = 'thinkova_learning_recovery_' + [DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff')
$Owner = 'thinkova_learning_owner'
$Connection = @('-h', '127.0.0.1', '-p', "$Port", '-U', $Owner)
$Watch = [Diagnostics.Stopwatch]::StartNew()
try {
    $env:PGPASSWORD = [IO.File]::ReadAllText((Join-Path $Root 'owner-password'))
    & (Join-Path $PostgresBin 'createdb.exe') @Connection $Restore
    if ($LASTEXITCODE -ne 0) { throw 'Cannot create a separate recovery database.' }
    & (Join-Path $PostgresBin 'pg_restore.exe') @Connection -d $Restore --no-owner --no-acl --exit-on-error $Backup
    if ($LASTEXITCODE -ne 0) { throw "Restore failed in $Restore." }
    $RestoreSeconds = $Watch.Elapsed.TotalSeconds
    # Install the audit view on older backups too. This applies only to the restored copy.
    & (Join-Path $PostgresBin 'psql.exe') @Connection -d $Restore -v ON_ERROR_STOP=1 -f (Join-Path $PSScriptRoot '..\backend\learning\003-recovery-integrity.sql') | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Recovery views could not be installed in $Restore." }
    & (Join-Path $PostgresBin 'psql.exe') @Connection -d $Restore -v ON_ERROR_STOP=1 -f (Join-Path $PSScriptRoot '..\backend\learning\004-projection-queue.sql') | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Relational integrity checks could not be installed in $Restore." }
    $Report = & (Join-Path $PostgresBin 'psql.exe') @Connection -d $Restore -v ON_ERROR_STOP=1 -At -c "SELECT json_build_object('attempts',(SELECT count(*) FROM learning_attempts),'violations',(SELECT count(*) FROM learning_recovery_states WHERE (scope_intact AND checkpoint_intact AND rewards_intact AND completion_event_intact) IS NOT TRUE),'states',(SELECT COALESCE(json_agg(s),'[]'::json) FROM learning_recovery_summary s));"
    if ($LASTEXITCODE -ne 0) { throw "Recovery audit failed in $Restore." }
    $Report = $Report | ConvertFrom-Json
    [pscustomobject]@{ database = $Restore; restoreSeconds = [math]::Round($RestoreSeconds, 2); attempts = $Report.attempts; violations = $Report.violations; states = $Report.states } | ConvertTo-Json -Depth 8
    if ($Report.violations -ne 0) { throw 'Restored attempt data has integrity violations.' }
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
