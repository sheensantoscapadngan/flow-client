# Tests

## Findings

```json
{"report": "test-report", "scenarios": [{"id": "T1", "result": "pass"}, {"id": "T2", "result": "pass"}, {"id": "T3", "result": "pass"}, {"id": "T4", "result": "pass"}, {"id": "T5", "result": "pass"}], "logins": [{"where": "The app", "user": "admin@acme.test", "password": "Flow-admin-7c4e", "role": "Admin", "made_by": "seeded", "note": "Owns the Acme test organisation"}, {"where": "The app", "user": "read-only-reviewer.shop@example.com", "password": "Flow-member-91b2", "role": "Viewer in the Acme test workspace and the Shop staging workspace, without export rights", "made_by": "T4"}], "values": [{"label": "Organisation", "value": "Acme test", "used_in": ["T1", "T4"], "note": "Pick it after signing in"}, {"label": "Mail catcher", "value": "/mail", "used_in": ["T1"], "note": "Where the export email lands"}]}
```
