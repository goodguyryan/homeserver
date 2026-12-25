param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string] $MergedSha,
    [Parameter(Mandatory)][string] $Preflight,
    [string] $IdentityFile
)
# Run after checking the rollout and paused UI. This never enables admissions.
$ErrorActionPreference = 'Stop'
$report = Get-Content -Raw -LiteralPath $Preflight
if ($report -notmatch '^Admin host k8-cp1, context kubernetes-admin@kubernetes\s' -or
    $report -notmatch '(?m)^Read-only preflight finished\r?$' -or
    $report -notmatch '(Read-only preflight finished|Managed inventory complete\. No inference or transport attestation\.)\s*$') {
    throw 'Expected a complete preflight from the verified admin host'
}
if ($report -notmatch '(?m)^kube-system\s+([0-9a-f-]{36})\s') { throw 'Missing cluster identity' }
$cluster = [guid]$Matches[1]
if ($report -notmatch '(?m)^([0-9a-f-]{36})\s+pvc-\1\s+Bound\s') { throw 'Missing bound claim identity' }
$claim = [guid]$Matches[1]
if ($report -notmatch "persistentvolumeclaim/opencode-data\s+Bound\s+pvc-$claim\s") { throw 'Claim mismatch' }
$script = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'check-network.sh')).Replace("`r", '')
$options = @('-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ConnectTimeout=10', '-o', 'NumberOfPasswordPrompts=1')
if ($IdentityFile) { $options += @('-o', 'IdentitiesOnly=yes', '-i', $IdentityFile) }
$file = Join-Path $PSScriptRoot ('../managed/out/network-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.txt')
# One interactive SSH login. Each subshell has its own cleanup handler.
$commands = foreach ($node in 'k8-worker1', 'k8-worker2') {
    "( set -- kubernetes-admin@kubernetes $cluster $node $MergedSha $claim"
    $script
    ')'
}
@('set -e') + $commands | ssh.exe @options user@k8-cp1 "tr -d '\r' | sh -s" | Tee-Object -FilePath $file
if ($LASTEXITCODE -ne 0) { throw "Network check failed. Leave admissions paused. Inspect $file" }
Write-Host "Review evidence in $file before proceeding."
