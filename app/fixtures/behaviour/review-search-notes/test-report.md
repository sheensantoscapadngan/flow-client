# Tests

## Findings

```json
{
 "report": "test-report",
 "scenarios": [
  {
   "id": "T1",
   "screenshots": [
    "test-shots/T1-2-no-results.png"
   ],
   "checks": [
    {
     "id": "c1",
     "what": "the 3 matching notes show",
     "result": "fail",
     "actual": "none show",
     "seen": "The page showed no results and no Older or Newer links",
     "shot": "test-shots/T1-2-no-results.png"
    }
   ]
  },
  {
   "id": "T4",
   "exchanges": [
    {
     "kind": "http",
     "request": "GET /notes/search?q=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E",
     "status": 200,
     "response": "HTTP/1.1 200 OK\nContent-Type: text/html\n\n<form><input name=\"q\" value=\"&lt;img src=x onerror=alert(1)&gt;\"></form>\n<h1>Results for \"<img src=x onerror=alert(1)>\"</h1>"
    }
   ],
   "checks": [
    {
     "id": "c1",
     "what": "the heading escapes the term",
     "result": "fail",
     "seen": "The heading carried the typed <img> tag as markup",
     "exchange": 0
    },
    {
     "id": "c2",
     "what": "the search box escapes the term",
     "result": "pass",
     "seen": "The search box showed the term as text",
     "exchange": 0
    }
   ]
  },
  {
   "id": "X6",
   "exchanges": [
    {
     "kind": "cli",
     "request": "node scripts/search-as.js --account A zebracorn && node scripts/search-as.js --account B list",
     "status": 0,
     "response": "A: A06 shared (body match, query ZEBRACORN)\nB: B secret list"
    }
   ]
  },
  {
   "id": "X8",
   "exchanges": [
    {
     "kind": "http",
     "request": "GET /notes/search?q=a%2Bb%20%26%20c&page=2",
     "status": 200,
     "response": "HTTP/1.1 200 OK\nContent-Type: text/html\n\n<a href=\"/notes/search?q=a%2Bb%20%26%20c&page=1\">Newer</a>"
    }
   ]
  }
 ]
}
```
