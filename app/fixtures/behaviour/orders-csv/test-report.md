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
     "response": "0"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "average() of an empty list returns 0 without throwing",
     "result": "pass",
     "seen": "average([]) returned 0 and nothing threw",
     "exchange": 0
    }
   ]
  }
 ]
}
```
