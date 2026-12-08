// Deploys the demo to a remote n8n through its public API.
// usage: node tools/deploy-server.js <projectDir> <envFile with N8N_API_KEY> <n8nBaseUrl> discover|deploy|reset
//   deploy: writes tax-rules.json (2026.0) on the server, uploads the three workflows, activates the main one and the dashboard rule check
//   reset:  only writes tax-rules.json (2026.0) on the server, for a rehearsal
const fs = require('fs');
const path = require('path');
const [dir, keyFile, BASE, mode] = process.argv.slice(2);
const keyText = fs.readFileSync(keyFile, 'utf8');
const KEY = (keyText.match(/^\s*N8N_API_KEY\s*=\s*["']?([^"'\r\n]+)/m)?.[1] ?? keyText).trim();
const H = { 'X-N8N-API-KEY': KEY, 'ngrok-skip-browser-warning': 'true', 'Content-Type': 'application/json', Accept: 'application/json' };

async function api(method, p, body) {
  const res = await fetch(BASE + '/api/v1' + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}
async function allWorkflows() {
  const out = []; let cursor;
  do { const r = await api('GET', '/workflows?limit=100' + (cursor ? '&cursor=' + cursor : '')); out.push(...r.data); cursor = r.nextCursor; } while (cursor);
  return out;
}

async function discover() {
  const wfs = await allWorkflows();
  const creds = {};
  for (const w of wfs) for (const n of w.nodes || []) for (const [type, c] of Object.entries(n.credentials || {})) {
    const k = `${type}|${c.id}|${c.name}`; (creds[k] ??= new Set()).add(w.name);
  }
  console.log(`Workflows on server: ${wfs.length}`);
  wfs.forEach((w) => console.log(`  WF ${w.id} active=${w.active} ${JSON.stringify(w.name)}`));
  for (const [k, used] of Object.entries(creds)) if (/anthropic|gmail/i.test(k)) console.log(`  CRED ${k}  (used in ${[...used].slice(0, 3).join(', ')})`);
}

function setupWorkflow(rulesText) {
  const code = String.raw`// One-off: find the allowed folder from n8n's own error message, then write the starting rules there.
const strings = [];
const walk = (o) => { if (typeof o === 'string') strings.push(o); else if (o && typeof o === 'object') Object.values(o).forEach(walk); };
walk($input.first().json);
const hit = strings.find((s) => s.includes('Allowed paths: '));
// n8n only says 'not allowed' here, so fall back to the default folder of the user running n8n.
const folder = hit ? hit.split('Allowed paths: ')[1].split(',')[0].trim() : ['C:', 'Users', 'USER', '.n8n-files'].join(String.fromCharCode(92));
const BS = String.fromCharCode(92);
const sep = folder.includes(BS) ? BS : '/';
return [{ json: { ok: true, resumeBase: $execution.resumeUrl, folder, path: folder + sep + 'tax-rules.json', content: ${JSON.stringify(rulesText)} } }];`;
  const n = (name, type, typeVersion, position, parameters, extra = {}) => ({ id: 'setup-' + name.replace(/\W/g, ''), name, type, typeVersion, position, parameters, ...extra });
  return {
    name: 'DX setup (temporary)',
    nodes: [
      n('Webhook', 'n8n-nodes-base.webhook', 2.1, [0, 0], { httpMethod: 'GET', path: 'dx-tax-setup-7f3a', responseMode: 'responseNode', options: {} }, { webhookId: '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f60ff' }),
      n('Probe', 'n8n-nodes-base.readWriteFile', 1.1, [200, 0], { operation: 'read', fileSelector: 'C:/Windows/win.ini', options: {} }, { onError: 'continueRegularOutput', alwaysOutputData: true }),
      n('Rules file', 'n8n-nodes-base.code', 2, [400, 0], { jsCode: code }),
      n('To file', 'n8n-nodes-base.convertToFile', 1.1, [600, 0], { operation: 'toText', sourceProperty: 'content', options: { fileName: 'tax-rules.json' } }),
      n('Write', 'n8n-nodes-base.readWriteFile', 1.1, [800, 0], { operation: 'write', fileName: "={{ $('Rules file').first().json.path }}", dataPropertyName: 'data', options: {} }, { onError: 'continueRegularOutput' }),
      n('Respond', 'n8n-nodes-base.respondToWebhook', 1.5, [1000, 0], { respondWith: 'json', responseBody: "={{ { ok: $('Rules file').first().json.ok, path: $('Rules file').first().json.path, resumeBase: $('Rules file').first().json.resumeBase, probe: $('Rules file').first().json.probe, writeError: $json.error } }}", options: {} }),
    ],
    connections: Object.fromEntries([['Webhook', 'Probe'], ['Probe', 'Rules file'], ['Rules file', 'To file'], ['To file', 'Write'], ['Write', 'Respond']]
      .map(([a, b]) => [a, { main: [[{ node: b, type: 'main', index: 0 }]] }])),
    settings: { executionOrder: 'v1' },
  };
}

async function upsert(existing, wf) {
  const body = { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: { executionOrder: 'v1' } };
  const found = existing.find((w) => w.name === wf.name);
  return found ? api('PUT', '/workflows/' + found.id, body) : api('POST', '/workflows', body);
}

async function deploy() {
  let existing = await allWorkflows();

  // 1. setup: write starting rules on the server
  const rulesText = fs.readFileSync(path.join(dir, 'tax-rules.json'), 'utf8');
  const setup = await upsert(existing, setupWorkflow(rulesText));
  await api('POST', `/workflows/${setup.id}/activate`);
  await new Promise((r) => setTimeout(r, 1500));
  const res = await fetch(BASE + '/webhook/dx-tax-setup-7f3a', { headers: { 'ngrok-skip-browser-warning': 'true' } });
  const setupOut = await res.text();
  if (!res.ok || /Error in workflow/.test(setupOut)) {
    await new Promise((r) => setTimeout(r, 1500));
    const ex = await api('GET', `/executions?workflowId=${setup.id}&includeData=true&limit=1`).catch((e) => ({ data: [], e: e.message }));
    const run = ex.data?.[0]?.data?.resultData;
    console.log('Setup execution error:', JSON.stringify(run?.error ?? ex.e ?? ex).slice(0, 800));
    for (const [nodeName, runs] of Object.entries(run?.runData || {})) {
      const r = runs[0]; console.log(' node', nodeName, r.executionStatus || '', r.error ? JSON.stringify(r.error).slice(0, 400) : JSON.stringify(r.data?.main?.[0]?.[0]?.json ?? {}).slice(0, 300));
    }
  }
  await api('POST', `/workflows/${setup.id}/deactivate`).catch(() => {});
  await api('DELETE', `/workflows/${setup.id}`).catch(() => {});
  console.log('Setup:', setupOut.slice(0, 600));
  const s = JSON.parse(setupOut);
  if (!s.ok || s.writeError) throw new Error('setup failed');
  const rulesPath = s.path;
  if (mode === 'reset') { console.log(`Rules reset to version ${JSON.parse(rulesText).version} at ${rulesPath}`); return; }

  // 2. the workflows, with server path and server credentials
  const patch = (wf) => {
    for (const n of wf.nodes) {
      if (n.type === 'n8n-nodes-base.readWriteFile') { if (n.parameters.fileSelector) n.parameters.fileSelector = rulesPath; if (n.parameters.fileName) n.parameters.fileName = rulesPath; }
    }
    return wf;
  };
  existing = await allWorkflows();
  const main = patch(JSON.parse(fs.readFileSync(path.join(dir, 'workflows/tax-simulate-and-explain.json'), 'utf8')));
  const watch = patch(JSON.parse(fs.readFileSync(path.join(dir, 'workflows/tax-rule-watch.json'), 'utf8')));
  const check = patch(JSON.parse(fs.readFileSync(path.join(dir, 'workflows/tax-rule-check.json'), 'utf8')));
  const m = await upsert(existing, main);
  const w = await upsert(existing, watch);
  const c = await upsert(existing, check);
  await api('POST', `/workflows/${m.id}/activate`);
  await api('POST', `/workflows/${c.id}/activate`);
  console.log(`Deployed: "${m.name}" ${m.id} (active), "${w.name}" ${w.id}, "${c.name}" ${c.id} (active); rules at ${rulesPath}`);
}

(mode === 'deploy' || mode === 'reset' ? deploy() : discover()).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
