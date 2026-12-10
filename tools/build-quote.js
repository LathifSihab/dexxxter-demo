// Builds the four "AI quotation from chat" workflows from n8n-quote-from-chat.md.
// usage: node tools/build-quote.js <projectDir>
// deploy-server.js (mode "quote") fills in STORE_PATH and the adapter's workflow id.
const fs = require('fs');
const path = require('path');
const dir = process.argv[2] || '.';
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r/g, '');
const fence = (s, lang) => [...s.matchAll(new RegExp('^```' + lang + '\\n([\\s\\S]*?)^```$', 'gm'))].map((m) => m[1].replace(/\n$/, ''));

// ---------- settings ----------
const MODEL = 'claude-sonnet-5-5';
// Server-side refusal fallback (header anthropic-beta: server-side-fallback-2026-07-01). Set false if the DRP proxy rejects it.
const FALLBACKS = true;
const ALLOWED_ORIGINS = process.env.QUOTE_ALLOWED_ORIGINS || [
  'https://tax-simulation-demo.netlify.app',
  'http://localhost:8080', 'http://127.0.0.1:8080',
  'http://localhost:5500', 'http://127.0.0.1:5500',
  'http://localhost:3000', 'http://127.0.0.1:3000',
].join(',');
const ANTHROPIC = { httpHeaderAuth: { id: 'qT8hazYGXLeUSEb8', name: 'Anthropic – DRP' } };
const STORE_PATH = 'STORE_PATH';
const ADAPTER_ID = 'DEXXTER_ADAPTER_ID';

// ---------- sources ----------
const doc = read('n8n-quote-from-chat.md');
const shared = {};
const codeOf = {};
for (const block of fence(doc, 'javascript')) {
  const first = block.split('\n')[0];
  const s = first.match(/^\/\/ Shared: ([\w-]+)/);
  const c = first.match(/^\/\/ Code node "([^"]+)"/);
  if (s) shared[s[1]] = block;
  else if (c) codeOf[c[1]] = block;
  else throw new Error('code block without a "// Code node" or "// Shared:" first line: ' + first);
}
const [chatSystem, matchSystem] = fence(doc, 'text');
if (!chatSystem || !matchSystem) throw new Error('expected two ```text prompts in n8n-quote-from-chat.md');
const config = read('dashboard/config.js');
const DEMO_KEY = config.match(/const DEMO_KEY\s*=\s*'([^']+)'/)?.[1];
if (!DEMO_KEY) throw new Error('DEMO_KEY not found in dashboard/config.js');
const catalog = JSON.parse(read('data/sales-items.json'));

// jsCode = constants + shared blocks + the node's own block
const assemble = (name, sharedNames = [], consts = {}) => {
  if (!codeOf[name]) throw new Error('no code block for node ' + name);
  const lines = Object.entries(consts).map(([k, v]) => `const ${k} = ${JSON.stringify(v)};`);
  const parts = [lines.length ? '// Added by tools/build-quote.js\n' + lines.join('\n') : '', ...sharedNames.map((s) => {
    if (!shared[s]) throw new Error('no shared block ' + s);
    return shared[s];
  }), codeOf[name]];
  return parts.filter(Boolean).join('\n\n');
};

// ---------- node helpers (same shapes as build-server.js) ----------
let n = 0;
const uuid = () => `0d3c7a10-0000-4000-9000-${String(++n).padStart(12, '0')}`;
const node = (name, type, typeVersion, position, parameters, extra = {}) => ({ id: uuid(), name, type, typeVersion, position, parameters, ...extra });
const code = (name, pos, sharedNames, consts, extra) => node(name, 'n8n-nodes-base.code', 2, pos, { jsCode: assemble(name, sharedNames, consts) }, extra);
const inline = (name, pos, jsCode) => node(name, 'n8n-nodes-base.code', 2, pos, { jsCode });
const link = (pairs) => {
  const c = {};
  for (const [from, to, out = 0] of pairs) {
    c[from] ??= { main: [] };
    while (c[from].main.length <= out) c[from].main.push([]);
    c[from].main[out].push({ node: to, type: 'main', index: 0 });
  }
  return c;
};
const webhook = (name, pos, webhookPath, webhookId) => node(name, 'n8n-nodes-base.webhook', 2.1, pos,
  { httpMethod: 'POST', path: webhookPath, responseMode: 'responseNode', options: { allowedOrigins: ALLOWED_ORIGINS } }, { webhookId });
const respond = (pos) => node('Respond', 'n8n-nodes-base.respondToWebhook', 1.5, pos, { respondWith: 'json', responseBody: '={{ $json }}', options: {} });
const ifNode = (name, pos, leftValue, operator, rightValue) => node(name, 'n8n-nodes-base.if', 2.2, pos, {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: [{ id: uuid(), leftValue, rightValue, operator }], combinator: 'and' },
  looseTypeValidation: true, options: {} });
const inputOk = (pos) => ifNode('Input ok?', pos, '={{ $json.error }}', { type: 'string', operation: 'empty', singleValue: true }, '');
const loadSettings = (pos) => node('Load settings', 'n8n-nodes-base.dataTable', 1.1, pos, {
  operation: 'get', dataTableId: { __rl: true, value: 'v3tY8gOXW96h25Rb', mode: 'list', cachedResultName: 'DRP settings' }, limit: 1,
}, { alwaysOutputData: true, executeOnce: true });
const CLAUDE_URL = String.raw`={{ ($('Load settings').first().json.anthropicBaseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '') }}/messages`;
const claudeHeaders = [{ name: 'anthropic-version', value: '2023-06-01' }, ...(FALLBACKS ? [{ name: 'anthropic-beta', value: 'server-side-fallback-2026-07-01' }] : [])];
// onError: a Claude failure becomes a clear answer for the page (chat: retry; draft: open lines), never a hanging request
const claudeCall = (name, pos, timeout) => node(name, 'n8n-nodes-base.httpRequest', 4.2, pos, {
  method: 'POST', url: CLAUDE_URL, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
  sendHeaders: true, headerParameters: { parameters: claudeHeaders },
  sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.request) }}', options: { timeout } },
{ credentials: ANTHROPIC, onError: 'continueRegularOutput', retryOnFail: true, maxTries: 2 });
const dexxter = (name, pos) => node(name, 'n8n-nodes-base.executeWorkflow', 1.1, pos,
  { source: 'database', workflowId: { __rl: true, value: ADAPTER_ID, mode: 'id' }, options: {} });

const consts = (system) => ({ MODEL, FALLBACKS, SYSTEM: system });
const settings = { executionOrder: 'v1' };

// ---------- Quote chat ----------
const chat = {
  name: 'Quote chat',
  nodes: [
    webhook('Chat request', [0, 0], 'quote-chat', '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f6081'),
    code('Check chat input', [220, 0], ['common', 'guard'], { DEMO_KEY }),
    inputOk([440, 0]),
    loadSettings([660, -100]),
    code('Build chat request', [880, -100], ['common', 'claude-request'], consts(chatSystem)),
    claudeCall('Ask Claude', [1100, -100], 60000),
    code('Check reply', [1320, -100], ['common']),
    respond([1540, 0]),
  ],
  connections: link([['Chat request', 'Check chat input'], ['Check chat input', 'Input ok?'],
    ['Input ok?', 'Load settings', 0], ['Input ok?', 'Respond', 1], ['Load settings', 'Build chat request'],
    ['Build chat request', 'Ask Claude'], ['Ask Claude', 'Check reply'], ['Check reply', 'Respond']]),
  settings,
};

// ---------- Quote draft ----------
const draft = {
  name: 'Quote draft',
  nodes: [
    webhook('Draft request', [0, 0], 'quote-draft', '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f6082'),
    code('Check draft input', [220, 0], ['common', 'guard'], { DEMO_KEY }),
    inputOk([440, 0]),
    inline('Ask for sales items', [660, -100], codeOf['Ask for sales items']),
    dexxter('Dexxter: list sales items', [880, -100]),
    loadSettings([1100, -100]),
    code('Build match request', [1320, -100], ['common', 'claude-request'], consts(matchSystem)),
    claudeCall('Match catalog items', [1540, -100], 90000),
    code('Price and validate', [1760, -100], ['common', 'quote-lib']),
    dexxter('Dexxter: create contact', [1980, -100]),
    inline('Quote request', [2200, -100], codeOf['Quote request']),
    dexxter('Dexxter: create draft quote', [2420, -100]),
    inline('Draft response', [2640, -100], codeOf['Draft response']),
    respond([2860, 0]),
  ],
  connections: link([['Draft request', 'Check draft input'], ['Check draft input', 'Input ok?'],
    ['Input ok?', 'Ask for sales items', 0], ['Input ok?', 'Respond', 1],
    ['Ask for sales items', 'Dexxter: list sales items'], ['Dexxter: list sales items', 'Load settings'],
    ['Load settings', 'Build match request'], ['Build match request', 'Match catalog items'],
    ['Match catalog items', 'Price and validate'], ['Price and validate', 'Dexxter: create contact'],
    ['Dexxter: create contact', 'Quote request'], ['Quote request', 'Dexxter: create draft quote'],
    ['Dexxter: create draft quote', 'Draft response'], ['Draft response', 'Respond']]),
  settings,
};

// ---------- Quote action ----------
const action = {
  name: 'Quote action',
  nodes: [
    webhook('Action request', [0, 0], 'quote-action', '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f6083'),
    code('Check action input', [220, 0], ['common', 'guard'], { DEMO_KEY }),
    inputOk([440, 0]),
    inline('Ask for sales items', [660, -100], codeOf['Ask for sales items']),
    dexxter('Dexxter: list sales items', [880, -100]),
    inline('Ask for quote', [1100, -100], codeOf['Ask for quote']),
    dexxter('Dexxter: get quote', [1320, -100]),
    code('Apply action', [1540, -100], ['common', 'quote-lib']),
    ifNode('Action allowed?', [1760, -100], '={{ $json.ok }}', { type: 'boolean', operation: 'true', singleValue: true }, ''),
    dexxter('Dexxter: save', [1980, -200]),
    inline('Action response', [2200, -200], codeOf['Action response']),
    respond([2420, 0]),
  ],
  connections: link([['Action request', 'Check action input'], ['Check action input', 'Input ok?'],
    ['Input ok?', 'Ask for sales items', 0], ['Input ok?', 'Respond', 1],
    ['Ask for sales items', 'Dexxter: list sales items'], ['Dexxter: list sales items', 'Ask for quote'],
    ['Ask for quote', 'Dexxter: get quote'], ['Dexxter: get quote', 'Apply action'], ['Apply action', 'Action allowed?'],
    ['Action allowed?', 'Dexxter: save', 0], ['Action allowed?', 'Respond', 1],
    ['Dexxter: save', 'Action response'], ['Action response', 'Respond']]),
  settings,
};

// ---------- Dexxter adapter (mock) ----------
const adapter = {
  name: 'Dexxter adapter (mock)',
  nodes: [
    node('Called by workflow', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, [0, 0], { inputSource: 'passthrough' }),
    node('Read store', 'n8n-nodes-base.readWriteFile', 1.1, [220, 0], { operation: 'read', fileSelector: STORE_PATH, options: {} },
      { onError: 'continueRegularOutput', alwaysOutputData: true }),
    node('Extract store', 'n8n-nodes-base.extractFromFile', 1.1, [440, 0], { operation: 'fromJson', binaryPropertyName: 'data', destinationKey: 'data', options: {} },
      { onError: 'continueRegularOutput', alwaysOutputData: true }),
    code('Run operation', [660, 0], [], { SEED_CATALOG: catalog }),
    inline('Store only', [880, 0], "return [{ json: $('Run operation').first().json.store }];"),
    node('To JSON file', 'n8n-nodes-base.convertToFile', 1.1, [1100, 0], { operation: 'toJson', mode: 'each', options: { format: true, fileName: 'dexxter-mock.json' } }),
    node('Save store', 'n8n-nodes-base.readWriteFile', 1.1, [1320, 0], { operation: 'write', fileName: STORE_PATH, dataPropertyName: 'data', options: {} }),
    inline('Result', [1540, 0], codeOf['Result']),
  ],
  connections: link([['Called by workflow', 'Read store'], ['Read store', 'Extract store'], ['Extract store', 'Run operation'],
    ['Run operation', 'Store only'], ['Store only', 'To JSON file'], ['To JSON file', 'Save store'], ['Save store', 'Result']]),
  settings,
};

// ---------- write and sanity-check ----------
const out = path.join(dir, 'workflows');
fs.mkdirSync(out, { recursive: true });
const files = { 'quote-chat.json': chat, 'quote-draft.json': draft, 'quote-action.json': action, 'dexxter-adapter.json': adapter };
for (const [file, wf] of Object.entries(files)) {
  const names = new Set(wf.nodes.map((x) => x.name));
  for (const [from, c] of Object.entries(wf.connections)) for (const outs of c.main) for (const t of outs) {
    if (!names.has(from) || !names.has(t.node)) throw new Error(`${file}: connection ${from} -> ${t.node} names a missing node`);
  }
  for (const x of wf.nodes) {
    if (x.type !== 'n8n-nodes-base.code') continue;
    // Code nodes run as an async function body with these globals
    new Function('$', '$input', '$json', '$execution', '$getWorkflowStaticData', `return (async () => {\n${x.parameters.jsCode}\n})();`);
    for (const ref of x.parameters.jsCode.matchAll(/\$\('([^']+)'\)/g)) {
      if (!names.has(ref[1])) throw new Error(`${file}: Code node "${x.name}" reads missing node "${ref[1]}"`);
    }
  }
  fs.writeFileSync(path.join(out, file), JSON.stringify(wf, null, 2));
}
console.log('built ' + Object.keys(files).join(', ') + '; all Code nodes parse and all node references exist');
