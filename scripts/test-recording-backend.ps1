# Run from a checkout with Node dependencies installed and Docker available.
$ErrorActionPreference = 'Stop'
$name = 'thinkova-recording-test-' + [guid]::NewGuid().ToString('N')
$previousUri = $env:THINKOVA_CLASS_TEST_MONGO_URI
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $container = docker run --rm -d --name $name --memory 512m --cpus 1 -p '127.0.0.1::27017' mongo:7 --replSet rs0 --bind_ip_all --wiredTigerCacheSizeGB 0.25
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the disposable MongoDB container.' }
    for ($i = 0; $i -lt 30; $i++) {
        docker exec $name mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { break }
        Start-Sleep -Seconds 1
    }
    docker exec $name mongosh --quiet --eval 'rs.initiate()' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the test replica set.' }
    for ($i = 0; $i -lt 30; $i++) {
        if ((docker exec $name mongosh --quiet --eval 'db.hello().isWritablePrimary') -eq 'true') { break }
        Start-Sleep -Seconds 1
    }
    $port = (docker port $name 27017/tcp).Split(':')[-1]
    $env:THINKOVA_CLASS_TEST_MONGO_URI = "mongodb://127.0.0.1:${port}/thinkova_class_test?directConnection=true"
    # Serialize suites so the load test has the disposable Mongo instance to itself.
    node node_modules/vitest/vitest.mjs run --hookTimeout=60000 --no-file-parallelism tests/admin-dashboard.test.ts tests/tutor-class-scheduling.test.ts tests/recording-backend-load.test.ts tests/recording-staging-cleanup.test.ts tests/recording-review-azure.test.ts
    if ($LASTEXITCODE -ne 0) { throw 'Recording backend tests failed.' }
} finally {
    if ($container -and $container -match '^[a-f0-9]{64}$') { docker stop $container | Out-Null }
    $env:THINKOVA_CLASS_TEST_MONGO_URI = $previousUri
    Pop-Location
}
