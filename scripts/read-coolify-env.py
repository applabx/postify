#!/usr/bin/env python3
"""Read app env from the Coolify API without printing secret values.

Writes the CRON_SECRET to /tmp/cron_secret (mode 600) and prints only:
  - whether DATABASE_URL points at the managed database host (no credentials)
  - whether CRON_SECRET is readable
"""
import json
import os
import stat
import sys

path = sys.argv[1]
data = json.load(open(path))
items = data if isinstance(data, list) else data.get("data", [])
secret = ""
for item in items:
    key = (item.get("key") or "").strip()
    value = (item.get("value") or "").strip()
    if key == "CRON_SECRET":
        secret = value
    elif key == "DATABASE_URL" and "@" in value:
        host = value.split("@", 1)[1].split("/", 1)[0]
        print("DATABASE_URL host:", host)

with open("/tmp/cron_secret", "w") as fh:
    fh.write(secret)
os.chmod("/tmp/cron_secret", stat.S_IRUSR | stat.S_IWUSR)
print("CRON_SECRET readable:", "yes" if secret else "no")
