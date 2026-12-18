# app/middleware.py
import os
import jwt
from jwt import PyJWTError
from fastapi import Request
from fastapi.responses import JSONResponse
from app.auth import decode_persistent_token


async def security_middleware(request: Request, call_next):
    async def next_middleware_call():
        return await call_next(request)

    if request.url.path in {"/docs", "/openapi.json", "/health"}:
        return await next_middleware_call()

    jwt_secret = os.getenv("JWT_SECRET")
    text_only = request.url.path.rstrip("/") == "/text"
    if not jwt_secret and text_only:
        return await next_middleware_call()

    authorization = request.headers.get("Authorization")
    if not authorization or not authorization.startswith("Bearer "):
        return JSONResponse(
            status_code=401,
            content={"detail": "Missing or invalid Authorization header"},
        )

    token = authorization[len("Bearer "):]
    try:
        if request.url.path == "/internal/tenant-data" and request.method == "DELETE":
            purpose = "lorehelm-rag-tenant-purge"
            payload = jwt.decode(
                token, jwt_secret, algorithms=["HS256"], audience=purpose,
                options={"require": ["tenant_id", "purpose", "iat", "exp"]},
            )
            tenant_id = payload["tenant_id"]
            if (payload["purpose"] != purpose or not isinstance(tenant_id, str)
                    or not tenant_id.strip() or tenant_id != tenant_id.strip()
                    or tenant_id in {"__SYSTEM__", "lorehelm"}):
                raise ValueError("Invalid cleanup scope")
            request.state.tenant_purge_id = tenant_id
            return await next_middleware_call()
        payload = (
            jwt.decode(token, jwt_secret, algorithms=["HS256"])
            if text_only
            else decode_persistent_token(token, jwt_secret)
        )
        request.state.user = payload
        if not text_only:
            # The exact signed token is request-scoped authority for the Node
            # embedding gateway. It is never re-signed, cached, or logged here.
            request.state.rag_token = token
    except (PyJWTError, ValueError, TypeError, OverflowError):
        return JSONResponse(
            status_code=401, content={"detail": "Invalid RAG authentication"}
        )

    return await next_middleware_call()
