"""Request-scoped client for LoreHelm's authoritative embedding gateway."""

import json
import math
from dataclasses import dataclass
from typing import Iterable, Optional
from urllib.parse import urlsplit, urlunsplit

import httpx
from fastapi import HTTPException, Request

from app.auth import (
    EMBEDDING_FINGERPRINT_CLAIM,
    EMBEDDING_PROFILE_ID_CLAIM,
    validate_persistent_claims,
)

GATEWAY_PATH = "/api/internal/rag/embeddings"
MAX_GATEWAY_BATCH_SIZE = 64
MAX_VECTOR_DIMENSIONS = 65536
DEFAULT_TIMEOUT_SECONDS = 15.0
DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024
INTERNAL_CONTROL_PLANE = "INTERNAL_CONTROL_PLANE"
EMBEDDING_PROVIDER = "EMBEDDING_PROVIDER"

PROVIDER_ERROR_CODES = frozenset(
    {
        "CONNECTION_TIMEOUT",
        "CONNECTION_FAILED",
        "AUTH_FAILED",
        "MODEL_NOT_FOUND",
        "PROVIDER_HTTP_ERROR",
        "EMBEDDING_PROVIDER_TIMEOUT",
        "EMBEDDING_PROVIDER_TEMPORARY_FAILURE",
        "EMBEDDING_AUTH_FAILED",
        "EMBEDDING_MODEL_UNAVAILABLE",
        "EMBEDDING_RATE_LIMITED",
        "EMBEDDING_QUOTA_EXHAUSTED",
    }
)

GATEWAY_AUTHORIZATION_CODES = frozenset(
    {
        "INVALID_RAG_AUTHORIZATION",
        "KNOWLEDGE_BASE_NOT_AUTHORIZED",
        "KNOWLEDGE_BASE_ACCESS_REQUIRED",
        "KNOWLEDGE_BASE_INDEX_NOT_AUTHORIZED",
        "PLATFORM_KNOWLEDGE_INDEX_NOT_AUTHORIZED",
        "PLATFORM_KNOWLEDGE_ENTITLEMENT_REQUIRED",
        "EMBEDDING_PROFILE_NOT_AUTHORIZED",
        "INTERNAL_GATEWAY_AUTHORIZATION_DENIED",
    }
)

SAFE_GATEWAY_ERROR_CODES = frozenset(
    {
        *GATEWAY_AUTHORIZATION_CODES,
        "INVALID_EMBEDDING_INPUTS",
        "INTERNAL_GATEWAY_REQUEST_REJECTED",
        "EMBEDDING_PROFILE_NOT_READY",
        "EMBEDDING_PROFILE_NOT_AUTHORIZED",
        "STALE_PROFILE_CONFIGURATION",
        "NETWORK_POLICY_BLOCKED",
        "CONNECTION_TIMEOUT",
        "CONNECTION_FAILED",
        "INTERNAL_BACKEND_TIMEOUT",
        "INTERNAL_BACKEND_UNREACHABLE",
        "AUTH_FAILED",
        "MODEL_NOT_FOUND",
        "PROVIDER_HTTP_ERROR",
        "INVALID_PROVIDER_RESPONSE",
        "PROVIDER_RESPONSE_TOO_LARGE",
        "DIMENSION_MISMATCH",
        "EMBEDDING_PROVIDER_TIMEOUT",
        "EMBEDDING_PROVIDER_TEMPORARY_FAILURE",
        "EMBEDDING_AUTH_FAILED",
        "EMBEDDING_MODEL_UNAVAILABLE",
        "EMBEDDING_RATE_LIMITED",
        "EMBEDDING_QUOTA_EXHAUSTED",
        "EMBEDDING_CONFIGURATION_INVALID",
        "EMBEDDING_DIMENSION_MISMATCH",
    }
)


class LoreHelmEmbeddingError(RuntimeError):
    """Stable, non-sensitive dynamic embedding failure."""

    def __init__(
        self,
        code: str,
        *,
        http_status: Optional[int] = None,
        retry_after_seconds: Optional[float] = None,
        stage: Optional[str] = None,
    ):
        self.code = code
        self.http_status = http_status
        self.retry_after_seconds = retry_after_seconds
        self.stage = stage or (
            EMBEDDING_PROVIDER if code in PROVIDER_ERROR_CODES else "RAG_RUNTIME"
        )
        super().__init__(code)


def embedding_http_exception(error: LoreHelmEmbeddingError) -> HTTPException:
    """Keep control-plane rejection separate from embedding-provider failure."""
    status_code = 502
    if error.code == "LOREHELM_EMBEDDING_GATEWAY_NOT_CONFIGURED":
        status_code = 503
    elif error.code == "EMBEDDING_RATE_LIMITED":
        status_code = 429
    elif (
        error.stage == INTERNAL_CONTROL_PLANE
        and error.http_status is not None
        and 400 <= error.http_status < 500
    ):
        status_code = error.http_status
    retry_after = error.retry_after_seconds
    headers = (
        {"Retry-After": str(retry_after)}
        if error.code == "EMBEDDING_RATE_LIMITED" and retry_after is not None
        else None
    )
    return HTTPException(
        status_code=status_code, detail={"code": error.code}, headers=headers
    )


@dataclass(frozen=True)
class DynamicEmbeddingContext:
    bearer_token: str
    profile_id: str
    fingerprint: str


@dataclass(frozen=True)
class DynamicEmbeddingResult:
    profile_id: str
    fingerprint: str
    dimensions: int
    vectors: list[list[float]]


def resolve_dynamic_embedding_context(
    request: Request,
) -> Optional[DynamicEmbeddingContext]:
    """Resolve dynamic mode exclusively from verified JWT request state."""
    try:
        claims = validate_persistent_claims(getattr(request.state, "user", None))
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid RAG authentication") from None

    profile_id = claims.get(EMBEDDING_PROFILE_ID_CLAIM)
    fingerprint = claims.get(EMBEDDING_FINGERPRINT_CLAIM)
    if profile_id is None:
        return None

    bearer_token = getattr(request.state, "rag_token", None)
    if not isinstance(bearer_token, str) or not bearer_token:
        raise HTTPException(status_code=401, detail="Invalid RAG authentication")
    return DynamicEmbeddingContext(
        bearer_token=bearer_token,
        profile_id=profile_id,
        fingerprint=fingerprint,
    )


def _gateway_url(base_url: Optional[str]) -> str:
    if not isinstance(base_url, str) or not base_url.strip():
        raise LoreHelmEmbeddingError("LOREHELM_EMBEDDING_GATEWAY_NOT_CONFIGURED")
    if base_url != base_url.strip():
        raise LoreHelmEmbeddingError("LOREHELM_EMBEDDING_GATEWAY_NOT_CONFIGURED")

    parsed = urlsplit(base_url)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise LoreHelmEmbeddingError("LOREHELM_EMBEDDING_GATEWAY_NOT_CONFIGURED")
    path = parsed.path.rstrip("/") + GATEWAY_PATH
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def _validate_inputs(inputs: Iterable[str]) -> list[str]:
    if isinstance(inputs, (str, bytes)):
        raise LoreHelmEmbeddingError("INVALID_EMBEDDING_INPUTS")
    try:
        values = list(inputs)
    except TypeError:
        raise LoreHelmEmbeddingError("INVALID_EMBEDDING_INPUTS") from None
    if not values:
        raise LoreHelmEmbeddingError("INVALID_EMBEDDING_INPUTS")
    if any(not isinstance(value, str) or not value.strip() for value in values):
        raise LoreHelmEmbeddingError("INVALID_EMBEDDING_INPUTS")
    return values


def _strict_vector(value, dimensions: int) -> list[float]:
    if not isinstance(value, list) or len(value) != dimensions:
        raise LoreHelmEmbeddingError("INVALID_PROVIDER_RESPONSE")
    if any(
        isinstance(item, bool)
        or not isinstance(item, (int, float))
        or not math.isfinite(item)
        for item in value
    ):
        raise LoreHelmEmbeddingError("INVALID_PROVIDER_RESPONSE")
    return value


def _safe_retry_after_seconds(value: Optional[str]) -> Optional[float]:
    if value is None:
        return None
    try:
        seconds = float(value)
    except ValueError:
        return None
    if not math.isfinite(seconds) or seconds < 0:
        return None
    return min(seconds, 300.0)


def _parse_gateway_response(
    payload,
    *,
    context: DynamicEmbeddingContext,
    input_count: int,
) -> DynamicEmbeddingResult:
    if not isinstance(payload, dict):
        raise LoreHelmEmbeddingError("INVALID_PROVIDER_RESPONSE")

    profile_id = payload.get("profileId")
    fingerprint = payload.get("embeddingFingerprint")
    dimensions = payload.get("dimensions")
    vectors = payload.get("vectors")
    if profile_id != context.profile_id or fingerprint != context.fingerprint:
        raise LoreHelmEmbeddingError("INVALID_PROVIDER_RESPONSE")
    if (
        isinstance(dimensions, bool)
        or not isinstance(dimensions, int)
        or not 1 <= dimensions <= MAX_VECTOR_DIMENSIONS
        or not isinstance(vectors, list)
        or len(vectors) != input_count
    ):
        raise LoreHelmEmbeddingError("INVALID_PROVIDER_RESPONSE")

    return DynamicEmbeddingResult(
        profile_id=profile_id,
        fingerprint=fingerprint,
        dimensions=dimensions,
        vectors=[_strict_vector(vector, dimensions) for vector in vectors],
    )


class LoreHelmEmbeddingClient:
    """Calls the Node gateway without inheriting ambient proxy configuration."""

    def __init__(
        self,
        *,
        base_url: Optional[str],
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ):
        self.endpoint = _gateway_url(base_url)
        self.timeout_seconds = timeout_seconds
        self.max_response_bytes = max_response_bytes
        self.transport = transport

    async def _request_batch(
        self,
        client: httpx.AsyncClient,
        context: DynamicEmbeddingContext,
        inputs: list[str],
    ) -> DynamicEmbeddingResult:
        try:
            async with client.stream(
                "POST",
                self.endpoint,
                headers={
                    "Authorization": f"Bearer {context.bearer_token}",
                    "Content-Type": "application/json",
                },
                json={"inputs": inputs},
            ) as response:
                content_length = response.headers.get("content-length")
                if content_length is not None:
                    try:
                        if int(content_length) > self.max_response_bytes:
                            raise LoreHelmEmbeddingError(
                                "PROVIDER_RESPONSE_TOO_LARGE"
                            )
                    except ValueError:
                        pass

                chunks = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > self.max_response_bytes:
                        raise LoreHelmEmbeddingError("PROVIDER_RESPONSE_TOO_LARGE")
                    chunks.append(chunk)
        except LoreHelmEmbeddingError:
            raise
        except httpx.TimeoutException:
            raise LoreHelmEmbeddingError(
                "INTERNAL_BACKEND_TIMEOUT", stage=INTERNAL_CONTROL_PLANE
            ) from None
        except httpx.HTTPError:
            raise LoreHelmEmbeddingError(
                "INTERNAL_BACKEND_UNREACHABLE", stage=INTERNAL_CONTROL_PLANE
            ) from None

        raw_body = b"".join(chunks)
        if response.status_code != 200:
            try:
                payload = json.loads(raw_body)
            except (json.JSONDecodeError, UnicodeDecodeError):
                payload = None
            code = payload.get("code") if isinstance(payload, dict) else None
            if isinstance(code, str) and code in SAFE_GATEWAY_ERROR_CODES:
                safe_code = code
            elif response.status_code in {401, 403}:
                safe_code = "INTERNAL_GATEWAY_AUTHORIZATION_DENIED"
            elif response.status_code == 429:
                safe_code = "EMBEDDING_RATE_LIMITED"
            elif 400 <= response.status_code < 500:
                safe_code = "INTERNAL_GATEWAY_REQUEST_REJECTED"
            else:
                safe_code = "PROVIDER_HTTP_ERROR"
            raise LoreHelmEmbeddingError(
                safe_code,
                http_status=response.status_code,
                stage=(
                    EMBEDDING_PROVIDER
                    if safe_code in PROVIDER_ERROR_CODES
                    else INTERNAL_CONTROL_PLANE
                ),
                retry_after_seconds=(
                    _safe_retry_after_seconds(response.headers.get("retry-after"))
                    if safe_code == "EMBEDDING_RATE_LIMITED"
                    else None
                ),
            )
        try:
            payload = json.loads(raw_body)
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise LoreHelmEmbeddingError("INVALID_PROVIDER_RESPONSE") from None
        return _parse_gateway_response(
            payload, context=context, input_count=len(inputs)
        )

    async def embed_inputs(
        self,
        *,
        context: DynamicEmbeddingContext,
        inputs: Iterable[str],
    ) -> DynamicEmbeddingResult:
        values = _validate_inputs(inputs)
        vectors = []
        dimensions = None

        timeout = httpx.Timeout(self.timeout_seconds)
        async with httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=False,
            trust_env=False,
            transport=self.transport,
        ) as client:
            for start in range(0, len(values), MAX_GATEWAY_BATCH_SIZE):
                result = await self._request_batch(
                    client,
                    context,
                    values[start : start + MAX_GATEWAY_BATCH_SIZE],
                )
                if dimensions is None:
                    dimensions = result.dimensions
                elif dimensions != result.dimensions:
                    raise LoreHelmEmbeddingError("DIMENSION_MISMATCH")
                vectors.extend(result.vectors)

        return DynamicEmbeddingResult(
            profile_id=context.profile_id,
            fingerprint=context.fingerprint,
            dimensions=dimensions,
            vectors=vectors,
        )
