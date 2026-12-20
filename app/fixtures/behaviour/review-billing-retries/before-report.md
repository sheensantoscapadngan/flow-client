# Before

- B1: The invoice answered unpaid, with no next try.

```json
{
 "report": "before",
 "base": "8c2f4a6e0b1d3f5a7c9e1b3d5f7a9c0e2b4d6f8a",
 "befores": [
  {
   "id": "B1",
   "name": "A declined card's invoice answers its status",
   "what": "The invoice's answer says whether the card is tried again",
   "seen": "The invoice answered unpaid, with no next try",
   "via": "api",
   "exchange": {
    "kind": "http",
    "http": "before-http/B1-invoice.http"
   },
   "about": ["U1"]
  }
 ]
}
```
