# Test report

Invented: acme's shop, search your orders ten at a time.

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "id": "T1",
   "name": "Search finds orders by a word in their note",
   "via": "ui",
   "kind": "change",
   "main": true,
   "did": "Orders page, typed lamp in the search box and pressed Enter",
   "expected": "only orders whose note says lamp, under a heading Results for lamp",
   "actual": "the ten newest of 20 lamp orders, 42 down to 24, listed under Results for lamp",
   "result": "pass",
   "parts": [
    "src/orders/search.js::searchOrders",
    "src/orders/OrdersPage.jsx::OrdersPage"
   ],
   "screenshots": [
    "test-shots/T1-1-orders.png",
    "test-shots/T1-2-results.png"
   ],
   "steps": [
    {
     "name": "Open the orders page",
     "ms": 640
    },
    {
     "name": "Run the search",
     "ms": 3400
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "the search box is on the orders page",
     "result": "pass",
     "seen": "The orders page opened with a search box above the list",
     "shot": "test-shots/T1-1-orders.png",
     "step": 0
    },
    {
     "id": "c2",
     "what": "only orders whose note says lamp are listed",
     "result": "pass",
     "seen": "Searching for lamp listed the ten newest lamp orders, 42 down to 24, each with lamp in its note",
     "shot": "test-shots/T1-2-results.png",
     "step": 1,
     "input": "lamp"
    }
   ]
  },
  {
   "id": "T2",
   "name": "Results come ten at a time, newest first",
   "via": "ui",
   "kind": "change",
   "did": "searched for mug (24 matches), read page 1, pressed Older",
   "expected": "ten newest first, then the next ten",
   "actual": "orders 24 to 15, then 14 to 5",
   "result": "pass",
   "parts": [
    "src/orders/search.js::searchOrders",
    "src/orders/OrdersPage.jsx::Pager"
   ],
   "screenshots": [
    "test-shots/T2-1-page1.png",
    "test-shots/T2-2-page2.png"
   ],
   "steps": [
    {
     "name": "Search for mug",
     "ms": 820
    },
    {
     "name": "Open page 2",
     "ms": 410
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "page 1 shows the ten newest matches",
     "result": "pass",
     "seen": "Page 1 showed orders 24 to 15, newest first",
     "shot": "test-shots/T2-1-page1.png",
     "step": 0,
     "input": "mug"
    },
    {
     "id": "c2",
     "what": "Older opens the next ten",
     "result": "pass",
     "seen": "Older opened page 2 with orders 14 to 5",
     "shot": "test-shots/T2-2-page2.png",
     "step": 1
    }
   ]
  },
  {
   "id": "T3",
   "name": "Typed markup shows as text in the results heading",
   "via": "ui",
   "kind": "change",
   "did": "searched for <b>lamp</b>",
   "expected": "the heading shows the tags as typed",
   "actual": "Results for <b>lamp</b>, tags shown as text",
   "result": "pass",
   "parts": [
    "src/orders/Heading.jsx::ResultsHeading"
   ],
   "screenshots": [
    "test-shots/T3-1-heading.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "the heading shows typed tags as text",
     "result": "pass",
     "seen": "The heading read Results for <b>lamp</b>, tags and all",
     "shot": "test-shots/T3-1-heading.png",
     "input": "<b>lamp</b>"
    },
    {
     "id": "c2",
     "what": "nothing in the heading is bold",
     "result": "pass",
     "shot": "test-shots/T3-1-heading.png"
    }
   ]
  },
  {
   "id": "T4",
   "name": "Older on the last full page leads nowhere",
   "via": "ui",
   "kind": "change",
   "did": "searched for lamp (20 matches), paged to page 2, pressed Older",
   "expected": "Older is hidden on the last full page",
   "actual": "Older shows and opens an empty page 3",
   "result": "fail",
   "parts": [
    "src/orders/search.js::searchOrders",
    "src/orders/OrdersPage.jsx::Pager"
   ],
   "screenshots": [
    "test-shots/T4-1-page2.png",
    "test-shots/T4-2-empty.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "page 2 shows matches 11 to 20",
     "result": "pass",
     "seen": "Page 2 showed the last ten of the twenty lamp orders",
     "shot": "test-shots/T4-1-page2.png"
    },
    {
     "id": "c2",
     "what": "Older is hidden on the last full page",
     "result": "fail",
     "seen": "Older was still there on page 2 and opened an empty page 3",
     "actual": "Older visible; page 3 empty",
     "shot": "test-shots/T4-2-empty.png"
    }
   ],
   "file": "src/orders/search.js",
   "line": 92
  },
  {
   "id": "T5",
   "name": "A search for a percent sign matches only orders with one",
   "via": "api",
   "kind": "change",
   "did": "GET /orders/search?q=%25 and ?q=_",
   "expected": "only orders whose note has that sign",
   "actual": "orders 7 and 42 for %, order 9 for _",
   "result": "pass",
   "parts": [
    "src/orders/search.js::escapeLike",
    "src/api/orders.js::searchRoute"
   ],
   "exchanges": [
    {
     "kind": "http",
     "request": "GET /orders/search?q=%25",
     "status": 200,
     "response": "{\"orders\": [{\"id\": 42, \"note\": \"50% off\"}, {\"id\": 7, \"note\": \"100% wool\"}]}"
    },
    {
     "kind": "http",
     "request": "GET /orders/search?q=_",
     "status": 200,
     "response": "{\"orders\": [{\"id\": 9, \"note\": \"gift_wrap\"}]}"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "a percent sign matches only orders with one",
     "result": "pass",
     "seen": "Searching for % returned only orders 42 and 7",
     "exchange": 0,
     "input": "%"
    },
    {
     "id": "c2",
     "what": "an underscore matches only orders with one",
     "result": "pass",
     "seen": "Searching for _ returned only order 9",
     "exchange": 1,
     "input": "_"
    }
   ]
  },
  {
   "id": "T6",
   "name": "The orders API gives the next page's cursor",
   "via": "api",
   "kind": "change",
   "did": "GET /orders/search?q=lamp, then the cursor it gave, to the end",
   "expected": "a cursor on every page but the last",
   "actual": "page 2 of 2 still has a cursor; it returns []",
   "result": "fail",
   "parts": [
    "src/api/orders.js::searchRoute",
    "src/orders/search.js::searchOrders"
   ],
   "exchanges": [
    {
     "kind": "http",
     "request": "GET /orders/search?q=lamp",
     "status": 200,
     "response": "{\"orders\": [\"...ten orders...\"], \"next\": \"c2\"}"
    },
    {
     "kind": "http",
     "request": "GET /orders/search?q=lamp&cursor=c2",
     "status": 200,
     "response": "{\"orders\": [\"...ten orders...\"], \"next\": \"c3\"}"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "the first page gives a cursor to the next",
     "result": "pass",
     "seen": "The first page came back with a cursor to page 2",
     "exchange": 0
    },
    {
     "id": "c2",
     "what": "the last full page gives no cursor",
     "result": "fail",
     "seen": "The last full page still gave a cursor, which led to an empty page",
     "actual": "next: c3 on page 2 of 2",
     "exchange": 1
    }
   ],
   "file": "src/orders/search.js",
   "line": 88
  },
  {
   "id": "X1",
   "name": "Opening an order from the list still shows its details",
   "via": "ui",
   "kind": "existing",
   "did": "Orders page, opened order 42, pressed Print",
   "expected": "its details, and the print dialog",
   "actual": "details shown; Print did nothing",
   "result": "fail",
   "parts": [],
   "screenshots": [
    "test-shots/X1-1-details.png",
    "test-shots/X1-2-print.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "an order opens from the list with its details",
     "result": "pass",
     "seen": "Order 42 opened with its items and total",
     "shot": "test-shots/X1-1-details.png"
    },
    {
     "id": "c2",
     "what": "the order's address is shown",
     "result": "pass",
     "shot": "test-shots/X1-1-details.png"
    },
    {
     "id": "c3",
     "what": "Print opens the print dialog",
     "result": "fail",
     "seen": "Pressing Print did nothing",
     "shot": "test-shots/X1-2-print.png"
    }
   ],
   "file": "src/orders/print.js",
   "line": 12
  },
  {
   "id": "X2",
   "name": "The orders list without a search still pages by date",
   "via": "ui",
   "kind": "existing",
   "did": "Orders page, no search, pressed Older twice",
   "expected": "ten at a time by date, as before",
   "actual": "pages by date as before",
   "result": "pass",
   "parts": [
    "src/orders/search.js::searchOrders"
   ],
   "screenshots": [
    "test-shots/X2-1-list.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "the list shows the ten latest orders",
     "result": "pass",
     "shot": "test-shots/X2-1-list.png"
    },
    {
     "id": "c2",
     "what": "Older opens the ten before them",
     "result": "pass"
    },
    {
     "id": "c3",
     "what": "Newer comes back to the first ten",
     "result": "pass"
    }
   ]
  },
  {
   "id": "H1",
   "name": "Search works signed in with a real shopper's account",
   "via": "ui",
   "kind": "change",
   "did": "not run",
   "expected": "the same results for a real account",
   "actual": "needs a real account's login",
   "note": "Needs a shopper's own login, which Flow does not have",
   "result": "needs-you",
   "checks": [
    {
     "id": "c1",
     "what": "a real shopper sees only their own orders"
    }
   ]
  }
 ]
}
```
