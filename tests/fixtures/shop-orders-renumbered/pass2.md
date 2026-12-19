# Test report

Invented: acme's shop, search your orders ten at a time.

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "id": "T1",
   "name": "Typed markup shows as text in the results heading",
   "via": "ui",
   "did": "Orders page, searched for <b>lamp</b>",
   "expected": "the heading reads Results for <b>lamp</b> as typed",
   "actual": "the heading reads it as typed",
   "seen": "The heading showed the typed tags as text",
   "result": "pass",
   "screenshots": [
    "test-shots/T1-1-heading.png"
   ],
   "checks": [
    {
     "what": "the heading shows the typed tags as text",
     "result": "pass"
    }
   ]
  },
  {
   "id": "T2",
   "name": "Older on the last full page of results leads nowhere",
   "via": "ui",
   "did": "Orders page, searched for lamp (20 matches), paged to the end, pressed Older",
   "expected": "Older is hidden on the last full page",
   "actual": "Older shows and opens an empty page 3",
   "seen": "Older was still there on the last full page and opened an empty page",
   "result": "fail",
   "screenshots": [
    "test-shots/T2-1-page2.png"
   ],
   "checks": [
    {
     "what": "Older is hidden on the last full page",
     "result": "fail"
    }
   ]
  },
  {
   "id": "X1",
   "name": "Searching with a percent sign matches only orders with one",
   "via": "api",
   "did": "GET /orders/search?q=%25",
   "expected": "only orders whose note has a percent sign",
   "actual": "only orders 7 and 42 came back",
   "result": "pass",
   "checks": [
    {
     "what": "only orders with a percent sign come back",
     "result": "pass"
    }
   ]
  }
 ]
}
```
