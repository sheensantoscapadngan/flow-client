# Review fixtures

status/<n>.json is what `flow status --json` prints for a stand-in review at each phase, after the service's PR lookup (the stand-in gh). task/ holds the files the review wrote. Rebuild with `python3 app/scripts/make-review-fixtures.py`.
