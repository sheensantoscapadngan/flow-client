# Tests

## Findings

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "id": "T1",
   "result": "pass",
   "kind": "change",
   "main": true,
   "checks": [
    {
     "id": "c1",
     "what": "The average page shows the mean of the numbers entered",
     "result": "pass",
     "seen": "The average page showed the mean of the numbers entered",
     "shot": "test-shots/T1-1-end.png"
    }
   ]
  },
  {
   "id": "T2",
   "result": "pass",
   "kind": "change",
   "exchanges": [
    {
     "kind": "cli",
     "request": "node -e \"console.log(require('./calc').average([]))\"",
     "status": 0,
     "response": "NaN"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "average() takes an empty list without throwing",
     "result": "pass",
     "seen": "average([]) returned NaN and nothing threw",
     "exchange": 0
    }
   ]
  }
 ]
}
```
