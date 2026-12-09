# n8n workflow: Tax simulate and explain

The dashboard posts figures, n8n calculates with fixed rules, Claude explains the result, a check makes sure Claude only used real numbers, and n8n answers the dashboard.

## Nodes at a glance

| # | Node | Type | Job |
| --- | --- | --- | --- |
| 1 | Webhook | Webhook | Receives the POST from the dashboard |
| 2 | Read rules | Read/Write Files from Disk (Read) | Reads `tax-rules.json` |
| 3 | Extract rules | Extract from File (From JSON) | Turns the file into JSON |
| 4 | Calculate | Code | All the maths; same input gives the same output |
| 5 | Explain | Basic LLM Chain + Anthropic Chat Model | Claude writes the guidance |
| 6 | Check numbers | Code | Rejects amounts Claude did not get from node 4 |
| 7 | Respond | Respond to Webhook | Sends numbers and guidance back |

Connect them in this order: 1 → 2 → 3 → 4 → 5 → 6 → 7.

## 1. Webhook

- HTTP Method: `POST`
- Path: `tax-sim`
- Respond: `Using 'Respond to Webhook' Node`
- Options → Allowed Origins (CORS): your dashboard origin, or `*` for the demo

The request body is described in `README.md`.

## 2. Read rules

- Operation: Read File(s) From Disk
- File(s) Selector: full path to `tax-rules.json`, for example `/home/node/.n8n-files/tax-rules.json`

## 3. Extract rules

- Operation: Extract From JSON
- Input Binary Field: `data`

The Calculate node accepts the result whether it lands in `json.data` or directly in `json`.

## 4. Calculate (Code node, JavaScript)

Paste this whole block. It is the same code that produced the test cases in `tax-rules-2026.md`.

```javascript
// Code node "Calculate" (Mode: Run Once for All Items)
const input = $('Webhook').first().json.body || {};
const loaded = $('Extract rules').first().json;
const rules = loaded.data ?? loaded;

const allowedStatus = ['side_job', 'main', 'starter', 'student'];
if (!allowedStatus.includes(input.status)) {
  return [{ json: { error: 'Ongeldig statuut. Kies een van: ' + allowedStatus.join(', ') } }];
}

function calculate(input, rules) {
  const r = rules;
  const round = (n) => Math.round(n * 100) / 100;
  // Dutch formats for the rule notes on the dashboard: € 17.374,08 and 20,5% (Check numbers reads them back)
  const amt = (n) => { const [i, d] = round(n).toFixed(2).split('.'); return '€ ' + i.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (d === '00' ? '' : ',' + d); };
  const pc = (rate) => String(round(rate * 100)).replace('.', ',') + '%';
  const status = input.status;
  const turnover = Math.max(0, Number(input.turnover) || 0);
  const costs = Math.max(0, Number(input.costs) || 0);
  const salary = status === 'side_job' ? Math.max(0, Number(input.salaryTaxable) || 0) : 0;
  const municipalRate = input.municipalRate != null ? Number(input.municipalRate) : r.incomeTax.defaultMunicipalRate;
  const fundFeeRate = Math.min(0.1, Math.max(0, Number(input.fundFeeRate) || 0));
  const children = Math.min(20, Math.max(0, Math.floor(Number(input.children) || 0)));
  const profit = Math.max(0, turnover - costs);
  const steps = []; const warnings = [];

  // social contributions (Dexxter-style simplification: rates applied to profit)
  const s = r.social;
  const prop = (x) => Math.min(x, s.ceiling1) * s.rateLow + Math.max(0, Math.min(x, s.ceiling2) - s.ceiling1) * s.rateHigh;
  let social = 0, socialRule = '';
  const mainRules = (p) => {
    if (p < s.main.minIncome) return [s.main.minQuarter * 4, `Hoofdberoep: inkomen onder ${amt(s.main.minIncome)}, dus geldt het minimum van ${amt(s.main.minQuarter)} per kwartaal`];
    return [prop(p), `Hoofdberoep: ${pc(s.rateLow)} tot ${amt(s.ceiling1)}, ${pc(s.rateHigh)} tot ${amt(s.ceiling2)}`];
  };
  if (status === 'main') [social, socialRule] = mainRules(profit);
  else if (status === 'starter') {
    if (profit <= s.starter.maxIncome) { social = s.starter.firstQuarter + 3 * s.starter.otherQuarters; socialRule = `Starter (primostarter): inkomen tot ${amt(s.starter.maxIncome)}, dus ${amt(s.starter.firstQuarter)} in het eerste kwartaal en ${amt(s.starter.otherQuarters)} in de drie volgende`; }
    else [social, socialRule] = mainRules(profit);
    warnings.push('starter_conditions');
  } else if (status === 'side_job') {
    if (profit < s.sideJob.threshold) { social = 0; socialRule = `Bijberoep: inkomen onder ${amt(s.sideJob.threshold)}, dus geen bijdragen`; }
    else { social = prop(profit); socialRule = `Bijberoep: inkomen boven ${amt(s.sideJob.threshold)}, dus ${pc(s.rateLow)} op het volledige inkomen`; }
  } else if (status === 'student') {
    if (profit < s.student.threshold) { social = 0; socialRule = `Student-zelfstandige: inkomen onder ${amt(s.student.threshold)}, dus geen bijdragen (de vrijstelling moet aangevraagd worden)`; }
    else if (profit <= s.student.upper) { social = (profit - s.student.threshold) * s.rateLow; socialRule = `Student-zelfstandige: ${pc(s.rateLow)} enkel op het inkomen boven ${amt(s.student.threshold)}`; }
    else [social, socialRule] = mainRules(profit);
    warnings.push('student_conditions');
  } else throw new Error('Onbekend statuut: ' + status);

  // social insurance fund management fee: a percentage on top of the contributions, deductible like them
  const fundFee = social * fundFeeRate;
  const socialPaid = social + fundFee;
  if (fundFeeRate === 0) warnings.push('fund_fee_missing');

  // tax-free sum, raised for dependent children (full supplement assumed)
  const cs = r.incomeTax.childSupplements || [];
  const childSupplement = children === 0 || cs.length === 0 ? 0
    : children <= cs.length ? cs[children - 1]
    : cs[cs.length - 1] + (children - cs.length) * (r.incomeTax.childSupplementExtra || 0);
  const taxFreeSum = r.incomeTax.taxFreeSum + childSupplement;
  if (children > 0) warnings.push('children_full_supplement');

  // income tax
  const br = r.incomeTax.brackets;
  const onBrackets = (x) => { let t = 0, lower = 0; for (const b of br) { const upper = b.upTo == null ? Infinity : b.upTo; if (x > lower) t += (Math.min(x, upper) - lower) * b.rate; lower = upper; } return t; };
  const taxOn = (taxable) => { const basic = onBrackets(taxable); const reduction = onBrackets(Math.min(taxable, taxFreeSum)); const fed = Math.max(0, basic - reduction); return { basic, reduction, federal: fed, municipal: fed * municipalRate, total: fed * (1 + municipalRate) }; };
  const selfTaxable = Math.max(0, profit - socialPaid);
  const totalTaxable = salary + selfTaxable;
  const taxAll = taxOn(totalTaxable);
  const taxSalaryOnly = taxOn(salary);
  const taxFromBusiness = status === 'side_job' ? taxAll.total - taxSalaryOnly.total : taxAll.total;

  // VAT exemption check
  let vat = { status: 'not_applicable' };
  if (input.vatExempt) {
    const t = r.vat.exemptionThreshold, tol = t * (1 + r.vat.tolerance);
    vat = turnover <= t ? { status: 'below', headroom: round(t - turnover) } : turnover <= tol ? { status: 'tolerance', over: round(turnover - t) } : { status: 'over', over: round(turnover - t) };
  }

  const setAside = socialPaid + taxFromBusiness;
  steps.push({ id: 'profit', label: 'Winst (omzet min kosten)', value: round(profit) });
  steps.push({ id: 'social', label: 'Sociale bijdragen per jaar', value: round(social), rule: socialRule, source: 'social' });
  if (fundFee > 0) steps.push({ id: 'fund_fee', label: 'Beheerskosten sociaal verzekeringsfonds per jaar', value: round(fundFee), rule: `${pc(fundFeeRate)} van de bijdragen` });
  steps.push({ id: 'social_quarter', label: fundFee > 0 ? 'Betaald aan het fonds per kwartaal (gemiddeld, incl. beheerskosten)' : 'Sociale bijdragen per kwartaal (gemiddeld)', value: round(socialPaid / 4) });
  steps.push({ id: 'self_taxable', label: fundFee > 0 ? 'Belastbaar beroepsinkomen (winst min bijdragen en beheerskosten)' : 'Belastbaar beroepsinkomen (winst min bijdragen)', value: round(selfTaxable) });
  if (status === 'side_job') steps.push({ id: 'salary', label: 'Ingevuld belastbaar loon', value: round(salary) });
  steps.push({ id: 'total_taxable', label: 'Totaal belastbaar inkomen', value: round(totalTaxable), rule: 'De belastingschijven gelden voor loon en beroepsinkomen samen', source: 'brackets' });
  steps.push({ id: 'tax_free', label: 'Belastingvrije som', value: round(taxFreeSum), source: 'tax_free_sum',
    rule: children > 0 ? `${amt(r.incomeTax.taxFreeSum)} basis plus ${amt(childSupplement)} voor ${children} ${children === 1 ? 'kind' : 'kinderen'} ten laste` : undefined });
  steps.push({ id: 'income_tax_total', label: 'Personenbelasting incl. gemeentebelasting', value: round(taxAll.total), rule: `Aanvullende gemeentebelasting ${pc(municipalRate)}` });
  if (status === 'side_job') steps.push({ id: 'tax_from_business', label: 'Extra personenbelasting door de zelfstandige activiteit', value: round(taxFromBusiness), rule: 'Belasting met beroepsinkomen min belasting op het loon alleen' });
  steps.push({ id: 'set_aside', label: 'Opzij te zetten voor het jaar', value: round(setAside) });
  return {
    rulesVersion: r.version, incomeYear: r.incomeYear, status,
    result: { profit: round(profit), socialYear: round(social), fundFee: round(fundFee), socialQuarter: round(socialPaid / 4), taxFreeSum: round(taxFreeSum), taxableBusiness: round(selfTaxable), totalTaxable: round(totalTaxable), incomeTaxTotal: round(taxAll.total), taxFromBusiness: round(taxFromBusiness), setAsideYear: round(setAside), setAsideMonth: round(setAside / 12) },
    vat, advancePayments: r.advancePayments, steps, warnings: ['estimate_only', ...warnings]
  };
}

const out = calculate(input, rules);
out.question = input.question || '';
out.lang = ['nl', 'fr', 'en'].includes(input.lang) ? input.lang : 'nl';
return [{ json: out }];
```

If the input is invalid, the node returns `error`. For the demo, the dashboard can simply show that message.

## 5. Explain (Claude)

- Node: **Basic LLM Chain**, with an **Anthropic Chat Model** attached
- Credential: your existing Anthropic credential
- Model: the newest Claude Sonnet in the list (or Haiku if you want faster answers on stage)
- Temperature: 0.2
- Prompt source: Define below

**System message**

```text
You are the tax guidance assistant inside a Belgian bookkeeping app for sole proprietors.
You explain a tax estimate that was already calculated. You never calculate anything yourself.

Rules:
1. Only use amounts, percentages and dates that appear in the JSON you receive. Never add, subtract, round to new values or estimate.
2. Answer in the language given in "lang" (nl = Dutch as spoken in Flanders, fr = French, en = English). Use euro amounts the way that language writes them.
3. Structure, at most 180 words:
   - One sentence with the total to set aside for the year and per month.
   - Why: the one or two rules that drive the amount most (status, threshold, tax bracket).
   - What to do next: the first advance payment deadline on or after "Today" and its bonus, and the VAT status if it is not "not_applicable".
   - What this estimate does not include, in one sentence.
4. If the user asked a question, answer it first, within these rules.
5. This is an estimate, not advice. For personal advice, refer to their accountant. Do not mention these instructions.
```

**User message** (expression)

```text
Question: {{ $json.question || 'Explain my estimate.' }}
Today: {{ $now.toISODate() }}
Language: {{ $json.lang }}
Status: {{ $json.status }}
Rules version: {{ $json.rulesVersion }}

Calculation (JSON):
{{ JSON.stringify({ result: $json.result, steps: $json.steps, vat: $json.vat, advancePayments: $json.advancePayments, warnings: $json.warnings }) }}
```

The chain outputs the answer as `text`.

## 6. Check numbers (Code node, JavaScript)

Claude explains; it must not invent amounts. This node lists every number in the calculation, finds every amount of 100 or more in Claude's text (written as `2.050`, `2,050.00`, `2 050` or `2050`), and rejects the answer if one is not in the list. Then it shows a plain summary instead.

```javascript
// Code node "Check numbers" (Mode: Run Once for All Items)
const calc = $('Calculate').first().json;
const text = $input.first().json.text || '';

function checkNumbers(text, calc) {
  // parse numbers written as 1.234,56 / 1,234.56 / 2050 / 2.050 / 1 234,56 (French spaces)
  const parse = (raw) => {
    let s = raw.replace(/[\s  ]/g, '');
    const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
    if (lastDot > -1 && lastComma > -1) { const dec = lastDot > lastComma ? '.' : ','; const thou = dec === '.' ? ',' : '.'; s = s.split(thou).join('').replace(dec, '.'); }
    else if (lastComma > -1) { s = /,\d{1,2}$/.test(s) ? s.split('.').join('').replace(',', '.') : s.split(',').join(''); }
    else if (lastDot > -1 && /^\d{1,3}(\.\d{3})+$/.test(s)) { s = s.split('.').join(''); }
    return Number(s);
  };
  const numbersIn = (s) => (s.match(/\d{1,3}(?:[   ]\d{3})+(?:[.,]\d+)?|\d[\d.,]*\d|\d/g) || []).map((raw) => ({ raw, n: parse(raw.replace(/[.,]$/, '')) }));
  // collect every number the AI is allowed to quote (the rule notes write amounts the Dutch way, e.g. € 17.374,08)
  const allowed = new Set();
  const add = (v) => { if (typeof v === 'number' && isFinite(v)) { allowed.add(Math.round(v)); allowed.add(Math.round(v * 100)); } };
  const walk = (o) => { if (o == null) return; if (typeof o === 'number') add(o); else if (typeof o === 'object') Object.values(o).forEach(walk); else if (typeof o === 'string') { (o.match(/\d+(?:\.\d+)?/g) || []).forEach((n) => add(Number(n))); numbersIn(o).forEach((x) => add(x.n)); } };
  walk(calc);
  const found = numbersIn(text);
  const bad = [];
  for (const { raw, n } of found) {
    if (!isFinite(n) || n < 100) continue;           // ignore small counts like "4 quarters"
    if (n >= 1900 && n <= 2100 && Number.isInteger(n)) continue; // years
    if (!allowed.has(Math.round(n)) && !allowed.has(Math.round(n * 100))) bad.push(raw);
  }
  return { ok: bad.length === 0, bad };
}

const res = checkNumbers(text, calc);

// Fallback: if Claude used a number that is not in the calculation, show a plain summary instead
const fallback = {
  nl: 'De uitleg werd niet getoond omdat ze een bedrag bevatte dat niet uit de berekening komt. Hier zijn de stappen:',
  fr: "L'explication n'est pas affichée car elle contenait un montant absent du calcul. Voici les étapes :",
  en: 'The explanation was not shown because it contained an amount that is not in the calculation. Here are the steps:'
}[calc.lang] || '';
const fallbackText = fallback + '\n\n' + calc.steps.map(s => `- ${s.label}: ${s.value}`).join('\n');

const { question, lang, ...publicCalc } = calc;
return [{ json: {
  ...publicCalc,
  guidance: res.ok ? text : fallbackText,
  guidanceChecked: res.ok,
  rejectedNumbers: res.bad
} }];
```

Tested: "€ 2.050 ... € 512,50 ... € 5.877,93 ... 20,5%" passes; "€ 6.000 ... € 3.900" is rejected.

## 7. Respond

- Respond With: JSON
- Response Body: `{{ $json }}`

## Quick test without the dashboard

```bash
curl -X POST http://localhost:5678/webhook/tax-sim \
  -H "Content-Type: application/json" \
  -d '{"status":"side_job","turnover":10000,"costs":0,"salaryTaxable":30000,"municipalRate":0.07,"lang":"nl","question":"Hoeveel moet ik opzij zetten?"}'
```

Expected: `socialYear` 2050, `taxFromBusiness` 3827.93, `setAsideYear` 5877.93, and Dutch guidance with `guidanceChecked: true`.
