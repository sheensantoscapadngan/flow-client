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
   "name": "The dashboard turns dark when someone picks Dark",
   "via": "ui",
   "result": "pass",
   "kind": "change",
   "main": true,
   "did": "Opened Settings, Appearance, picked Dark, then opened Overview.",
   "expected": "Appearance offers Light, Dark and Match system; with Dark, the dashboard is dark and readable.",
   "actual": "Dark dashboard, every number readable.",
   "screenshots": [
    "test-shots/T1-1-appearance.png",
    "test-shots/T1-2-dark.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Appearance offers Light, Dark and Match system",
     "result": "pass",
     "seen": "Appearance listed Light, Dark and Match system, with Match system picked",
     "shot": "test-shots/T1-1-appearance.png"
    },
    {
     "id": "c2",
     "what": "With Dark picked, the dashboard is dark and its text readable",
     "result": "pass",
     "seen": "The dashboard turned dark, every number on it still readable",
     "shot": "test-shots/T1-2-dark.png"
    }
   ]
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T2",
   "name": "With Match system, the dashboard follows the computer",
   "via": "ui",
   "result": "pass",
   "kind": "change",
   "did": "Left Match system picked and switched the computer to its dark setting.",
   "expected": "The dashboard turns dark at once, with no reload.",
   "actual": "Turned dark at once.",
   "screenshots": [
    "test-shots/T2-1-follows.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "The dashboard follows the computer's setting with no reload",
     "result": "pass",
     "seen": "The dashboard turned dark as soon as the computer did, with no reload",
     "shot": "test-shots/T2-1-follows.png"
    }
   ]
  }
 ]
}
```
