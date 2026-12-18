"""The one place a request's scope becomes a store predicate.

Files and their chunks are owner-scoped and carry raw content, so scope is
enforced structurally rather than remembered by each caller. Every route that
reads or removes stored content builds its predicate from :class:`ScopeFilter`.
Drift between hand-written scope clauses is the realistic failure mode; one
builder makes it impossible rather than merely reviewable.

The predicate is always ``(tenant, owner, file)`` and always goes into the store query
*before* ranking. Nothing downstream re-derives authorization from what the
store returned.
"""

from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

from fastapi import Request, HTTPException
from app.auth import validate_persistent_claims

OWNER_METADATA_KEY = "user_id"
EMBEDDING_PROFILE_METADATA_KEY = "embedding_profile_id"
EMBEDDING_FINGERPRINT_METADATA_KEY = "embedding_fingerprint"
RESERVED_METADATA_KEYS = frozenset(
    {
        "tenant_id",
        "user_id",
        "file_id",
        "entity_id",
        EMBEDDING_PROFILE_METADATA_KEY,
        EMBEDDING_FINGERPRINT_METADATA_KEY,
    }
)


def require_scope_value(value: str) -> str:
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        raise ValueError("RAG scope required")
    return value


def security_metadata(
    metadata,
    *,
    tenant_id: str,
    user_id: str,
    file_id: str,
    embedding_profile_id: Optional[str] = None,
    embedding_fingerprint: Optional[str] = None,
):
    if (embedding_profile_id is None) != (embedding_fingerprint is None):
        raise ValueError("Incomplete embedding profile identity")

    authoritative = {
        **{key: value for key, value in (metadata or {}).items() if key not in RESERVED_METADATA_KEYS},
        "tenant_id": require_scope_value(tenant_id),
        "user_id": require_scope_value(user_id),
        "file_id": require_scope_value(file_id),
    }
    if embedding_profile_id is not None:
        authoritative[EMBEDDING_PROFILE_METADATA_KEY] = require_scope_value(
            embedding_profile_id
        )
        authoritative[EMBEDDING_FINGERPRINT_METADATA_KEY] = require_scope_value(
            embedding_fingerprint
        )
    return authoritative


@dataclass(frozen=True)
class ScopeFilter:
    """The owners a request may read, as a store-query clause."""

    owners: Tuple[str, ...]
    tenant_id: str

    def __post_init__(self):
        require_scope_value(self.tenant_id)
        if not self.owners:
            raise ValueError("RAG owner required")
        for owner in self.owners:
            require_scope_value(owner)

    def owner_clause(self) -> Dict[str, Any]:
        return {OWNER_METADATA_KEY: {"$in": list(self.owners)}}

    def predicate(self, *clauses: Dict[str, Any]) -> Dict[str, Any]:
        """Tenant and owner are mandatory AND clauses, never caller-replaceable."""
        return {
            "$and": [
                {"tenant_id": {"$eq": self.tenant_id}},
                self.owner_clause(),
                *clauses,
            ]
        }

    def owns(self, owner: Optional[str], tenant_id: str) -> bool:
        """Whether a stored row's recorded owner falls inside this scope.

        A row with no recorded owner is *not* in scope. Before this release an
        absent ``user_id`` read as "belongs to everyone", which made any such
        chunk readable by every caller.
        """
        return tenant_id == self.tenant_id and owner in self.owners


def file_clause(file_id: str) -> Dict[str, Any]:
    return {"file_id": {"$eq": file_id}}


def files_clause(file_ids: Sequence[str]) -> Dict[str, Any]:
    return {"file_id": {"$in": list(file_ids)}}


def embedding_fingerprint_clause(fingerprint: str) -> Dict[str, Any]:
    return {
        EMBEDDING_FINGERPRINT_METADATA_KEY: {"$eq": require_scope_value(fingerprint)}
    }


def resolve_scope(request: Request, entity_id: Optional[str] = None) -> ScopeFilter:
    """Resolve the owners this request may read.

    The caller's own identity always comes from the verified token — never from
    the query string, the body, or the rows the store returned.

    A caller-supplied ``entity_id`` *widens* the owner set rather than replacing
    it, which is the change that closes the read paths below. It remains
    caller-asserted: this release does not yet carry a claim that proves the
    caller may act for that entity, so a deployment that exposes this API to
    untrusted callers must still authorize entity access upstream. See
    ``README.md``.
    """
    user = getattr(request.state, "user", None)

    try:
        user = validate_persistent_claims(user)
        owners = {user["id"]}
        if entity_id is not None:
            owners.add(require_scope_value(entity_id))
        return ScopeFilter(owners=tuple(sorted(owners)), tenant_id=user["tenant_id"])
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid RAG scope") from None


def scope_owners(scope: ScopeFilter) -> List[str]:
    return list(scope.owners)
