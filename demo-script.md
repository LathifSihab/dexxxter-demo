# Demo script (about 8 minutes)

Goal: show Dexxter that the simulator explains numbers its users already ask about, that every number comes from fixed rules, and that rule changes reach users only after an accountant approves.

## Before the meeting

- [ ] Reset `tax-rules.json` to version `2026.0` (tax-free sum 11,180)
- [ ] "Tax simulate and explain" is active; the curl test in `n8n-calculate-and-explain.md` returns `guidanceChecked: true`
- [ ] The dashboard runs on the same laptop and calls n8n on localhost
- [ ] Gmail or Slack is open in a second tab for the approval message
- [ ] A screen recording of a full run is ready, in case the network fails

## 1. The problem (1 minute)

Show two answers from Dexxter's own community:

- To "How much of my side-job profit should I set aside?": "set aside 50%, you will keep 50%."
- To a starter whose discount was missing: "it calculates as if you don't have a discount."

Say: "Dexxter already gives users a number. What they miss is why the number is what it is and what to do next."

## 2. A side job, in Dutch (2 minutes)

Enter:

| Field | Value |
| --- | --- |
| Status | Side job |
| Turnover | 10,000 |
| Costs | 0 |
| Taxable salary | 30,000 |
| Municipal surcharge | 7% |
| Question | Hoeveel moet ik opzij zetten en wanneer betaal ik? |

Expected on screen:

| Item | Amount |
| --- | --- |
| Social contributions | 2,050.00 a year (512.50 a quarter) |
| Extra income tax from the business | 3,827.93 |
| Set aside | 5,877.93 a year (489.83 a month) |

Point at the "how we got here" steps and the Dutch guidance with the next advance payment deadline. Say: "The 50% rule of thumb would have said 5,000. The real figure depends on the salary bracket."

## 3. Same profit, different status (1 minute)

Change only the status, keeping turnover at 10,000 and no salary:

| Status | Social contributions |
| --- | --- |
| Student-entrepreneur | 269.16 |
| Main occupation | 3,561.68 (minimum, 890.42 a quarter) |
| Starter (primostarter) | turnover 8,000: 1,720.76 |

Say: "This is the confusion behind many community questions: the status changes everything."

## 4. Why the numbers can be trusted (1 minute)

Open the workflow in n8n and show three nodes:

- **Calculate:** fixed rules from one file, so the same input always gives the same output.
- **Explain:** Claude only explains.
- **Check numbers:** if Claude writes an amount that is not in the calculation, the user sees the plain steps instead.

Optional: pin a fake Claude answer containing "€ 6.000" on the Explain node and run it, to show the rejection.

## 5. A rule change, live (2 minutes)

1. Run main occupation, turnover 40,000, costs 0. Expected: income tax 8,058.71, set aside 16,258.71, rules version `2026.0`.
2. Run "Tax rule watch". Show the approval message: tax-free sum 11,180 → 11,550, with the quote from the July 2026 law.
3. Click **Approve**.
4. Run the same case again. Expected: income tax 7,959.73, set aside 16,159.73, rules version `2026.1`, which is 98.98 less tax.

Say: "Nobody touched the calculator. The rules changed in one file, after the accountant approved, and every user gets the new numbers on their next visit."

## 6. Close (1 minute)

- Phase 1 needs no access to Dexxter's systems: it can run as a public page on dexxter.be.
- The same rules file and explanations can later sit behind the in-app estimate.
- Ask: "Would Giel review the 2026 rules file with us?"

## If something goes wrong

| Problem | Fallback |
| --- | --- |
| Claude is slow or fails | The dashboard still shows the numbers and the steps; say the explanation layer is optional |
| ngrok or the network fails | Use localhost, or play the recording |
| Approval message doesn't arrive | Open `{{ $execution.resumeUrl }}` from the Wait node, or show the recording |
