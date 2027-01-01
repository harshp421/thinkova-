param([string]$PostgresBin = 'C:\Program Files\PostgreSQL\15\bin', [int]$Port = 55440)
$ErrorActionPreference = 'Stop'
$Repo = Split-Path $PSScriptRoot -Parent
$Root = Join-Path $Repo '.uploads\learning-postgres'
$Data = Join-Path $Root 'data'
$Config = Join-Path $Repo 'backend\.env.local'
$OwnerPassword = Join-Path $Root 'owner-password'
$RuntimePassword = Join-Path $Root 'runtime-password'
$Database = 'thinkova_learning'
$Owner = 'thinkova_learning_owner'
$Runtime = 'thinkova_learning_runtime'

function New-LocalSecret { [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant() }
function Invoke-Postgres([string]$Program, [string[]]$Arguments) {
    & (Join-Path $PostgresBin "$Program.exe") @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}

if (Test-Path $Config) {
    if (Select-String -LiteralPath $Config -Pattern '^\s*LEARNING_DATABASE_URL\s*=' -Quiet) {
        throw 'LEARNING_DATABASE_URL already exists in backend/.env.local. Preserve existing configuration.'
    }
}
foreach ($OtherConfig in @('backend\.env', 'backend\.env.development', 'backend\.env.development.local')) {
    $OtherPath = Join-Path $Repo $OtherConfig
    if ((Test-Path $OtherPath) -and (Select-String -LiteralPath $OtherPath -Pattern '^\s*LEARNING_DATABASE_URL\s*=' -Quiet)) { throw "Existing learning configuration in $OtherConfig; preserve it." }
}
if (Test-Path $Root) { throw 'Dedicated local learning cluster already exists; inspect its state before provisioning again.' }
New-Item -ItemType Directory -Path $Root | Out-Null
[IO.File]::WriteAllText($OwnerPassword, (New-LocalSecret))
[IO.File]::WriteAllText($RuntimePassword, (New-LocalSecret))
$OwnerSecret = [IO.File]::ReadAllText($OwnerPassword)
$RuntimeSecret = [IO.File]::ReadAllText($RuntimePassword)
Invoke-Postgres 'initdb' @('-D', $Data, '-U', $Owner, '--auth=scram-sha-256', "--pwfile=$OwnerPassword", '--no-locale', '-E', 'UTF8')
Add-Content -LiteralPath (Join-Path $Data 'postgresql.conf') -Value "`nlisten_addresses = '127.0.0.1'`nport = $Port`n"
Invoke-Postgres 'pg_ctl' @('-D', $Data, '-l', (Join-Path $Root 'server.log'), 'start')
try {
    $env:PGPASSWORD = $OwnerSecret
    Invoke-Postgres 'createdb' @('-h', '127.0.0.1', '-p', "$Port", '-U', $Owner, $Database)
    Invoke-Postgres 'psql' @('-h', '127.0.0.1', '-p', "$Port", '-U', $Owner, '-d', $Database, '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $Repo 'backend\learning\schema.sql'))
    Invoke-Postgres 'psql' @('-h', '127.0.0.1', '-p', "$Port", '-U', $Owner, '-d', $Database, '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $Repo 'backend\learning\002-foundation.sql'))
    Invoke-Postgres 'psql' @('-h', '127.0.0.1', '-p', "$Port", '-U', $Owner, '-d', $Database, '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $Repo 'backend\learning\003-recovery-integrity.sql'))
    Invoke-Postgres 'psql' @('-h', '127.0.0.1', '-p', "$Port", '-U', $Owner, '-d', $Database, '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $Repo 'backend\learning\004-projection-queue.sql'))
    $Sql = "CREATE ROLE $Runtime LOGIN PASSWORD '$RuntimeSecret'; REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT CONNECT ON DATABASE $Database TO $Runtime; GRANT USAGE ON SCHEMA public TO $Runtime; GRANT SELECT ON ALL TABLES IN SCHEMA public TO $Runtime; GRANT INSERT ON learning_course_versions, learning_enrolments, learning_module_versions, learning_badge_definitions, learning_attempts, learning_attempt_events, learning_xp_transactions, learning_badge_transactions, learning_outbox_events, learning_processed_events TO $Runtime; GRANT UPDATE ON learning_attempts TO $Runtime;"
    $Sql | & (Join-Path $PostgresBin 'psql.exe') -h 127.0.0.1 -p $Port -U $Owner -d $Database -v ON_ERROR_STOP=1
    if ($LASTEXITCODE -ne 0) { throw 'Runtime role setup failed.' }
    $env:PGPASSWORD = $RuntimeSecret
    Invoke-Postgres 'psql' @('-h', '127.0.0.1', '-p', "$Port", '-U', $Runtime, '-d', $Database, '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT count(*) AS attempts FROM learning_attempts;')
    $Url = "postgresql://${Runtime}:${RuntimeSecret}@127.0.0.1:${Port}/${Database}"
    Add-Content -LiteralPath $Config -Value "`nLEARNING_DATABASE_URL=$Url"
    Write-Output "Configured local dedicated learning database on port $Port."
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
