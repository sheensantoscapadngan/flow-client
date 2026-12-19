# Test report (the first pass, numbered differently)

Invented: acme's shop, search your orders ten at a time.

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "id": "T1",
   "name": "Search finds orders by a word in their note",
   "via": "ui",
   "did": "Orders page, typed lamp in the search box and pressed Enter",
   "expected": "only orders whose note says lamp, under a heading Results for lamp",
   "actual": "the ten newest of 20 lamp orders, 42 down to 24, listed under Results for lamp",
   "result": "pass"
  },
  {
   "id": "T2",
   "name": "Results come ten at a time, newest first",
   "via": "ui",
   "did": "searched for mug (24 matches), read page 1, pressed Older",
   "expected": "ten newest first, then the next ten",
   "actual": "orders 24 to 15, then 14 to 5",
   "result": "pass"
  },
  {
   "id": "T3",
   "name": "Older on the last full page leads nowhere",
   "via": "ui",
   "did": "searched for lamp (20 matches), pressed Older on page 2",
   "expected": "Older is hidden",
   "actual": "Older shows",
   "result": "fail"
  },
  {
   "id": "T4",
   "name": "Typed markup shows as text in the results heading",
   "via": "ui",
   "did": "searched for <b>lamp</b>",
   "expected": "tags as typed",
   "actual": "tags as typed",
   "result": "pass"
  },
  {
   "id": "T5",
   "name": "A search for a percent sign matches only orders with one",
   "via": "api",
   "did": "GET /orders/search?q=%25 and ?q=_",
   "expected": "only orders whose note has that sign",
   "actual": "orders 7 and 42 for %, order 9 for _",
   "result": "pass"
  },
  {
   "id": "T6",
   "name": "The orders API gives the next page's cursor",
   "via": "api",
   "did": "GET /orders/search?q=lamp, then the cursor it gave, to the end",
   "expected": "a cursor on every page but the last",
   "actual": "page 2 of 2 still has a cursor; it returns []",
   "result": "fail"
  },
  {
   "id": "X1",
   "name": "Opening an order from the list still shows its details",
   "via": "ui",
   "did": "Orders page, opened order 42, pressed Print",
   "expected": "its details, and the print dialog",
   "actual": "details shown; Print did nothing",
   "result": "fail"
  },
  {
   "id": "X2",
   "name": "The orders list without a search still pages by date",
   "via": "ui",
   "did": "Orders page, no search, pressed Older twice",
   "expected": "ten at a time by date, as before",
   "actual": "pages by date as before",
   "result": "pass"
  },
  {
   "id": "H1",
   "name": "Search works signed in with a real shopper's account",
   "via": "ui",
   "did": "not run",
   "expected": "the same results for a real account",
   "actual": "needs a real account's login",
   "result": "needs-you"
  }
 ]
}
```
