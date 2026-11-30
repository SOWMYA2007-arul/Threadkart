"""Start the AI service with settings from .env:  python -m core.serve"""

import logging

import uvicorn

from .config import get_settings

if __name__ == "__main__":
    s = get_settings()
    # LOG_LEVEL is shared with the Node API (pino names); map to Python's.
    level = {"trace": "debug", "warn": "warning", "fatal": "critical", "silent": "critical"}.get(s.log_level.lower(), s.log_level.lower())
    logging.basicConfig(level=level.upper(), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    uvicorn.run("core.main:create_app", factory=True, host=s.ai_host, port=s.ai_port, log_level=level, proxy_headers=False)
