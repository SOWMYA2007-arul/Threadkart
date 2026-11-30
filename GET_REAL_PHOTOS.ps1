$ErrorActionPreference = 'Stop'
$ProjectRoot = $PSScriptRoot
Set-Location $ProjectRoot

Write-Host "ThreadKart - download real catalogue photographs" -ForegroundColor Cyan
Write-Host "This uses the project's built-in Openverse downloader (commercial-use and modification licences only)."
Write-Host "It attempts all 595 image slots in the sample catalogue; some searches may not return a usable match."

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js is not installed. Install Node.js 22 LTS, reopen PowerShell, and run this script again."
}
if (-not (Test-Path (Join-Path $ProjectRoot 'node_modules'))) {
    Write-Host "Installing project dependencies..." -ForegroundColor Yellow
    npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
}

Write-Host "Downloading real photos. Keep this window open; it may take a while..." -ForegroundColor Yellow
npm run photos:fetch
if ($LASTEXITCODE -ne 0) { throw "Photo download did not complete. Check the error above and retry." }

$creditsPath = Join-Path $ProjectRoot 'database\seeds\photos\CREDITS.json'
if (-not (Test-Path $creditsPath)) { throw "CREDITS.json was not created. No downloaded photo set was verified." }
$credits = Get-Content $creditsPath -Raw | ConvertFrom-Json
$count = @($credits.PSObject.Properties).Count
Write-Host "Downloaded/credited unique photos: $count" -ForegroundColor Green

if ($count -lt 500) {
    Write-Warning "Fewer than 500 usable photos were found. Run this script again later to fill missing images, or configure a free PEXELS_API_KEY in .env for broader fashion-photo results."
}

if (Test-Path (Join-Path $ProjectRoot '.env')) {
    $answer = Read-Host "Have you started PostgreSQL and confirmed this folder's .env points to the correct ThreadKart database? Type YES to update the sample catalogue now"
    if ($answer -ceq 'YES') {
        npm run db:seed
        if ($LASTEXITCODE -ne 0) { throw "Photo files were downloaded, but db:seed failed. Fix the database connection and run 'npm run db:seed' from this folder." }
        Write-Host "The sample catalogue has been updated to use the downloaded photos." -ForegroundColor Green
    } else {
        Write-Host "Photos are ready in database\seeds\photos. After configuring the database, run: npm run db:seed" -ForegroundColor Yellow
    }
} else {
    Write-Host "No .env file found. Photos are ready; configure .env and run 'npm run db:seed' from this folder when your database is running." -ForegroundColor Yellow
}
