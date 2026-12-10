// Shared by both pages. Keep the n8n URL in this one line (ngrok URLs change on restart).
const N8N_URL = 'https://never-pug-motivate.ngrok-free.dev';

// Sent as the X-Demo-Key header by the quote page. Not a secret: it only stops casual calls to the webhooks.
// tools/build-quote.js reads it from here, so rebuild and redeploy the quote workflows after changing it.
const DEMO_KEY = 'dexxter-quote-demo-2026';
