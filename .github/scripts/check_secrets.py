"""CI secret check.

After `detect-secrets scan --baseline .secrets.baseline` refreshes the baseline, fail if any finding
has not been reviewed as a false positive (is_secret: false). Moving an already-reviewed value to
another line does not fail; a new secret does.
"""

import json
import sys
from pathlib import Path

results = json.loads(Path(".secrets.baseline").read_text())["results"]
new = [
    f"{path}:{s['line_number']} ({s['type']})"
    for path, items in results.items()
    for s in items
    if s.get("is_secret") is not False
]
if new:
    print("Unreviewed possible secrets:\n  " + "\n  ".join(new))
    print("If one is a false positive, add an inline 'pragma: allowlist secret' comment; otherwise remove it and rotate it.")
    sys.exit(1)
print(f"secret scan: no new findings ({sum(len(v) for v in results.values())} reviewed false positives)")
