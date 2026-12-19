# Tests

## Findings

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "id": "T1",
   "name": "A report's times show in the viewer's timezone",
   "via": "ui",
   "result": "pass",
   "kind": "change",
   "main": true,
   "did": "Set tester@example.com's timezone to New York, then opened the weekly orders report.",
   "expected": "Every time on the report is New York time, and the report says so.",
   "actual": "The 14:00 UTC run showed as 9:00 AM; the header read Times in New York time.",
   "screenshots": [
    "test-shots/T1-1-new-york.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Each time on the report is in the viewer's timezone",
     "result": "pass",
     "seen": "The run at 14:00 UTC showed as 9:00 AM for a viewer in New York",
     "shot": "test-shots/T1-1-new-york.png"
    },
    {
     "id": "c2",
     "what": "The report says which timezone its times are in",
     "result": "pass",
     "seen": "The header read Times in New York time",
     "shot": "test-shots/T1-1-new-york.png"
    }
   ]
  },
  {
   "id": "T2",
   "name": "A viewer with no timezone set sees UTC, and is told so",
   "via": "ui",
   "result": "pass",
   "kind": "change",
   "did": "Cleared the timezone of tester@example.com and opened the same report.",
   "expected": "Times in UTC, labelled, with a way to set a timezone.",
   "actual": "The run showed as 14:00 with Times in UTC and Set your timezone beside it.",
   "screenshots": [
    "test-shots/T2-1-utc.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "With no timezone set, times are in UTC",
     "result": "pass",
     "seen": "The same run showed as 14:00 with no timezone set",
     "shot": "test-shots/T2-1-utc.png"
    },
    {
     "id": "c2",
     "what": "The report offers to set a timezone",
     "result": "pass",
     "seen": "Set your timezone sat beside Times in UTC",
     "shot": "test-shots/T2-1-utc.png"
    }
   ]
  }
 ]
}
```
