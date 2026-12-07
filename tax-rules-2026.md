# Tax rules 2026 (income year 2026, assessment year 2027)

Every number the calculator uses lives in one file, `tax-rules.json`. Workflows read it; nobody edits code when a rule changes. Values below were checked against the sources listed on 7 December 2026.

## Values and sources

| Key in `tax-rules.json` | Value | Meaning | Source |
| --- | --- | --- | --- |
| `incomeTax.brackets` | 25% to 16,720; 40% to 29,510; 45% to 51,070; 50% above | Personal income tax brackets | [PV fiscale maxima 2026](https://www.pv.be/documents/d/zap-info/pv-fiscale_maxima_2026) |
| `incomeTax.taxFreeSum` | **11,180 in the demo file**, 11,550 after the reform | Tax-free sum | [Forum for the Future](https://blog.forumforthefuture.be/nl/article/personenbelasting-hervormd-wat-moet-u-hierover-weten/32238) |
| `incomeTax.defaultMunicipalRate` | 0.07 | Demo assumption; each municipality sets its own (e.g. 7.9% in Londerzeel) | [Londerzeel](https://www.londerzeel.be/belasting-aanvullend-op-personenbelasting) |
| `social.rateLow` / `ceiling1` | 20.5% up to 75,024.54 | Main contribution rate | [RSVZ 2026](https://socialsecurity.belgium.be/sites/default/files/content/docs/nl/sociaal-beleid-vorm-geven/zelfstandigen/bijdragennota_2026_tabel_nl.pdf) |
| `social.rateHigh` / `ceiling2` | 14.16% up to 110,562.42 | Second band; nothing above | RSVZ 2026 |
| `social.main` | below 17,374.08: 890.42 per quarter | Main occupation minimum | RSVZ 2026 |
| `social.starter` | up to 8,972.07: 341.30 first quarter, 459.82 next three | Primostarter, first four quarters, on request | [VLAIO starterskorting](https://www.vlaio.be/nl/subsidies-financiering/subsidiedatabank/verlaging-sociale-bijdragen-voor-primostarters-starterskorting) |
| `social.sideJob.threshold` | 1,922.16 | Side job: nothing below, 20.5% of all income above | RSVZ 2026 |
| `social.student` | 8,687.04 and 17,374.08 | Nothing below the first; 20.5% on the part above it; main rules above the second | [VLAIO student-zelfstandige](https://www.vlaio.be/nl/begeleiding-advies/start/je-statuut-als-zelfstandige/statuut-van-student-zelfstandige) |
| `vat.exemptionThreshold` / `tolerance` | 25,000 and 10% | Up to 10% over: exempt until year end; more: VAT during the year | [Forum for the Future, VAT](https://blog.forumforthefuture.be/nl/article/wat-houdt-de-btw-vrijstellingsregeling-voor-kleine-ondernemingen-in/30644) |
| `advancePayments` | 10 Apr, 10 Jul, 12 Oct, 21 Dec 2026, 22 Feb 2027; bonus 3%, 2.5%, 2%, 1.5%, 1% | Advance payment periods | [Practicali](https://www.practicali.be/blog/voorafbetalingen-in-2026) |

**Why 11,180 in the demo file:** the demo starts on the pre-reform value and then runs the rule watch, which proposes 11,550 from the law of 15 July 2026. After you approve, the file holds the real current value. Reset the file to version `2026.0` before each rehearsal.

## `tax-rules.json` (starting version for the demo)

```json
{
  "version": "2026.0",
  "incomeYear": 2026,
  "incomeTax": {
    "brackets": [
      { "upTo": 16720, "rate": 0.25 },
      { "upTo": 29510, "rate": 0.40 },
      { "upTo": 51070, "rate": 0.45 },
      { "upTo": null, "rate": 0.50 }
    ],
    "taxFreeSum": 11180,
    "defaultMunicipalRate": 0.07
  },
  "social": {
    "rateLow": 0.205, "ceiling1": 75024.54,
    "rateHigh": 0.1416, "ceiling2": 110562.42,
    "main": { "minIncome": 17374.08, "minQuarter": 890.42 },
    "starter": { "maxIncome": 8972.07, "firstQuarter": 341.30, "otherQuarters": 459.82 },
    "sideJob": { "threshold": 1922.16 },
    "student": { "threshold": 8687.04, "upper": 17374.08 }
  },
  "vat": { "exemptionThreshold": 25000, "tolerance": 0.10 },
  "advancePayments": [
    { "label": "VA1", "deadline": "2026-04-10", "bonus": 0.03 },
    { "label": "VA2", "deadline": "2026-07-10", "bonus": 0.025 },
    { "label": "VA3", "deadline": "2026-10-12", "bonus": 0.02 },
    { "label": "VA4", "deadline": "2026-12-21", "bonus": 0.015 },
    { "label": "VA5", "deadline": "2027-02-22", "bonus": 0.01 }
  ],
  "changelog": []
}
```

## How the calculation works

1. **Profit** = turnover minus costs.
2. **Social contributions** by status:
   - Main: below 17,374.08 the minimum of 890.42 per quarter; above it 20.5% up to 75,024.54 and 14.16% up to 110,562.42.
   - Starter: up to 8,972.07, 341.30 + 3 × 459.82 = 1,720.76 for the first year; above it, main rules.
   - Side job: nothing below 1,922.16; above it 20.5% of all profit.
   - Student: nothing below 8,687.04; 20.5% on the part above it, up to 17,374.08; above that, main rules.
3. **Taxable business income** = profit minus social contributions (they are deductible).
4. **Income tax** = brackets on total taxable income (salary + business), minus the brackets applied to the tax-free sum, plus the municipal surcharge.
5. **Side job only:** the extra tax caused by the business = tax on salary plus business, minus tax on salary alone. That is what to set aside, because tax on the salary is already withheld.
6. **Set aside** = social contributions + income tax from the business.

### Simplifications (the guidance mentions them)

- Contributions are applied to profit, as Dexxter's own estimate does. Strictly, the base is income after contributions; the fund regularises later.
- Brackets give the combined federal and regional tax; the regional split is ignored.
- Not included: family situation, other deductions, the fund's management fee, the flat-rate cost option, and the entrepreneur deduction (from income year 2027).
- Student: assumes the conditions are met and the exemption was requested. Starter: assumes primostarter conditions are met and the reduction was requested.

## Test cases

Use these to check the Code node after any change.

| Case | Input | Expected |
| --- | --- | --- |
| Side job | turnover 10,000, costs 0, salary 30,000, municipal 7% | social 2,050.00; extra tax 3,827.93; set aside 5,877.93 |
| Student | turnover 10,000, costs 0 | social 269.16; income tax 0 |
| Main, low income | turnover 10,000, costs 0 | social 3,561.68 (890.42 per quarter) |
| Starter | turnover 8,000, costs 0 | social 1,720.76 |
| Main, before reform | turnover 40,000, costs 0 | income tax 8,058.71; set aside 16,258.71 |
| Main, after reform (11,550) | same | income tax 7,959.73; set aside 16,159.73 |
| VAT tolerance | main, turnover 26,000, VAT-exempt | VAT status `tolerance`, 1,000 over |
