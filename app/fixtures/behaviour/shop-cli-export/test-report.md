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
     "ms": 1060.0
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
     "ms": 830.0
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
     "ms": 70.0
    }
   ],
   "states_seen": [
    "error"
   ]
  },
  {
   "id": "T4",
   "name": "With JSON, --status keeps only the orders in that status",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --status paid",
   "expected": "--status keeps only the orders in that status",
   "actual": "Only the two paid orders were printed, ABC-101 and ABC-103",
   "result": "pass",
   "checks": [
    {
     "id": "c1",
     "what": "--status keeps only the orders in that status",
     "result": "pass",
     "seen": "Only the two paid orders were printed, ABC-101 and ABC-103",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T4-status.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 830.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T5",
   "name": "With JSON, --since keeps the orders placed on or after that day",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --since 2026-12-05",
   "expected": "--since keeps the orders placed on or after that day",
   "actual": "Only ABC-103, placed on 10 December, was printed",
   "result": "pass",
   "checks": [
    {
     "id": "c1",
     "what": "--since keeps the orders placed on or after that day",
     "result": "pass",
     "seen": "Only ABC-103, placed on 10 December, was printed",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T5-since.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 840.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T6",
   "name": "With JSON, --email keeps one customer's orders",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --email ada@example.com",
   "expected": "--email keeps one customer's orders",
   "actual": "Only ada@example.com's order, ABC-102, was printed",
   "result": "pass",
   "checks": [
    {
     "id": "c1",
     "what": "--email keeps one customer's orders",
     "result": "pass",
     "seen": "Only ada@example.com's order, ABC-102, was printed",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T6-email.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 840.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T7",
   "name": "With JSON, --limit prints at most that many orders",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --limit 2",
   "expected": "--limit prints at most that many orders",
   "actual": "The first two orders were printed, ABC-101 and ABC-102",
   "result": "pass",
   "checks": [
    {
     "id": "c1",
     "what": "--limit prints at most that many orders",
     "result": "pass",
     "seen": "The first two orders were printed, ABC-101 and ABC-102",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T7-limit.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 850.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T8",
   "name": "With JSON, --sort total orders them by their total, smallest first",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --sort total",
   "expected": "--sort total orders them by their total, smallest first",
   "actual": "The orders came smallest total first: 7.25, 18.5, then 42.0",
   "result": "pass",
   "checks": [
    {
     "id": "c1",
     "what": "--sort total orders them by their total, smallest first",
     "result": "pass",
     "seen": "The orders came smallest total first: 7.25, 18.5, then 42.0",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T8-sort.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 860.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T9",
   "name": "With JSON, --fields prints only the fields asked for",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --fields order,total",
   "expected": "--fields prints only the fields asked for",
   "actual": "Asking for the order and the total only still printed each order's email too",
   "result": "fail",
   "why": "--fields is applied to CSV only: the JSON keeps every field",
   "checks": [
    {
     "id": "c1",
     "what": "--fields prints only the fields asked for",
     "result": "fail",
     "seen": "Asking for the order and the total only still printed each order's email too",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T9-fields.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 850.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T10",
   "name": "With JSON, --quiet prints the orders and nothing else",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --quiet",
   "expected": "--quiet prints the orders and nothing else",
   "actual": "Only the JSON was printed: no progress line and no summary",
   "result": "pass",
   "checks": [
    {
     "id": "c1",
     "what": "--quiet prints the orders and nothing else",
     "result": "pass",
     "seen": "Only the JSON was printed: no progress line and no summary",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T10-quiet.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 850.0
    }
   ],
   "states_seen": [
    "success"
   ]
  },
  {
   "id": "T11",
   "name": "With JSON, A filter that matches nothing prints an empty list, not an error",
   "via": "cli",
   "kind": "change",
   "question": "behaves",
   "proves": [
    "A4"
   ],
   "did": "Ran shop orders export --format json --status shipped",
   "expected": "A filter that matches nothing prints an empty list, not an error",
   "actual": "No order is shipped: it printed an empty list, [], and ended without an error",
   "result": "pass",
   "checks": [
    {
     "id": "c1",
     "what": "A filter that matches nothing prints an empty list, not an error",
     "result": "pass",
     "seen": "No order is shipped: it printed an empty list, [], and ended without an error",
     "exchange": 0,
     "step": 0
    }
   ],
   "exchanges": [
    {
     "kind": "cli",
     "cast": "test-casts/T11-none.cast"
    }
   ],
   "steps": [
    {
     "name": "Run the export",
     "ms": 840.0
    }
   ],
   "states_seen": [
    "success"
   ]
  }
 ]
}
```
