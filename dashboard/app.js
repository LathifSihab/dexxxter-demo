// Keep the n8n URL in this one line (ngrok URLs change on restart).
const N8N_URL = 'https://never-pug-motivate.ngrok-free.dev';

const $ = (id) => document.getElementById(id);
const eur = (n) => new Intl.NumberFormat('nl-BE', { style: 'currency', currency: 'EUR' }).format(n);
const pct = (n) => new Intl.NumberFormat('nl-BE', { style: 'percent', maximumFractionDigits: 1 }).format(n);
const date = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('nl-BE', { day: 'numeric', month: 'long', year: 'numeric' });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// POST to one of the n8n webhooks: tax-sim, tax-rule-check, tax-rule-apply.
async function callN8n(path, body = {}) {
  let res;
  try {
    res = await fetch(`${N8N_URL}/webhook/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': 'true' },
      body: JSON.stringify(body)
    });
  } catch (err) {
    throw new Error(`n8n is niet bereikbaar op ${N8N_URL}. Draait het wel?`);
  }
  if (!res.ok) throw new Error(`n8n antwoordde met ${res.status}. Is de workflow actief?`);
  return res.json();
}

const WARNINGS = {
  estimate_only: 'Dit is een schatting, geen advies. Het inkomen van een partner, de extra toeslag voor kinderen jonger dan 3 jaar, het terugbetaalbaar belastingkrediet voor kinderen, andere aftrekken, de forfaitaire beroepskosten en de ondernemersaftrek (vanaf 2027) zijn niet meegerekend.',
  fund_fee_missing: 'De beheerskosten van je sociaal verzekeringsfonds zijn niet meegerekend. Vul ze in onder "Meer details" voor een nauwkeuriger bedrag.',
  children_full_supplement: 'We gaan ervan uit dat je de volledige toeslag voor kinderen krijgt. Bij co-ouderschap wordt die verdeeld, en bij een gezamenlijke aanslag gaat ze naar de partner met het hoogste inkomen.',
  starter_conditions: 'We gaan ervan uit dat je aan de voorwaarden voor primostarter voldoet en de vermindering hebt aangevraagd.',
  student_conditions: 'We gaan ervan uit dat je aan de voorwaarden voor student-zelfstandige voldoet en de vrijstelling hebt aangevraagd.'
};

// Minimal, safe markdown: escape first, then **bold**, bullet lists and paragraphs.
function renderMarkdown(md) {
  const lines = esc(md).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').split('\n');
  let html = '', inList = false;
  for (const raw of lines) {
    const line = raw.trim();
    const item = line.match(/^[-*•]\s+(.*)/);
    if (item) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${item[1]}</li>`; continue; }
    if (inList) { html += '</ul>'; inList = false; }
    if (line.replace(/^#+\s*/, '')) html += `<p>${line.replace(/^#+\s*/, '')}</p>`;
  }
  return html + (inList ? '</ul>' : '');
}

function toggleSalary() { $('salaryRow').classList.toggle('hidden', $('status').value !== 'side_job'); }
$('status').addEventListener('change', toggleSalary);
toggleSalary();

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('error').classList.add('hidden');
  $('submit').disabled = true; $('submit').textContent = 'Bezig met berekenen…';
  const body = {
    status: $('status').value,
    turnover: Number($('turnover').value),
    costs: Number($('costs').value) || 0,
    salaryTaxable: Number($('salaryTaxable').value) || 0,
    municipalRate: Number($('municipalRate').value) / 100,
    vatExempt: $('vatExempt').checked,
    fundFeeRate: (Number($('fundFeeRate').value) || 0) / 100,
    children: Math.max(0, Math.floor(Number($('children').value) || 0)),
    question: $('question').value.trim(),
    lang: $('lang').value
  };
  try {
    const data = await callN8n('tax-sim', body);
    if (data.error) throw new Error(data.error);
    render(data);
  } catch (err) {
    $('error').textContent = err.message;
    $('error').classList.remove('hidden');
  } finally {
    $('submit').disabled = false; $('submit').textContent = 'Bereken en leg uit';
  }
});

// ---------- Check for rule updates ----------
// n8n finds the latest regulation and drafts the change; the user decides here whether to use it.
const RULE_LABELS = {
  'incomeTax.taxFreeSum': 'Belastingvrije som',
  'incomeTax.childSupplements.0': 'Toeslag belastingvrije som, 1 kind',
  'incomeTax.childSupplements.1': 'Toeslag belastingvrije som, 2 kinderen',
  'incomeTax.childSupplements.2': 'Toeslag belastingvrije som, 3 kinderen',
  'incomeTax.childSupplements.3': 'Toeslag belastingvrije som, 4 kinderen',
  'incomeTax.childSupplementExtra': 'Toeslag per kind vanaf het vijfde',
  'social.rateLow': 'Tarief sociale bijdragen tot de eerste grens',
  'social.ceiling1': 'Sociale bijdragen: eerste grens',
  'social.rateHigh': 'Tarief sociale bijdragen tussen de grenzen',
  'social.ceiling2': 'Sociale bijdragen: tweede grens',
  'social.main.minIncome': 'Hoofdberoep: minimuminkomen',
  'social.main.minQuarter': 'Hoofdberoep: minimum per kwartaal',
  'social.starter.maxIncome': 'Starter: inkomensgrens voor de vermindering',
  'social.starter.firstQuarter': 'Starter: eerste kwartaal',
  'social.starter.otherQuarters': 'Starter: andere kwartalen',
  'social.sideJob.threshold': 'Bijberoep: drempel voor bijdragen',
  'social.student.threshold': 'Student: vrijstellingsdrempel',
  'social.student.upper': 'Student: bovengrens',
  'vat.exemptionThreshold': 'Drempel btw-vrijstelling',
  'vat.tolerance': 'Btw-tolerantie boven de drempel'
};
const ruleValue = (key, v) => /\.rate|tolerance$/.test(key)
  ? new Intl.NumberFormat('nl-BE', { style: 'percent', maximumFractionDigits: 2 }).format(v)
  : eur(v);

// Fills the dialog. actions: [{ label, primary, onClick }]
function showRules(title, html, actions = [{ label: 'Sluiten', primary: true, onClick: () => $('rulesDialog').close() }]) {
  $('rulesTitle').textContent = title;
  $('rulesBody').innerHTML = html;
  $('rulesActions').replaceChildren(...actions.map((a) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn' + (a.primary ? ' primary' : ''); b.textContent = a.label;
    b.addEventListener('click', a.onClick);
    return b;
  }));
  if (!$('rulesDialog').open) $('rulesDialog').showModal();
  $('rulesActions').lastElementChild?.focus();
}

async function checkRules() {
  $('checkRules').disabled = true;
  showRules('De nieuwste regelgeving wordt gecontroleerd…', '<p class="notes">We vergelijken de laatst gepubliceerde regelgeving met de regels die de calculator gebruikt. Dit duurt enkele seconden.</p>', []);
  try {
    const d = await callN8n('tax-rule-check');
    $('version').textContent = `Regelversie ${d.currentVersion}`;
    if (d.error) throw new Error(`De controle is niet afgerond (${d.error}). Probeer het opnieuw.`);
    if (!d.found) {
      showRules('Geen nieuwe regelgeving', `<p>De regels die je gebruikt (versie ${esc(d.currentVersion)}) komen al overeen met de nieuwste regelgeving:</p>
        <p><strong>${esc(d.source.title)}</strong></p>`);
      return;
    }
    const rows = d.changes.map((c) => `<tr>
      <td>${esc(RULE_LABELS[c.key] || c.key)}</td>
      <td class="num">${ruleValue(c.key, c.oldValue)} → <strong>${ruleValue(c.key, c.newValue)}</strong></td></tr>`).join('');
    showRules('Nieuwe regelgeving gevonden', `
      <p><strong>${esc(d.source.title)}</strong><br><a href="${esc(d.source.url)}" target="_blank" rel="noopener">Open de bron</a></p>
      <blockquote>${esc(d.source.text)}</blockquote>
      <table><tbody><tr><td><strong>Wat verandert</strong></td><td class="num"><strong>Nu → nieuw</strong></td></tr>${rows}</tbody></table>
      <p class="ask">Wil je deze regelgeving als informatiebron gebruiken?</p>
      <p class="notes flush">Ja werkt de regels bij van versie ${esc(d.currentVersion)} naar ${esc(d.newVersion)}; elke schatting gebruikt ze vanaf de volgende berekening. Nee houdt versie ${esc(d.currentVersion)}.</p>`,
      [{ label: 'Nee', onClick: () => $('rulesDialog').close() },
       { label: 'Ja, gebruiken', primary: true, onClick: () => applyRules(d.proposalId) }]);
  } catch (err) {
    showRules('Controleren lukt nu niet', `<p class="error">${esc(err.message)}</p>`);
  } finally {
    $('checkRules').disabled = false;
  }
}

async function applyRules(proposalId) {
  $('rulesActions').querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    const r = await callN8n('tax-rule-apply', { proposalId });
    if (!r.ok) throw new Error(r.error);
    $('version').textContent = `Regelversie ${r.rulesVersion}`;
    const shown = !$('result').classList.contains('hidden');
    showRules('Regelgeving toegepast', `<p>Regelversie <strong>${esc(r.rulesVersion)}</strong> is nu in gebruik.</p>
      <p class="notes">${shown ? 'Je schatting wordt opnieuw berekend met de nieuwe regels.' : 'Je volgende berekening gebruikt de nieuwe regels.'}</p>`);
    if (shown) $('form').requestSubmit();
  } catch (err) {
    showRules('De regelgeving werd niet toegepast', `<p class="error">${esc(err.message)}</p>`);
  }
}

$('checkRules').addEventListener('click', checkRules);

function render(d) {
  $('version').textContent = `Regelversie ${d.rulesVersion}`;
  $('cYear').textContent = eur(d.result.setAsideYear);
  $('cMonth').textContent = eur(d.result.setAsideMonth);
  $('cQuarter').textContent = eur(d.result.socialQuarter);

  if (d.guidance) {
    $('guidance').innerHTML = renderMarkdown(d.guidance);
    $('checked').className = 'badge ' + (d.guidanceChecked ? 'ok' : 'warn');
    $('checked').textContent = d.guidanceChecked ? 'bedragen gecontroleerd' : 'vervangen door de stappen';
  } else {
    $('guidance').innerHTML = '<p class="notes">De uitleg is nu niet beschikbaar. De bedragen en stappen hieronder zijn volledig.</p>';
    $('checked').className = 'badge hidden';
  }

  const last = d.steps.length - 1;
  $('steps').innerHTML = d.steps.map((s, i) => `
    <tr class="${i === last ? 'total' : ''}">
      <td>${esc(s.label)}${s.rule ? `<span class="rule">${esc(s.rule)}</span>` : ''}</td>
      <td class="num">${eur(s.value)}</td>
    </tr>`).join('');

  const today = new Date().toISOString().slice(0, 10);
  const next = d.advancePayments.find((p) => p.deadline >= today);
  $('payments').innerHTML = d.advancePayments.map((p) => `
    <li class="${p === next ? 'next' : p.deadline < today ? 'past' : ''}">
      <span>${esc(p.label)} · ${date(p.deadline)}</span><span>bonificatie ${pct(p.bonus)}</span>
    </li>`).join('');

  const vatText = {
    below: (v) => `Je zit onder de drempel van € 25.000 en hebt nog ${eur(v.headroom)} ruimte.`,
    tolerance: (v) => `Je zit ${eur(v.over)} boven de drempel, binnen de tolerantie van 10%: je blijft vrijgesteld tot het einde van het jaar, daarna reken je btw aan.`,
    over: (v) => `Je zit ${eur(v.over)} boven de drempel, voorbij de tolerantie van 10%: je moet al in de loop van het jaar btw aanrekenen.`
  }[d.vat.status];
  $('vatPanel').classList.toggle('hidden', !vatText);
  if (vatText) $('vat').textContent = vatText(d.vat);

  $('warnings').innerHTML = d.warnings.map((w) => `<li>${esc(WARNINGS[w] || w)}</li>`).join('');

  $('empty').classList.add('hidden');
  $('result').classList.remove('hidden');
}
