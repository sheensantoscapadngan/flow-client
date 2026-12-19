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
   "name": "A declined payment is tried again, and the invoice says when",
   "via": "ui",
   "result": "pass",
   "kind": "change",
   "main": true,
   "did": "Paid the December invoice of shop.example.com with a test card that declines, then opened Billing.",
   "expected": "The invoice says the payment failed and when the card is tried next.",
   "actual": "Payment failed, next try on 23 Dec.",
   "screenshots": [
    "test-shots/T1-1-invoice.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "The invoice says the payment failed and when the card is tried next",
     "result": "pass",
     "seen": "The December invoice read Payment failed, with the next try on 23 Dec",
     "shot": "test-shots/T1-1-invoice.png"
    }
   ]
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T2",
   "name": "The retry job pays once the card works, and gives up after three declines",
   "via": "command",
   "result": "pass",
   "kind": "change",
   "did": "Swapped in a card that pays for one shop, kept a declining card for another, and ran the retry job for each try.",
   "expected": "The working card pays on its next try; the other invoice is marked unpaid after its third decline, and its owner emailed.",
   "actual": "Paid on try 2; the other marked unpaid after try 3, owner emailed.",
   "screenshots": [],
   "exchanges": [
    {
     "kind": "cli",
     "request": "npm run jobs:run -- billing-retries --date 2026-12-27",
     "status": 0,
     "response": "billing-retries: 2 invoices due\n  December, shop.example.com: paid on try 2\n  December, build-box.example.com: declined on try 3, marked unpaid, owner emailed\ndone in 1.2s"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "A card that works again pays on the next try",
     "result": "pass",
     "seen": "The December invoice was paid on its second try",
     "exchange": 0
    },
    {
     "id": "c2",
     "what": "After a third decline the invoice is marked unpaid and the owner is emailed",
     "result": "pass",
     "seen": "After a third decline the invoice was marked unpaid and its owner was emailed",
     "exchange": 0
    }
   ]
  },
  {
   "note": "",
   "file": null,
   "line": null,
   "id": "T3",
   "name": "A declined card's invoice says when it is tried next, through the API",
   "via": "api",
   "result": "pass",
   "kind": "change",
   "did": "Read the December invoice of shop.example.com through the API after its card was declined.",
   "expected": "The invoice answers that it is being retried, and when.",
   "actual": "retrying, next try 2026-12-23, 2 tries left",
   "screenshots": [],
   "exchanges": [
    {
     "kind": "http",
     "http": "test-http/T3-invoice.http"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "The invoice's answer says the card is tried again, and when",
     "result": "pass",
     "seen": "The invoice answered that it is being retried on 23 Dec, with two tries left",
     "exchange": 0,
     "before": "B1"
    }
   ]
  }
 ]
}
```
