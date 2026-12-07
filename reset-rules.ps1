# Resets the rules file on the n8n server to version 2026.0 (tax-free sum 11,180) before a rehearsal.
# Needs N8N_API_KEY in .env. Writes C:\Users\USER\.n8n-files\tax-rules.json on the server.
$n8n = 'https://never-pug-motivate.ngrok-free.dev'
node (Join-Path $PSScriptRoot 'tools\deploy-server.js') $PSScriptRoot (Join-Path $PSScriptRoot '.env') $n8n reset
