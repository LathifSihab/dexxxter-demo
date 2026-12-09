# n8n workflow: Tax rule watch

When a tax rule changes, n8n finds it, Claude drafts the update with a quote from the source, the accountant approves with one click, and `tax-rules.json` is updated. The calculator picks up the new file on the next request. Nobody edits code.

Build the **demo version** first; it cannot fail on stage. The **real version** only swaps the first two nodes.

## Demo version: nodes at a glance

| # | Node | Type | Job |
| --- | --- | --- | --- |
| 1 | Simulate rule change | Manual Trigger | Starts the demo |
| 2 | Source text | Code | A fixed excerpt about the July 2026 reform |
| 3 | Read rules | Read/Write Files from Disk (Read) | Same file as the main workflow |
| 4 | Extract rules | Extract from File (From JSON) | Turns it into JSON |
| 5 | Draft the change | Basic LLM Chain + Anthropic Chat Model | Claude proposes changed values with quotes |
| 6 | Validate proposal | Code | Keeps only allowed, quoted, real changes |
| 7 | Anything to approve? | If | `{{ $json.changes.length }}` is larger than 0 |
| 8 | Ask the accountant | Gmail or Slack, "Send and Wait for Response" | Approve or Reject buttons |
| 9 | Approved? | If | Approve clicked |
| 10 | New rules only | Code | Outputs just the new rules object |
| 11 | To JSON file | Convert to File (Convert to JSON) | Mode: Each Item to Separate File |
| 12 | Save rules | Read/Write Files from Disk (Write) | Overwrites `tax-rules.json` |

Order: 1 → 2 → 3 → 4 → 5 → 6 → 7 (true) → 8 → 9 (true) → 10 → 11 → 12.

## 2. Source text (Code node)

```javascript
// Demo stand-in for a page the real watch would download.
// Paraphrased from Forum for the Future's summary of the law of 15 July 2026.
return [{ json: {
  title: 'Wet van 15 juli 2026 houdende hervorming van de personenbelasting (Belgisch Staatsblad, 29 juli 2026)',
  url: 'https://blog.forumforthefuture.be/nl/article/personenbelasting-hervormd-wat-moet-u-hierover-weten/32238',
  text: 'De wet van 15 juli 2026 houdende hervorming van de personenbelasting werd op 29 juli 2026 bekendgemaakt in het Belgisch Staatsblad. Voor inkomstenjaar 2026 wordt de belastingvrije som verhoogd van 11.180 EUR naar 11.550 EUR.'
} }];
```

## 3–4. Read and extract rules

Same settings as nodes 2 and 3 in `n8n-calculate-and-explain.md`.

## 5. Draft the change (Claude)

- Node: Basic LLM Chain with an Anthropic Chat Model, your existing credential, temperature 0

**System message**

```text
You compare a Belgian tax source text with the current rules file of a tax calculator.
Return ONLY JSON in this shape, no other text:
{"changes":[{"key":"<path>","newValue":<number>,"quote":"<exact words from the source that state the new value>"}]}

Rules:
- Only report values that the source text clearly states as new for the same income year as the rules file.
- Allowed keys: incomeTax.taxFreeSum, incomeTax.childSupplements.0 to incomeTax.childSupplements.3 (supplement for 1 to 4 dependent children), incomeTax.childSupplementExtra (per child beyond 4), social.rateLow, social.ceiling1, social.rateHigh, social.ceiling2, social.main.minIncome, social.main.minQuarter, social.starter.maxIncome, social.starter.firstQuarter, social.starter.otherQuarters, social.sideJob.threshold, social.student.threshold, social.student.upper, vat.exemptionThreshold, vat.tolerance.
- Rates are decimals (20.5% = 0.205). Amounts are plain numbers (11.550 EUR = 11550).
- The quote must be copied word for word from the source.
- If nothing changes, return {"changes":[]}.
```

**User message** (expression)

```text
Rules file (JSON):
{{ JSON.stringify($('Extract rules').first().json.data ?? $('Extract rules').first().json) }}

Source: {{ $('Source text').first().json.title }}
Text:
{{ $('Source text').first().json.text }}
```

## 6. Validate proposal (Code node)

Claude proposes; this node decides what can reach the accountant. It drops anything outside the allowed list, anything that is not a number, anything unchanged, and any value that does not appear in the quote.

```javascript
// Code node "Validate proposal" (Mode: Run Once for All Items)
const raw = $input.first().json.text || '';
const loaded = $('Extract rules').first().json;
const rules = loaded.data ?? loaded;
const source = $('Source text').first().json;

// Only these values may change through the watch. A new income year gets a new file once a year.
const ALLOWED = [
  'incomeTax.taxFreeSum',
  'incomeTax.childSupplements.0', 'incomeTax.childSupplements.1', 'incomeTax.childSupplements.2', 'incomeTax.childSupplements.3', 'incomeTax.childSupplementExtra',
  'social.rateLow', 'social.ceiling1', 'social.rateHigh', 'social.ceiling2',
  'social.main.minIncome', 'social.main.minQuarter',
  'social.starter.maxIncome', 'social.starter.firstQuarter', 'social.starter.otherQuarters',
  'social.sideJob.threshold', 'social.student.threshold', 'social.student.upper',
  'vat.exemptionThreshold', 'vat.tolerance'
];

// Claude sometimes writes a sentence before the JSON; parse only the object itself.
let proposal;
try { proposal = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); }
catch (e) { return [{ json: { changes: [], error: 'Claude gaf geen geldige JSON terug', raw } }]; }

const get = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
const setPath = (o, p, v) => { const ks = p.split('.'); let a = o; ks.slice(0, -1).forEach((k) => { a = a[k]; }); a[ks.at(-1)] = v; };
const digits = (s) => String(s).replace(/[^\d]/g, '');
const quoted = (c) => [c.newValue, c.newValue * 100].some((v) => digits(c.quote).includes(digits(Number(v.toFixed(2)))));

const changes = [], rejected = [];
for (const c of proposal.changes || []) {
  const reason = !ALLOWED.includes(c.key) ? 'key not allowed'
    : typeof c.newValue !== 'number' ? 'value is not a number'
    : c.newValue === get(rules, c.key) ? 'no change'
    : !quoted(c) ? 'new value not found in the quote'
    : null;
  if (reason) rejected.push({ ...c, reason });
  else changes.push({ key: c.key, oldValue: get(rules, c.key), newValue: c.newValue, quote: c.quote });
}

const newRules = JSON.parse(JSON.stringify(rules));
changes.forEach((c) => setPath(newRules, c.key, c.newValue));
const today = new Date().toISOString().slice(0, 10);
newRules.version = `${rules.incomeYear}.${(rules.changelog || []).length + 1}`;
newRules.changelog = [...(rules.changelog || []), { date: today, source: source.url, changes }];

const approvalText = changes.length
  ? `Tax rule change found in: ${source.title}\n\n` +
    changes.map((c) => `- ${c.key}: ${c.oldValue} → ${c.newValue}\n  "${c.quote}"`).join('\n') +
    `\n\nSource: ${source.url}\nApprove to publish rules version ${newRules.version}.`
  : '';

return [{ json: { changes, rejected, approvalText, newRules } }];
```

Tested: a correct tax-free sum change (11,180 → 11,550) passes; an attempt to change the brackets is rejected ("key not allowed"); a rate the quote does not support is rejected ("new value not found in the quote").

## 8. Ask the accountant

Use **Gmail** or **Slack** with the operation **Send and Wait for Response**, response type **Approval**:

- To: the accountant (for the demo, yourself)
- Subject: `Tax rule change: approve?`
- Message: `{{ $json.approvalText }}`

The workflow pauses until someone clicks Approve or Reject. In node 9, check the approval field of the response; in current versions it is `{{ $json.data.approved }}`, but run it once and confirm the field name in the output panel.

Without a Gmail or Slack credential, use a **Wait** node (Resume: On Webhook Call) and open `{{ $execution.resumeUrl }}` in the browser to approve. For approval links that work from another device, n8n's `WEBHOOK_URL` must be your current ngrok URL.

## 10–12. Save the new rules

Node 10 (Code):

```javascript
return [{ json: $('Validate proposal').first().json.newRules }];
```

Node 11: Convert to File → Convert to JSON, Mode **Each Item to Separate File** (so the file holds one object, not a list).
Node 12: Read/Write Files from Disk → Write File to Disk, same path as `tax-rules.json`.

The next dashboard request shows rules version `2026.1` and the new numbers. The `changelog` in the file records what changed, when and from which source.

## Real version (after the pitch)

Replace nodes 1 and 2:

1. **Schedule Trigger:** every Monday at 07:00, and daily in January, when most amounts are indexed.
2. **Sources:** a Code node listing about ten pages and PDFs (RSVZ contribution table, VLAIO, Unizo, Securex, Practicali and the social insurance funds). Some government sites block automated visits, so do not rely on them alone.
3. **HTTP Request** for each source (PDFs through Extract from File → PDF).
4. **Crypto** node (SHA256) on the text, compared with the last hashes stored in a small `source-hashes.json`. Continue only for sources whose hash changed, and save the new hashes.

Everything from node 3 onward stays the same. A new income year gets a new rules file once a year, prepared and checked by the accountant; the watch handles changes during the year.

## Dashboard button: check and approve on the screen

The dashboard has a **Controleer op regelwijzigingen** (check for rule updates) button. It shows the latest regulation and asks: "Wil je deze regelgeving als informatiebron gebruiken?" (do you want to use this regulation as the source of information?). **Ja** (yes) saves the new rules, **Nee** (no) changes nothing. This runs in a separate workflow, "Tax rule check (dashboard)", with two webhooks. It must be active.

Steps 2 to 6 are the same nodes as above, with the same code and prompt. The browser never sends rule values: the server keeps the proposal it made, and Yes only sends its id.

**Check** (`POST /webhook/tax-rule-check`, no body)

| # | Node | Type | Job |
| --- | --- | --- | --- |
| 1 | Check request | Webhook, Respond: Using 'Respond to Webhook' node, CORS `*` | Called by the button |
| 2–6 | Source text … Validate proposal | as above | Claude drafts, the Code node validates |
| 7 | Remember proposal | Code | Keeps the proposal on the server, builds the answer |
| 8 | Respond with proposal | Respond to Webhook (JSON) | `{{ $json }}` |

**Apply** (`POST /webhook/tax-rule-apply`, body `{ "proposalId": "..." }`)

| # | Node | Type | Job |
| --- | --- | --- | --- |
| 1 | Apply request | Webhook, as above | Called by Yes |
| 2–3 | Read current rules, Extract current rules | as nodes 3–4 | The rules as they are now |
| 4 | Check proposal | Code | Same proposal, made from the same rules version? |
| 5 | Safe to apply? | If | `{{ $json.ok }}` is true |
| 6 | Rules to save | Code | `return [{ json: $('Check proposal').first().json.newRules }];` |
| 7–8 | To JSON file, Save rules | as nodes 11–12 | Overwrites `tax-rules.json` |
| 9 | Applied | Code | Forgets the proposal, builds the answer |
| 10 | Respond with result | Respond to Webhook (JSON) | `{{ $json }}`; the false branch of node 5 goes here too |

The proposal is kept in the workflow's static data. n8n only saves static data in production runs (active workflow, production webhook URL), not in test runs from the editor.

### 7. Remember proposal (Code node)

```javascript
// Code node "Remember proposal": keeps the proposal on the server and answers the dashboard
const p = $('Validate proposal').first().json;
const loaded = $('Extract rules').first().json;
const rules = loaded.data ?? loaded;
const source = $('Source text').first().json;
const store = $getWorkflowStaticData('global');
const id = p.changes.length ? Date.now().toString(36) + Math.random().toString(36).slice(2, 8) : null;
store.pending = id ? { id, baseVersion: rules.version, newRules: p.newRules } : null;
return [{ json: {
  found: Boolean(id),
  error: p.error || null,
  proposalId: id,
  currentVersion: rules.version,
  newVersion: id ? p.newRules.version : rules.version,
  source: { title: source.title, url: source.url, text: source.text },
  changes: p.changes
} }];
```

### 4. Check proposal (Code node)

```javascript
// Code node "Check proposal": only the proposal this server made, and only on the rules it was made from
const body = $('Apply request').first().json.body || {};
const loaded = $('Extract current rules').first().json;
const current = loaded.data ?? loaded;
const pending = $getWorkflowStaticData('global').pending;
const error = !pending ? 'Er staat geen wijziging klaar. Controleer opnieuw op regelwijzigingen.'
  : body.proposalId !== pending.id ? 'Deze wijziging is niet meer actueel. Controleer opnieuw op regelwijzigingen.'
  : current.version !== pending.baseVersion ? `De regels zijn intussen gewijzigd naar versie ${current.version}. Controleer opnieuw op regelwijzigingen.`
  : null;
return [{ json: error ? { ok: false, error } : { ok: true, newRules: pending.newRules } }];
```

### 9. Applied (Code node)

```javascript
// Code node "Applied": the rules are saved, so forget the proposal
const saved = $('Check proposal').first().json.newRules;
$getWorkflowStaticData('global').pending = null;
return [{ json: { ok: true, rulesVersion: saved.version } }];
```
