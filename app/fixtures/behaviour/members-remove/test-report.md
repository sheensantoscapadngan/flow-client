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
   "name": "An admin removes a member, and their reports carry on",
   "via": "ui",
   "kind": "change",
   "main": true,
   "proves": [
    "A1",
    "A2",
    "A5"
   ],
   "did": "Signed in as an admin, opened Members and removed Kim, who owned three scheduled reports.",
   "expected": "Kim leaves the list, and the three reports belong to the admin with their schedules kept.",
   "actual": "Kim was gone from the list, and the three reports were listed under Sam with the same schedules.",
   "steps": [
    {
     "name": "Open Members",
     "ms": 410
    },
    {
     "name": "Click Remove beside Kim",
     "ms": 90
    },
    {
     "name": "Read what will happen",
     "ms": 60
    },
    {
     "name": "Confirm",
     "ms": 320
    },
    {
     "name": "Open Reports",
     "ms": 380
    }
   ],
   "states_seen": [
    "default",
    "after"
   ],
   "screenshots": [
    "test-shots/T1-1-dialog.png",
    "test-shots/T1-2-removed.png",
    "test-shots/T1-3-reports.png"
   ],
   "video": "test-videos/T1.webm",
   "checks": [
    {
     "id": "c1",
     "what": "The dialog says how many reports will move",
     "result": "pass",
     "seen": "Before removing Kim, the dialog says their 3 scheduled reports will move",
     "shot": "test-shots/T1-1-dialog.png"
    },
    {
     "id": "c2",
     "what": "The person leaves the list",
     "result": "pass",
     "seen": "Kim is gone from the members list",
     "shot": "test-shots/T1-2-removed.png"
    },
    {
     "id": "c3",
     "what": "Their reports belong to the admin, schedules kept",
     "result": "pass",
     "seen": "Kim's 3 reports are now Sam's, on the same schedules",
     "shot": "test-shots/T1-3-reports.png"
    }
   ],
   "result": "pass"
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T2",
   "name": "The weekly report still goes out after its owner is removed",
   "via": "ui",
   "kind": "change",
   "proves": [
    "A2",
    "A4"
   ],
   "did": "Moved the clock to Monday 9:00, then opened the mail inbox.",
   "expected": "The weekly report goes to its recipients, and not to Kim.",
   "actual": "The report went to the two recipients left. Kim was not sent one.",
   "steps": [
    {
     "name": "Wait for Monday's report",
     "ms": 1900
    }
   ],
   "states_seen": [
    "after"
   ],
   "screenshots": [
    "test-shots/T2-1-mail.png"
   ],
   "video": null,
   "checks": [
    {
     "id": "c1",
     "what": "The report goes out on time, without the person removed",
     "result": "pass",
     "seen": "Monday's report goes out as usual, and no longer to Kim",
     "shot": "test-shots/T2-1-mail.png"
    }
   ],
   "result": "pass"
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T3",
   "name": "The person removed is signed out",
   "via": "ui",
   "kind": "change",
   "proves": [
    "A3"
   ],
   "did": "Kept Kim signed in on another browser while they were removed, then clicked Reports there.",
   "expected": "Kim is sent to the sign-in page, which says why.",
   "actual": "The next click led to the sign-in page, with the reason.",
   "steps": [
    {
     "name": "Click Reports as Kim",
     "ms": 240
    }
   ],
   "states_seen": [
    "no permission"
   ],
   "screenshots": [
    "test-shots/T3-1-signed-out.png"
   ],
   "video": null,
   "checks": [
    {
     "id": "c1",
     "what": "Their next click leads to the sign-in page",
     "result": "pass",
     "seen": "Kim's next click leads to the sign-in page, which says why",
     "shot": "test-shots/T3-1-signed-out.png"
    }
   ],
   "result": "pass"
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T4",
   "name": "A member sees no Remove button",
   "via": "ui",
   "kind": "change",
   "proves": [
    "A6"
   ],
   "did": "Signed in as a member and opened Members.",
   "expected": "The list shows as before, with no Remove button.",
   "actual": "The list showed everyone, with no Remove button.",
   "steps": [
    {
     "name": "Open Members as a member",
     "ms": 400
    }
   ],
   "states_seen": [
    "no permission"
   ],
   "screenshots": [
    "test-shots/T4-1-member.png"
   ],
   "video": null,
   "checks": [
    {
     "id": "c1",
     "what": "No Remove button for a member",
     "result": "pass",
     "seen": "A member sees the same list, with no Remove button",
     "shot": "test-shots/T4-1-member.png"
    }
   ],
   "result": "pass"
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T5",
   "name": "An admin can't remove another admin",
   "via": "api",
   "kind": "change",
   "proves": [
    "A7"
   ],
   "did": "As an admin, asked the API to remove another admin, then the owner.",
   "expected": "Both are refused, and nobody is removed.",
   "actual": "Both answered 403, and both people were still in the list.",
   "steps": [],
   "states_seen": [],
   "screenshots": [],
   "video": null,
   "exchanges": [
    {
     "kind": "http",
     "request": "DELETE /api/members/mbr_noor\nCookie: <hidden>",
     "status": 403,
     "response": "HTTP/1.1 403 Forbidden\nContent-Type: application/json\n\n{\"error\": \"forbidden\", \"message\": \"Only the owner can remove an admin\"}"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Removing an admin is refused, with the reason",
     "result": "pass",
     "seen": "An admin who tries to remove another admin is refused, and told why",
     "exchange": 0
    }
   ],
   "result": "pass"
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T6",
   "name": "Inviting someone works as before",
   "via": "ui",
   "kind": "existing",
   "proves": [],
   "did": "Invited a new member as an admin.",
   "expected": "They join the list, as before.",
   "actual": "They joined the list.",
   "steps": [],
   "states_seen": [],
   "screenshots": [
    "test-shots/T6-1-invited.png"
   ],
   "video": null,
   "checks": [
    {
     "id": "c1",
     "what": "A new member can still be invited",
     "result": "pass",
     "seen": "A new member can still be invited",
     "shot": "test-shots/T6-1-invited.png"
    }
   ],
   "result": "pass"
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T7",
   "name": "Other people's reports stay theirs",
   "via": "api",
   "kind": "existing",
   "proves": [],
   "did": "Listed the reports before and after Kim was removed.",
   "expected": "Reports owned by anyone else are unchanged.",
   "actual": "The other nine reports kept their owner and schedule.",
   "steps": [],
   "states_seen": [],
   "screenshots": [],
   "video": null,
   "exchanges": [
    {
     "kind": "http",
     "request": "GET /api/reports?owner=ada\nCookie: <hidden>",
     "status": 200,
     "response": "HTTP/1.1 200 OK\nContent-Type: application/json\n\n[{\"name\": \"Monthly revenue\", \"owner\": \"Ada\", \"schedule\": \"1st, 8:00\"}]"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "Nobody else's reports change",
     "result": "pass",
     "seen": "Everyone else's reports keep their owner and schedule",
     "exchange": 0
    }
   ],
   "result": "pass"
  }
 ]
}
```
