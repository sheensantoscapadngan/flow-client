# Review comment drafts

Change a comment's wording in the `body` fields of the JSON block; flow posts what is there. The text above the block is only for reading.

## calc.js:2 (BUG-1)

An empty list makes `average` divide by zero, so new accounts see **NaN** on the dashboard. Could we return 0 (or null and render a dash) when `xs` is empty?

## calc.js:25 (CDX-1)

This switches rounding from half up to half even (2.5 becomes 2). Is that intended? Customers reconcile monthly reports against these numbers.

## general (IMP-1)

`reports/monthly.js` and `export.js` still call `average(xs, 2)`. The precision argument is ignored now, so those exports gain two decimals. Update the callers, or keep accepting the argument?
```json
{
 "triage": "e94db011ad95d0cd",
 "comments": [
  {
   "ids": [
    "BUG-1"
   ],
   "file": "calc.js",
   "line": 2,
   "body": "An empty list makes `average` divide by zero, so new accounts see **NaN** on the dashboard. Could we return 0 (or null and render a dash) when `xs` is empty?"
  },
  {
   "ids": [
    "CDX-1"
   ],
   "file": "calc.js",
   "line": 25,
   "body": "This switches rounding from half up to half even (2.5 becomes 2). Is that intended? Customers reconcile monthly reports against these numbers."
  },
  {
   "ids": [
    "IMP-1"
   ],
   "file": null,
   "line": null,
   "body": "`reports/monthly.js` and `export.js` still call `average(xs, 2)`. The precision argument is ignored now, so those exports gain two decimals. Update the callers, or keep accepting the argument?"
  }
 ]
}
```
