"""LoreHelm's persistent RAG token contract; no public-owner fallback."""

import math
import jwt

RAG_AUDIENCE = "lorehelm-rag"
REQUIRED_CLAIMS = ("id", "sub", "tenant_id", "purpose", "aud", "iat", "exp")
EMBEDDING_PROFILE_ID_CLAIM = "embedding_profile_id"
EMBEDDING_FINGERPRINT_CLAIM = "embedding_fingerprint"
KNOWLEDGE_BASE_ID_CLAIM = "knowledge_base_id"
KNOWLEDGE_BASE_OPERATION_CLAIM = "knowledge_base_operation"
KNOWLEDGE_BASE_OPERATIONS = frozenset(("INDEX", "QUERY"))


def validate_persistent_claims(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid RAG identity")
    for key in REQUIRED_CLAIMS[:5]:
        value = payload.get(key)
        if not isinstance(value, str) or not value.strip() or value != value.strip():
            raise ValueError("Invalid RAG identity")
    if payload["purpose"] != RAG_AUDIENCE or payload["aud"] != RAG_AUDIENCE:
        raise ValueError("Invalid RAG identity")
    for key in ("iat", "exp"):
        value = payload.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError("Invalid RAG lifetime")

    profile_id = payload.get(EMBEDDING_PROFILE_ID_CLAIM)
    fingerprint = payload.get(EMBEDDING_FINGERPRINT_CLAIM)
    if (profile_id is None) != (fingerprint is None):
        raise ValueError("Incomplete embedding profile identity")
    if profile_id is not None:
        for value in (profile_id, fingerprint):
            if not isinstance(value, str) or not value.strip() or value != value.strip():
                raise ValueError("Invalid embedding profile identity")

    knowledge_base_id = payload.get(KNOWLEDGE_BASE_ID_CLAIM)
    knowledge_base_operation = payload.get(KNOWLEDGE_BASE_OPERATION_CLAIM)
    if (knowledge_base_id is None) != (knowledge_base_operation is None):
        raise ValueError("Incomplete knowledge base identity")
    if knowledge_base_id is not None:
        if (
            not isinstance(knowledge_base_id, str)
            or not knowledge_base_id.strip()
            or knowledge_base_id != knowledge_base_id.strip()
            or knowledge_base_operation not in KNOWLEDGE_BASE_OPERATIONS
        ):
            raise ValueError("Invalid knowledge base identity")
        if profile_id is None:
            raise ValueError("Knowledge base identity requires embedding profile identity")
    return payload


def decode_persistent_token(token, secret):
    if not secret:
        raise ValueError("RAG signing key required")
    payload = jwt.decode(
        token,
        secret,
        algorithms=["HS256"],
        audience=RAG_AUDIENCE,
        options={"require": list(REQUIRED_CLAIMS)},
    )
    return validate_persistent_claims(payload)
