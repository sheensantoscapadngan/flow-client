# Findings

## calc.js

### BUG-1 (high): average() returns NaN for an empty list
- **Key:** BUG-1@69097f
- **Kind:** judgment
- **Line:** 2
- **Validation:** valid. checked caller validation at calc.js:2
- **Likelihood:** everyday use: any account without orders opens the dashboard
- **Impact:** moderate: a NaN on the main dashboard, no data lost
- **Problem:** average divides the sum by xs.length, which is 0 for an empty list, so the dashboard shows NaN.
- **Fix:** Return 0 (or null, and show a dash) before dividing when the list is empty.

### CDX-1 (medium): Rounding moved from half up to half even
- **Key:** CDX-1@c16a1c
- **Kind:** judgment
- **Line:** 2
- **Validation:** valid. checked caller validation at calc.js:2
- **Likelihood:** everyday use: every report with a .5 average
- **Impact:** moderate: numbers change by a cent; finance may notice
- **Problem:** The new toFixed path rounds 2.5 to 2; reports that customers reconcile against used to show 3.
- **Fix:** Keep Math.round for display, or confirm with finance that half even is intended.

### IMP-1 (low): Two callers still pass the old precision argument
- **Key:** IMP-1@95965f
- **Kind:** defect
- **Line:** 2
- **Validation:** valid. checked caller validation at calc.js:2
- **Likelihood:** everyday use: the monthly export runs nightly
- **Impact:** moderate: exports gain two extra decimals
- **Problem:** reports/monthly.js and export.js call average(xs, 2); the argument is now ignored, so they get 4 decimals.
- **Fix:** Update both callers or keep accepting the argument.

### ROB-1 (low): A very long list can lose precision in the running sum
- **Key:** ROB-1@e7ee3f
- **Kind:** defect
- **Line:** 2
- **Validation:** valid. checked caller validation at calc.js:2
- **Likelihood:** contrived: needs millions of rows; reports cap at 10,000
- **Impact:** minor: a rounding difference in the last digit
- **Problem:** Summing millions of large floats accumulates rounding error; reports are capped at 10,000 rows today.
- **Fix:** Use a compensated sum if the cap is ever lifted.

### SEC-1 (low): Report title puts the user's name into HTML unescaped
- **Key:** SEC-1@cd3500
- **Kind:** defect
- **Line:** 25
- **Validation:** valid. checked caller validation at calc.js:2
- **Likelihood:** realistic but uncommon: names are user-editable and reports are shared
- **Impact:** serious: script runs for everyone who opens the report
- **Problem:** A name like <img onerror=...> runs script on the shared report page.
- **Fix:** Escape the name with the existing escapeHtml helper.

### CON-1 (low): New helper is snake_case in a camelCase file
- **Key:** CON-1@87c03d
- **Kind:** cleanup
- **Line:** 25
- **Validation:** valid. checked caller validation at calc.js:2
- **Problem:** sum_values breaks the file's naming; the linter's rule is off for this folder, so nothing flags it.
- **Fix:** Rename to sumValues.

### UX-1 (low): The empty-state text may not be translated
- **Key:** UX-1@4d4dac
- **Kind:** judgment
- **Line:** 25
- **Validation:** unsure. checked caller validation at calc.js:2
- **Problem:** "No data yet" is a literal; other strings on this page go through t(), but this page might be English-only.
- **Fix:** Wrap it in t() if the page is translated.

### QUA-1 (low): Rounding logic is now duplicated in two functions
- **Key:** QUA-1@e53d2b
- **Kind:** cleanup
- **Line:** 25
- **Validation:** valid. checked caller validation at calc.js:2
- **Problem:** average and median each format with toFixed(2) the same way.
- **Fix:** Move the formatting into one helper.
