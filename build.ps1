$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

function Invoke-Step {
    param(
        [string]$Name,
        [string]$Command,
        [string[]]$Arguments
    )

    Write-Host "`n==> $Name"
    & $Command @Arguments | Out-Host
    if ($LASTEXITCODE -ne 0) {
        Write-Host "FAILED: $Name (exit code $LASTEXITCODE)"
        return $false
    }
    Write-Host "PASSED: $Name"
    return $true
}

$originalTactics = $env:PUNCT_EXHAUSTIVE_TACTICS
Push-Location $PSScriptRoot
try {
    foreach ($command in @("node", "cargo")) {
        if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
            throw "Required command '$command' was not found. See README.md for prerequisites."
        }
    }

    $manifest = "prototypes\rust-forcing\Cargo.toml"
    $targetDir = "prototypes\rust-forcing\target"
    $buildFailed = $false
    $sources = @(
        Get-ChildItem -File -Filter "*.js"
        Get-ChildItem "computer-players", "tests" -File -Filter "*.js" -Recurse
        Get-ChildItem "prototypes\rust-forcing" -File -Filter "*.js"
    )
    foreach ($source in $sources) {
        & node --check $source.FullName
        if ($LASTEXITCODE -ne 0) {
            Write-Host "FAILED: JavaScript syntax check: $($source.FullName)"
            $buildFailed = $true
        }
    }
    if (-not (Invoke-Step "Build native Rust prototype" "cargo" @("build", "--release", "--manifest-path", $manifest, "--target-dir", $targetDir))) {
        $buildFailed = $true
    }
    if (-not (Invoke-Step "Build WebAssembly player" "cargo" @("build", "--release", "--lib", "--target", "wasm32-unknown-unknown", "--manifest-path", $manifest, "--target-dir", $targetDir))) {
        $buildFailed = $true
    }
    if ($buildFailed) {
        throw "Build failed; tests were not run."
    }

    Copy-Item "prototypes\rust-forcing\target\wasm32-unknown-unknown\release\punct_player.wasm" "prototypes\rust-forcing\punct_player.wasm" -Force

    $env:PUNCT_EXHAUSTIVE_TACTICS = "1"
    $failures = @()
    $tests = @(Get-ChildItem "tests" -File -Filter "*.test.js" -Recurse | ForEach-Object { $_.FullName })
    if ($tests.Count -eq 0) {
        throw "No JavaScript test files were found."
    }
    if (-not (Invoke-Step "JavaScript tests (including exhaustive tactics)" "node" (@("--test") + $tests))) {
        $failures += "JavaScript tests"
    }
    if (-not (Invoke-Step "Rust tests" "cargo" @("test", "--manifest-path", $manifest, "--target-dir", $targetDir))) {
        $failures += "Rust tests"
    }
    foreach ($verification in @("verify.js", "verify-player.js", "verify-tactical.js")) {
        if (-not (Invoke-Step $verification "node" @("prototypes\rust-forcing\$verification"))) {
            $failures += $verification
        }
    }
    if ($failures.Count -gt 0) {
        throw ("Test failures: " + ($failures -join ", ") + ". See output above for details.")
    }
    Write-Host "`nBuild and all tests passed."
} catch {
    Write-Host "`nERROR: $($_.Exception.Message)"
    exit 1
} finally {
    $env:PUNCT_EXHAUSTIVE_TACTICS = $originalTactics
    Pop-Location
}
