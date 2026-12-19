# Tests

## Findings

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T1",
   "name": "A shop owner downloads every order as a CSV",
   "via": "ui",
   "result": "pass",
   "kind": "change",
   "main": true,
   "did": "Signed in as owner@shop.example.com, opened Orders and chose Export CSV.",
   "expected": "A CSV file downloads with every order of the shop, the newest first.",
   "actual": "The file downloaded with all 312 orders, the newest first.",
   "screenshots": [
    "test-shots/T1-1-export.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Export CSV sits beside the filters on the orders page",
     "result": "pass",
     "seen": "Export CSV sat beside the date filter on the orders page",
     "shot": "test-shots/T1-1-export.png"
    },
    {
     "id": "c2",
     "what": "The file holds every order of the shop, the newest first",
     "result": "pass",
     "seen": "The file downloaded with all 312 orders, the newest first",
     "shot": "test-shots/T1-1-export.png"
    }
   ]
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T2",
   "name": "The export keeps the page's filters",
   "via": "api",
   "result": "pass",
   "kind": "change",
   "did": "Asked for the export with Shipped picked on the orders page.",
   "expected": "Only shipped orders are in the file.",
   "actual": "128 rows, every one shipped.",
   "screenshots": [],
   "exchanges": [
    {
     "kind": "http",
     "request": "GET /api/orders/export?status=shipped\nCookie: <hidden>",
     "status": 200,
     "response": "HTTP/1.1 200 OK\nContent-Type: text/csv\nContent-Disposition: attachment; filename=\"orders.csv\"\n\norder,placed,status,total\n312,2026-12-18,shipped,48.00\n309,2026-12-17,shipped,12.50\n... 126 more rows"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Only the orders the filters show are in the file",
     "result": "pass",
     "seen": "With Shipped picked, the file held only the 128 shipped orders",
     "exchange": 0
    }
   ]
  }
 ]
}
```
