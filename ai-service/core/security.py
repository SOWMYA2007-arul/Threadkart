"""Service-to-service authentication.

Only the Node API talks to this service. It sends the shared secret in `X-Service-Token`;
browsers never reach the AI service directly (it binds to 127.0.0.1 by default).
"""

import hmac

from fastapi import Header, HTTPException, Request, status


def require_service_token(request: Request, x_service_token: str | None = Header(default=None)) -> None:
    expected: str = request.app.state.settings.ai_service_token
    if not x_service_token or not hmac.compare_digest(x_service_token.encode(), expected.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Invalid service token")
