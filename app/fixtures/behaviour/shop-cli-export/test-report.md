# Tests

## Findings

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "id": "T1",
   "name": "Orders export as JSON from the command line",
   "via": "cli",
   "kind": "change",
   "main": true,
   "did": "Ran shop orders export --format json in the repository, and on the base branch before it",
   "expected": "Every order is printed as JSON with its total, and the command ends without an error",
   "actual": "3 orders as a JSON list; exit 0. On the base branch: unknown format 'json', exit 2",
   "seen": "The export printed the three orders as JSON, each with its total; before the change it refused the format",
   "result": "pass",
   "question": "behaves",
   "proves": [
    "A1"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Every order is printed as JSON with its total",
     "result": "pass",
     "seen": "The export printed the three orders as JSON, each with its total as a number",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T1-json.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 990.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T2",
   "name": "The CSV export is as it was",
   "via": "cli",
   "kind": "existing",
   "did": "Ran shop orders export with no format",
   "expected": "The same CSV as before: a header and one line per order",
   "actual": "order,email,total and 3 lines; exit 0",
   "result": "pass",
   "question": "behaves",
   "proves": [
    "A2"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "The export without a format is still CSV",
     "result": "pass",
     "seen": "Without a format the export printed the same CSV, a header and one line per order",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T2-csv.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 810.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T3",
   "name": "An unknown format names the ones there are",
   "via": "cli",
   "kind": "change",
   "did": "Ran shop orders export --format xml, and on the base branch before it",
   "expected": "It is refused with a message naming csv and json, and exit code 2",
   "actual": "unknown format 'xml' (use csv or json); exit 2. On the base branch: (use csv)",
   "result": "pass",
   "question": "feels",
   "proves": [
    "A3"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "An unknown format is refused, naming csv and json",
     "result": "pass",
     "seen": "Asking for xml was refused with a message that names csv and json; before it named csv only",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T3-unknown.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 140.0
    }
   ],
   "states_seen": [
    "error"
   ]
  }
 ]
}
```
