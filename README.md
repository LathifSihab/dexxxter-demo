# Dexxter Tax Guidance Demo

A demo for the Dexxter pitch: a sole proprietor enters a few figures, gets a 2026 estimate of social contributions and income tax, and reads a plain-language explanation of what it means and what to do next. A second workflow shows how the tax rules stay up to date without anyone editing the calculator.

A second page, **Offerte uit chat** (quote from chat, `dashboard/quote.html`), shows Feature 2 of the proposal: a customer describes a painting job in a website chat, n8n drafts a quote priced only from the owner's sales items, the owner reviews and sends it, the customer accepts, and one click turns it into an invoice. The Dexxter side is simulated behind one adapter. See "Quote from chat" below.

Demo only. Not tax advice, and not built for production.

## The flow

```
Dashboard (HTML/CSS/JS)
   │  POST figures + question
   ▼
n8n workflow "Tax simulate and explain"
   1. Read rules       → reads tax-rules.json (the only place rules live)
   2. Calculate        → Code node, fixed rules, same input = same output
   3. Explain          → Claude writes the guidance from step 2 only
   4. Check numbers    → rejects any amount Claude did not get from step 2
   5. Respond          → numbers + guidance back to the dashboard
   ▼
Dashboard shows the result and the explanation

n8n workflow "Tax rule watch" (separate)
   change found → Claude drafts the update → accountant approves → tax-rules.json updated

n8n workflow "Tax rule check (dashboard)"
   "Controleer op regelwijzigingen" button → same draft and checks → the dashboard shows the regulation
   and asks "use it?" → Yes: tax-rules.json updated, No: nothing changes
```

Claude never calculates. It only explains numbers the Code node produced.

## Files

| File | What it covers |
| --- | --- |
| `README.md` | This overview, the dashboard contract and setup |
| `tax-rules-2026.md` | Every 2026 value with its source, and the `tax-rules.json` to load |
| `n8n-calculate-and-explain.md` | Main workflow, node by node, with the code and the prompt |
| `n8n-rule-watch.md` | Rule update workflow, demo version and real weekly version, and the dashboard button |
| `demo-script.md` | What to click and say in the pitch, with expected numbers |
| `tax-rules.json` | Starting rules file (version `2026.0`); the live copy is on the server, see below |
| `workflows/*.json` | The three workflows as deployed on the server (generated from the `n8n-*.md` files by `tools/build-server.js`) |
| `dashboard/` | The dashboard, in Dutch: `index.html` (open it in a browser), `style.css`, `app.js`, and `config.js` (the n8n URL is its `N8N_URL` line, used by both pages) |
| `dashboard/quote.*` | The quote-from-chat page: `quote.html`, `quote.css`, `quote.js`, `quote-api.js` (the three webhook calls) and `quote-i18n.js` (all texts in NL, FR and EN) |
| `n8n-quote-from-chat.md` | The four quote workflows, node by node, with all their code and both prompts |
| `data/sales-items.json` | The fictional painter's sales items, the only source of prices on a quote |
| `reset-rules.ps1` | Resets the server's rules file to version `2026.0` before a rehearsal |
| `tools/` | `build-server.js` generates the tax workflows; `build-quote.js` generates the quote workflows; `test-quote.js` tests the quote workflows offline; `deploy-server.js` uploads the tax workflows (`deploy`), only resets the rules (`reset`), or uploads the quote workflows (`quote`) |
| `.env` | `N8N_API_KEY` for the server. Keep it private; revoke the key after the pitch |

## How it runs now

- n8n runs on the server computer, reached at `https://never-pug-motivate.ngrok-free.dev`. The live rules file is `C:\Users\USER\.n8n-files\tax-rules.json` there.
- Claude is called with an HTTP Request node and the server's "Anthropic – DRP" credential, through the `anthropicBaseUrl` in the "DRP settings" data table, like the DRP workflows. Model: `claude-sonnet-5-5`.
- The dashboard's **Controleer op regelwijzigingen** (check for rule updates) button calls "Tax rule check (dashboard)" (`tax-rule-check`, then `tax-rule-apply` on Yes). Deploying activates it. Anyone who can open the dashboard can approve a rule change this way; the email approval below is the accountant-only path.
- The accountant approval is an email sent through Resend ("Resend – DRP", sender `mailFrom` from "DRP settings"), with Approve / Reject links that resume a Wait node. This replaces the Gmail node in `n8n-rule-watch.md`, because the server has no Gmail credential.
- To change a workflow: edit the `n8n-*.md` file, then run `node tools/build-server.js . PLACEHOLDER <approver email>` and `node tools/deploy-server.js . .env https://never-pug-motivate.ngrok-free.dev deploy`. Deploying also resets the rules to `2026.0`.

## What the demo covers

Four statuses: **side job** (bijberoep), **main occupation** (hoofdberoep), **starter** (primostarter in main occupation, first year) and **student-entrepreneur**. Plus a VAT exemption check (EUR 25,000 threshold) and the 2026 advance payment deadlines.

Optional inputs under "Meer details" (more details): the social insurance fund's management fee (%) and the number of dependent children (raises the tax-free sum).

Not covered (said in the guidance): a partner's income and joint taxation, the extra amount for children under 3, the refundable child tax credit, deductions such as pension savings, the flat-rate cost option, and the entrepreneur deduction that starts in income year 2027.

## Dashboard contract

The dashboard is plain HTML, CSS and JS. For an estimate it sends one POST request and renders one JSON response. The **Controleer op regelwijzigingen** button uses two more webhooks, `tax-rule-check` and `tax-rule-apply`, described at the end of `n8n-rule-watch.md`.

**Request** `POST {N8N_URL}/webhook/tax-sim`

```json
{
  "status": "side_job",
  "turnover": 10000,
  "costs": 0,
  "salaryTaxable": 30000,
  "municipalRate": 0.07,
  "vatExempt": false,
  "fundFeeRate": 0,
  "children": 0,
  "question": "Hoeveel moet ik opzij zetten en wanneer betaal ik?",
  "lang": "nl"
}
```

| Field | Values | Notes |
| --- | --- | --- |
| `status` | `side_job`, `main`, `starter`, `student` | Required |
| `turnover` | number, EUR excl. VAT | Required |
| `costs` | number, EUR | Business costs, excluding social contributions |
| `salaryTaxable` | number, EUR | Side job only: taxable salary from the last tax assessment |
| `municipalRate` | 0 to 0.09 | Optional; default 0.07 is a demo assumption |
| `vatExempt` | true / false | true = uses the small business VAT exemption |
| `fundFeeRate` | 0 to 0.1 | Optional; the fund's management fee on top of contributions. 0 or missing = not included |
| `children` | whole number 0 to 20 | Optional; dependent children, raises the tax-free sum |
| `question` | text | Optional; the guidance answers it |
| `lang` | `nl`, `fr`, `en` | Language of the guidance |

**Response**

```json
{
  "rulesVersion": "2026.0",
  "status": "side_job",
  "result": {
    "profit": 10000, "socialYear": 2050, "fundFee": 0, "socialQuarter": 512.5, "taxFreeSum": 11180,
    "taxableBusiness": 7950, "totalTaxable": 37950,
    "incomeTaxTotal": 11019.93, "taxFromBusiness": 3827.93,
    "setAsideYear": 5877.93, "setAsideMonth": 489.83
  },
  "vat": { "status": "not_applicable" },
  "advancePayments": [{ "label": "VA1", "deadline": "2026-04-10", "bonus": 0.03 }],
  "steps": [{ "id": "social", "label": "Sociale bijdragen per jaar", "value": 2050, "rule": "Bijberoep: ..." }],
  "warnings": ["estimate_only", "fund_fee_missing"],
  "guidance": "markdown text from Claude",
  "guidanceChecked": true
}
```

Step labels, rule notes and error messages are in Dutch, because the dashboard is in Dutch. Amounts inside the rule notes are written the Dutch way (`€ 17.374,08`, `20,5%`); the "Check numbers" node reads them that way. `lang` only changes the language of `guidance`.

`socialQuarter` is what goes to the fund each quarter, so it includes `fundFee`. `socialYear` is the contributions alone.

Show `rulesVersion` small on the screen. It makes the rule update visible in the demo.

Suggested screen: a form on the left, and on the right three cards (set aside per year, per month, per quarter), the `steps` as a "how we got here" list ("Hoe we tot dit bedrag komen"), and the `guidance` below.

## Setup checklist

1. Put `tax-rules.json` (from `tax-rules-2026.md`) in a folder n8n can read and write. Recent n8n versions only allow `~/.n8n-files` by default (in Docker: `/home/node/.n8n-files`). If you get an access error, set `N8N_RESTRICT_FILE_ACCESS_TO` to your folder.
2. Build the two workflows from the two `n8n-*.md` files. Use your existing Anthropic credential in the Claude nodes.
3. Activate "Tax simulate and explain" so the production webhook URL works.
4. Point the dashboard at the webhook URL.

### Two ngrok notes

- **Run the demo on localhost if you can.** If the dashboard runs on the same laptop as n8n, call `http://localhost:5678/webhook/tax-sim`. The free ngrok domain shows a browser warning page and can break `fetch` calls. If you must use ngrok, add the header `ngrok-skip-browser-warning: true` to the request.
- **The free ngrok URL changes on restart.** The webhook URL is the one `const N8N_URL = ...` line in `dashboard/config.js`. If approval links must work from another device, set n8n's `WEBHOOK_URL` to the current ngrok URL.

### CORS

In the Webhook node, set **Options → Allowed Origins (CORS)** to the dashboard's origin, or `*` for the demo.

## Quote from chat

```
quote.html (customer chat | owner view)
   │  X-Demo-Key header on every call
   ▼
"Quote chat"    Claude asks about the job, one or two questions at a time. It never sees or says a price;
                a reply with an amount is replaced before it reaches the customer.
"Quote draft"   Claude picks catalog items and the quantities the customer gave (it gets the catalog WITHOUT prices).
                Code looks up every price, turns unclear requests into open lines, suggests VAT by fixed rules, adds up.
"Quote action"  The state machine: edit, approve and send (blocked until the review flags are handled or the owner
                ticks "I checked this"), accept or decline, convert to invoice, reset.
"Dexxter adapter (mock)"  The only place that "talks to Dexxter". Its operations mirror API phase 1 of the proposal
                (GET /sales-items, POST /contacts, POST /quotes, GET /quotes/{id}, POST /quotes/{id}/convert ...).
                Data is kept in dexxter-mock.json next to tax-rules.json on the server.
```

Statuses: `draft` → `sent` → `accepted` or `declined` → `invoiced`. The page keeps the conversation and the quote id in `localStorage`, and reloads the quote from n8n after a refresh.

Everything is fictional: the business "Verfwerk Demo", its prices and the example customers. Have an accountant check the VAT rules (6% renovation, reverse charge for building work only when the business files periodic VAT returns) and the reverse-charge invoice mention (the French wording in particular) before showing them to Dexxter.

**Build, test, deploy**

```
node tools/build-quote.js .
node tools/test-quote.js .
node tools/deploy-server.js . .env https://never-pug-motivate.ngrok-free.dev quote
```

The tests run the Code nodes of the built workflows offline, with Claude's answers stubbed: scenarios T1 to T10 from the plan, plus the guardrails (no price to Claude, no amount in the chat, review gate, forward-only statuses, rate limit). Deploying the quote workflows writes a fresh `dexxter-mock.json`, so it also empties the demo's quotes; it does not touch the tax workflows.

**Opening the page.** The quote webhooks only accept calls from the Netlify site and from `localhost` / `127.0.0.1` on ports 8080, 5500 and 3000 (CORS), and every call carries the `X-Demo-Key` from `config.js`. Opening `quote.html` straight from disk does not work: serve the folder, for example with `npx serve dashboard -l 8080` or `python -m http.server 8080 -d dashboard`, and open `http://localhost:8080/quote.html`. To allow another origin, set `QUOTE_ALLOWED_ORIGINS` (comma-separated) when running `build-quote.js`.

**Claude calls.** Same credential, proxy and model as the tax workflows (`claude-sonnet-5-5`), but with structured output (`output_config.format`) instead of free text, no `temperature` (this model rejects non-default values), and the server-side refusal fallback (`fallbacks: "default"`). Details in `n8n-quote-from-chat.md`.
