// Builds the server versions of both workflows (HTTP-based Claude + Resend approval), from the markdown docs.
// usage: node tools/build-server.js <projectDir> <rulesPathPlaceholder> <approverEmail>   (deploy-server.js fills in the real rules path)
const fs = require('fs');
const path = require('path');
const [dir, rulesPath, approver] = process.argv.slice(2);
if (!approver) throw new Error('usage: build-server.js <dir> <rulesPath> <approverEmail>');
const md = (f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r/g, '');
const fence = (s, lang) => [...s.matchAll(new RegExp('^```' + lang + '\\n([\\s\\S]*?)^```$', 'gm'))].map((m) => m[1].replace(/\n$/, ''));

const mainMd = md('n8n-calculate-and-explain.md');
const watchMd = md('n8n-rule-watch.md');
const [calcCode, checkCodeDoc] = fence(mainMd, 'javascript');
const [mainSystem] = fence(mainMd, 'text');
const [sourceCode, validateCodeDoc, newRulesCode, rememberCode, checkProposalCode, appliedCode] = fence(watchMd, 'javascript');
const [watchSystem] = fence(watchMd, 'text');

// The docs read Claude's answer from `text` (LLM Chain). Over HTTP it is in content[].text.
const TEXT = "($input.first().json.content || []).map((c) => c.text || '').join('')";
const swap = (code, from) => { if (!code.includes(from)) throw new Error('pattern not found: ' + from); return code.replace(from, TEXT + " || ''"); };
const checkCode = swap(checkCodeDoc, "$input.first().json.text || ''");
const validateCode = swap(validateCodeDoc, "$input.first().json.text || ''");

const MODEL = 'claude-sonnet-5-5';
const ANTHROPIC = { httpHeaderAuth: { id: 'qT8hazYGXLeUSEb8', name: 'Anthropic – DRP' } };
const RESEND = { httpHeaderAuth: { id: 'EnVWZO41HEVPBysM', name: 'Resend – DRP' } };

let n = 0;
const uuid = () => `0d3c7a10-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const node = (name, type, typeVersion, position, parameters, extra = {}) => ({ id: uuid(), name, type, typeVersion, position, parameters, ...extra });
const code = (name, pos, jsCode, extra) => node(name, 'n8n-nodes-base.code', 2, pos, { jsCode }, extra);
const link = (pairs, extra = {}) => {
  const c = {};
  for (const [from, to, out = 0] of pairs) {
    c[from] ??= { main: [] };
    while (c[from].main.length <= out) c[from].main.push([]);
    c[from].main[out].push({ node: to, type: 'main', index: 0 });
  }
  return { ...c, ...extra };
};
const readRules = (pos, name = 'Read rules') => node(name, 'n8n-nodes-base.readWriteFile', 1.1, pos, { operation: 'read', fileSelector: rulesPath, options: {} });
const extractRules = (pos, name = 'Extract rules') => node(name, 'n8n-nodes-base.extractFromFile', 1.1, pos, { operation: 'fromJson', binaryPropertyName: 'data', destinationKey: 'data', options: {} });
const webhook = (name, pos, webhookPath, webhookId) => node(name, 'n8n-nodes-base.webhook', 2.1, pos,
  { httpMethod: 'POST', path: webhookPath, responseMode: 'responseNode', options: { allowedOrigins: '*' } }, { webhookId });
const respond = (name, pos) => node(name, 'n8n-nodes-base.respondToWebhook', 1.5, pos, { respondWith: 'json', responseBody: '={{ $json }}', options: {} });
const toJsonFile = (pos) => node('To JSON file', 'n8n-nodes-base.convertToFile', 1.1, pos,
  { operation: 'toJson', mode: 'each', options: { format: true, fileName: 'tax-rules.json' } });
const saveRules = (pos) => node('Save rules', 'n8n-nodes-base.readWriteFile', 1.1, pos,
  { operation: 'write', fileName: rulesPath, dataPropertyName: 'data', options: {} });
const ifNode = (name, pos, leftValue, operator, rightValue) => node(name, 'n8n-nodes-base.if', 2.2, pos, {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: [{ id: uuid(), leftValue, rightValue, operator }], combinator: 'and' },
  looseTypeValidation: true, options: {} });
const http = (name, pos, url, credentials, extraHeaders, jsonBody, extra = {}) => node(name, 'n8n-nodes-base.httpRequest', 4.2, pos, {
  method: 'POST', url, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
  sendHeaders: extraHeaders.length > 0, headerParameters: { parameters: extraHeaders },
  sendBody: true, specifyBody: 'json', jsonBody, options: { timeout: 90000 } }, { credentials, ...extra });
const CLAUDE_URL = String.raw`={{ ($('Load settings').first().json.anthropicBaseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '') }}/messages`;
const loadSettings = (pos) => node('Load settings', 'n8n-nodes-base.dataTable', 1.1, pos, {
  operation: 'get', dataTableId: { __rl: true, value: 'v3tY8gOXW96h25Rb', mode: 'list', cachedResultName: 'DRP settings' }, limit: 1,
}, { alwaysOutputData: true, executeOnce: true });
const claudeCall = (name, pos, extra) => http(name, pos, CLAUDE_URL, ANTHROPIC,
  [{ name: 'anthropic-version', value: '2023-06-01' }], '={{ JSON.stringify($json.request) }}', extra);
const request = (temperature, system, userExpr) => `return [{ json: { request: {
  model: ${JSON.stringify(MODEL)},
  max_tokens: 1024,
  temperature: ${temperature},
  system: ${JSON.stringify(system)},
  messages: [{ role: 'user', content: ${userExpr} }]
} } }];`;

// ---------- Tax simulate and explain ----------
const buildExplain = `// Same prompt as n8n-calculate-and-explain.md, step 5
const c = $('Calculate').first().json;
const user = [
  'Question: ' + (c.question || 'Explain my estimate.'),
  'Today: ' + $now.toISODate(),
  'Language: ' + c.lang,
  'Status: ' + c.status,
  'Rules version: ' + c.rulesVersion,
  '',
  'Calculation (JSON):',
  JSON.stringify({ result: c.result, steps: c.steps, vat: c.vat, advancePayments: c.advancePayments, warnings: c.warnings })
].join('\\n');
${request(0.2, mainSystem, 'user')}`;

const main = {
  name: 'Tax simulate and explain',
  nodes: [
    webhook('Webhook', [0, 0], 'tax-sim', '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f6071'),
    readRules([220, 0]),
    extractRules([440, 0]),
    code('Calculate', [660, 0], calcCode),
    ifNode('Valid input?', [880, 0], '={{ $json.error }}', { type: 'string', operation: 'empty', singleValue: true }, ''),
    loadSettings([1100, -100]),
    code('Build Claude request', [1320, -100], buildExplain),
    // onError: a Claude failure must not hide the numbers (demo-script fallback)
    claudeCall('Explain', [1540, -100], { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 2 }),
    code('Check numbers', [1760, -100], checkCode),
    respond('Respond', [1980, 0]),
  ],
  connections: link([['Webhook', 'Read rules'], ['Read rules', 'Extract rules'], ['Extract rules', 'Calculate'], ['Calculate', 'Valid input?'],
    ['Valid input?', 'Load settings', 0], ['Load settings', 'Build Claude request'], ['Valid input?', 'Respond', 1],
    ['Build Claude request', 'Explain'], ['Explain', 'Check numbers'], ['Check numbers', 'Respond']]),
  settings: { executionOrder: 'v1' },
};

// ---------- Tax rule watch ----------
const buildDraft = `// Same prompt as n8n-rule-watch.md, step 5
const loaded = $('Extract rules').first().json;
const src = $('Source text').first().json;
const user = 'Rules file (JSON):\\n' + JSON.stringify(loaded.data ?? loaded) + '\\n\\nSource: ' + src.title + '\\nText:\\n' + src.text;
${request(0, watchSystem, 'user')}`;

const buildEmail = `// Approval email with Approve / Reject links that resume "Wait for approval"
const p = $('Validate proposal').first().json;
const settings = $('Load settings').first().json;
const resume = $execution.resumeUrl;
const sep = resume.includes('?') ? '&' : '?';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const rows = p.changes.map((c) => '<tr><td style="padding:6px 12px 6px 0"><code>' + esc(c.key) + '</code></td><td style="padding:6px 12px 6px 0">' + esc(c.oldValue) + ' &rarr; <b>' + esc(c.newValue) + '</b></td><td style="padding:6px 0;color:#555"><i>&ldquo;' + esc(c.quote) + '&rdquo;</i></td></tr>').join('');
const html = '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;max-width:640px">'
  + '<p>The tax rule watch found a change in: <b>' + esc($('Source text').first().json.title) + '</b></p>'
  + '<table style="border-collapse:collapse">' + rows + '</table>'
  + '<p>Source: <a href="' + esc($('Source text').first().json.url) + '">' + esc($('Source text').first().json.url) + '</a></p>'
  + '<p>Approving publishes rules version <b>' + esc(p.newRules.version) + '</b>. The calculator uses it on the next request.</p>'
  + '<p style="margin-top:18px"><a href="' + resume + sep + 'approve=1" style="background:#1a7f37;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Approve</a>'
  + ' &nbsp; <a href="' + resume + sep + 'approve=0">Reject</a></p></div>';
return [{ json: {
  from: settings.mailFrom,
  to: ${JSON.stringify(approver)},
  subject: 'Tax rule change: approve?',
  html,
  text: p.approvalText
} }];`;

const watch = {
  name: 'Tax rule watch',
  nodes: [
    node('Simulate rule change', 'n8n-nodes-base.manualTrigger', 1, [0, 0], {}),
    code('Source text', [220, 0], sourceCode),
    readRules([440, 0]),
    extractRules([660, 0]),
    loadSettings([880, 200]),
    code('Build Claude request', [880, 0], buildDraft),
    claudeCall('Draft the change', [1100, 0]),
    code('Validate proposal', [1320, 0], validateCode),
    ifNode('Anything to approve?', [1540, 0], '={{ $json.changes.length }}', { type: 'number', operation: 'gt' }, 0),
    code('Build approval email', [1980, -100], buildEmail),
    http('Ask the accountant', [2200, -100], 'https://api.resend.com/emails', RESEND, [],
      '={{ JSON.stringify({ from: $json.from, to: [$json.to], subject: $json.subject, html: $json.html, text: $json.text }) }}'),
    node('Wait for approval', 'n8n-nodes-base.wait', 1.1, [2420, -100], {
      resume: 'webhook', limitWaitTime: true, resumeAmount: 7, resumeUnit: 'days',
      options: { responseData: 'Thank you, your answer was recorded. You can close this tab.' },
    }, { webhookId: '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f6072' }),
    ifNode('Approved?', [2640, -100], '={{ $json.query.approve }}', { type: 'string', operation: 'equals' }, '1'),
    code('New rules only', [2860, -200], newRulesCode),
    toJsonFile([3080, -200]),
    saveRules([3300, -200]),
  ],
  connections: link([['Simulate rule change', 'Source text'], ['Source text', 'Read rules'], ['Read rules', 'Extract rules'],
    ['Extract rules', 'Load settings'], ['Load settings', 'Build Claude request'], ['Build Claude request', 'Draft the change'], ['Draft the change', 'Validate proposal'],
    ['Validate proposal', 'Anything to approve?'], ['Anything to approve?', 'Build approval email', 0],
    ['Build approval email', 'Ask the accountant'], ['Ask the accountant', 'Wait for approval'], ['Wait for approval', 'Approved?'],
    ['Approved?', 'New rules only', 0], ['New rules only', 'To JSON file'], ['To JSON file', 'Save rules']]),
  settings: { executionOrder: 'v1' },
};

// ---------- Tax rule check (dashboard button) ----------
// Same steps 2-6 as the watch; the dashboard asks the question instead of the email. See n8n-rule-watch.md.
const check = {
  name: 'Tax rule check (dashboard)',
  nodes: [
    webhook('Check request', [0, 0], 'tax-rule-check', '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f6073'),
    code('Source text', [220, 0], sourceCode),
    readRules([440, 0]),
    extractRules([660, 0]),
    loadSettings([880, 200]),
    code('Build Claude request', [880, 0], buildDraft),
    // onError: a Claude failure becomes an error message on the screen, not a hanging request
    claudeCall('Draft the change', [1100, 0], { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 2 }),
    code('Validate proposal', [1320, 0], validateCode),
    code('Remember proposal', [1540, 0], rememberCode),
    respond('Respond with proposal', [1760, 0]),

    webhook('Apply request', [0, 400], 'tax-rule-apply', '7a1d2c3e-5b6f-4a70-9e81-2c3d4e5f6074'),
    readRules([220, 400], 'Read current rules'),
    extractRules([440, 400], 'Extract current rules'),
    code('Check proposal', [660, 400], checkProposalCode),
    ifNode('Safe to apply?', [880, 400], '={{ $json.ok }}', { type: 'boolean', operation: 'true', singleValue: true }, ''),
    code('Rules to save', [1100, 300], "return [{ json: $('Check proposal').first().json.newRules }];"),
    toJsonFile([1320, 300]),
    saveRules([1540, 300]),
    code('Applied', [1760, 300], appliedCode),
    respond('Respond with result', [1980, 400]),
  ],
  connections: link([['Check request', 'Source text'], ['Source text', 'Read rules'], ['Read rules', 'Extract rules'],
    ['Extract rules', 'Load settings'], ['Load settings', 'Build Claude request'], ['Build Claude request', 'Draft the change'],
    ['Draft the change', 'Validate proposal'], ['Validate proposal', 'Remember proposal'], ['Remember proposal', 'Respond with proposal'],
    ['Apply request', 'Read current rules'], ['Read current rules', 'Extract current rules'], ['Extract current rules', 'Check proposal'],
    ['Check proposal', 'Safe to apply?'], ['Safe to apply?', 'Rules to save', 0], ['Safe to apply?', 'Respond with result', 1],
    ['Rules to save', 'To JSON file'], ['To JSON file', 'Save rules'], ['Save rules', 'Applied'], ['Applied', 'Respond with result']]),
  settings: { executionOrder: 'v1' },
};

const out = path.join(dir, 'workflows');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'tax-simulate-and-explain.json'), JSON.stringify(main, null, 2));
fs.writeFileSync(path.join(out, 'tax-rule-watch.json'), JSON.stringify(watch, null, 2));
fs.writeFileSync(path.join(out, 'tax-rule-check.json'), JSON.stringify(check, null, 2));
for (const [k, v] of Object.entries({ checkCode, validateCode, buildExplain, buildDraft, buildEmail, rememberCode, checkProposalCode, appliedCode })) new Function('$', '$input', '$json', '$execution', v);
console.log('built; all Code nodes parse');
