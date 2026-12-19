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
   "name": "An admin imports members from a CSV and sees what was skipped",
   "via": "ui",
   "result": "pass",
   "kind": "change",
   "main": true,
   "did": "Signed in as admin@acme.test, opened Members, chose Import CSV and uploaded a file of four people, one without an email.",
   "expected": "Three people become members; the dialog says one row was skipped, and why.",
   "actual": "3 added, row 4 skipped: no email.",
   "screenshots": [
    "test-shots/T1-1-imported.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Each row with an email becomes a member",
     "result": "pass",
     "seen": "Three people from the file were added to Members",
     "shot": "test-shots/T1-1-imported.png"
    },
    {
     "id": "c2",
     "what": "A row without an email is skipped, and the dialog says which and why",
     "result": "pass",
     "seen": "The dialog said row 4 was skipped because it has no email",
     "shot": "test-shots/T1-1-imported.png"
    }
   ]
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T2",
   "name": "Someone already a member is not added twice",
   "via": "api",
   "result": "pass",
   "kind": "change",
   "did": "Imported a file of three people, one of them already a member.",
   "expected": "Two are added; the one already a member is skipped.",
   "actual": "added 2, skipped 1 (already a member).",
   "screenshots": [],
   "exchanges": [
    {
     "kind": "http",
     "request": "POST /api/members/import\nCookie: <hidden>\nContent-Type: text/csv\n\nname,email,role\nTess Tester,tester@example.com,member\nAda Lovelace,ada@acme.dev,admin\nSam Shop,sam@shop.example.com,member",
     "status": 200,
     "response": "HTTP/1.1 200 OK\nContent-Type: application/json\n\n{\n  \"added\": 2,\n  \"skipped\": [{\"row\": 2, \"why\": \"already a member\"}]\n}"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Someone already a member is skipped, not added twice",
     "result": "pass",
     "seen": "The import added two people and skipped the one already a member",
     "exchange": 0
    }
   ]
  }
 ]
}
```
