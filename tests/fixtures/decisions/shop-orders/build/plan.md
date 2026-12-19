# Plan: search your orders, ten at a time

An invented plan for the decisions fixture.

```json
{
 "open_decisions": [
  {
   "id": "Q1",
   "question": "Should the order search run on the server or in the browser?",
   "options": [
    "On the server",
    "In the browser"
   ],
   "recommended": "On the server",
   "about": [
    "J1"
   ],
   "kind": "behaviour"
  },
  {
   "id": "Q2",
   "question": "When the results end on a full page, should the list still offer Older?",
   "options": [
    "No: offer Older only when more orders follow",
    "Yes, always"
   ],
   "recommended": "No: offer Older only when more orders follow",
   "about": [
    "C1"
   ],
   "kind": "behaviour",
   "expect": [
    {
     "what": "The last full page of results offers no Older",
     "via": "test"
    }
   ]
  },
  {
   "id": "Q3",
   "question": "Should a search match the order's notes too?",
   "options": [
    "Titles only",
    "Yes, notes and titles"
   ],
   "recommended": "Titles only",
   "kind": "behaviour",
   "expect": [
    {
     "what": "A search for a word found only in an order's note finds that order",
     "via": "test"
    }
   ]
  }
 ]
}
```
