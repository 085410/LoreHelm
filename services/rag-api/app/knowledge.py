"""Validate the Node-owned chunk manifest; never parse or split it a second time."""
import hashlib
import json
import re

from fastapi import HTTPException
from langchain_core.documents import Document
from app.scope import security_metadata, require_scope_value


def validate_manifest(payload, scope, context, signed_kb_id=None):
    try:
        body = json.loads(payload)
        file_id = require_scope_value(body["file_id"])
        manifest = body["manifest"]
        if manifest["tenantId"] != scope.tenant_id:
            raise ValueError("tenant")
        kb_id = require_scope_value(manifest["knowledgeBaseId"])
        document_id = require_scope_value(manifest["documentId"])
        if signed_kb_id is not None and kb_id != signed_kb_id:
            raise ValueError("knowledge base")
        revision = manifest["retrievalRevision"]
        if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{64}", revision):
            raise ValueError("revision")
        chunks = manifest["chunks"]
        chunk_offset = body.get("chunk_offset", 0)
        if type(chunk_offset) is not int or not 0 <= chunk_offset < 10000:
            raise ValueError("chunk offset")
        if not isinstance(chunks, list) or not 1 <= len(chunks) <= 10000:
            raise ValueError("chunks")
        if chunk_offset + len(chunks) > 10000:
            raise ValueError("chunk range")
        documents, inputs = [], []
        for index, chunk in enumerate(chunks):
            index += chunk_offset
            identity = json.dumps(
                [scope.tenant_id, kb_id, document_id, revision, index],
                ensure_ascii=False, separators=(",", ":"),
            )
            canonical = hashlib.sha256(identity.encode()).hexdigest()
            if chunk["id"] != canonical or type(chunk["chunkIndex"]) is not int or chunk["chunkIndex"] != index:
                raise ValueError("identity")
            if not isinstance(chunk["sectionId"], str) or len(chunk["sectionId"]) > 200:
                raise ValueError("section")
            if not isinstance(chunk["sectionPath"], list) or len(chunk["sectionPath"]) > 20 or not all(
                isinstance(value, str) and len(value) <= 10000 for value in chunk["sectionPath"]
            ):
                raise ValueError("section path")
            if "page" in chunk and (type(chunk["page"]) is not int or chunk["page"] < 1):
                raise ValueError("page")
            source_type = chunk.get("sourceType", "TEXT")
            if source_type not in ("TEXT", "TABLE"):
                raise ValueError("source type")
            heading_path = chunk.get("headingPath", chunk["sectionPath"])
            if not isinstance(heading_path, list) or len(heading_path) > 20 or not all(
                isinstance(value, str) and len(value) <= 10000 for value in heading_path
            ):
                raise ValueError("heading path")
            for page_key in ("pageStart", "pageEnd"):
                if page_key in chunk and (type(chunk[page_key]) is not int or chunk[page_key] < 1):
                    raise ValueError("page range")
            if "pageStart" in chunk and "pageEnd" in chunk and chunk["pageEnd"] < chunk["pageStart"]:
                raise ValueError("page range")
            for value_key in ("tableId", "tableCaption"):
                if value_key in chunk and (
                    not isinstance(chunk[value_key], str) or len(chunk[value_key]) > 10000
                ):
                    raise ValueError("table metadata")
            for row_key in ("rowStart", "rowEnd"):
                if row_key in chunk and (type(chunk[row_key]) is not int or chunk[row_key] < 0):
                    raise ValueError("row range")
            raw, embedding = chunk["rawText"], chunk["embeddingText"]
            if not all(isinstance(value, str) and value.strip() and len(value) <= 100000 for value in [raw, embedding]):
                raise ValueError("text")
            metadata = security_metadata(
                {"chunk_id": canonical, "retrieval_revision": revision,
                 "knowledge_base_id": kb_id, "document_id": document_id,
                 "chunk_index": index, "section_id": chunk["sectionId"],
                 "section_path": chunk["sectionPath"],
                 "heading_path": heading_path, "source_type": source_type,
                 **({"page": chunk["page"]} if "page" in chunk else {}),
                 **({"page_start": chunk["pageStart"]} if "pageStart" in chunk else {}),
                 **({"page_end": chunk["pageEnd"]} if "pageEnd" in chunk else {}),
                 **({"table_id": chunk["tableId"]} if "tableId" in chunk else {}),
                 **({"table_caption": chunk["tableCaption"]} if "tableCaption" in chunk else {}),
                 **({"row_start": chunk["rowStart"]} if "rowStart" in chunk else {}),
                 **({"row_end": chunk["rowEnd"]} if "rowEnd" in chunk else {})},
                tenant_id=scope.tenant_id, user_id=scope.owners[0], file_id=file_id,
                embedding_profile_id=context.profile_id,
                embedding_fingerprint=context.fingerprint,
            )
            documents.append(Document(page_content=raw, metadata=metadata))
            inputs.append(embedding)
        return file_id, documents, inputs
    except (ValueError, TypeError, KeyError, IndexError):
        raise HTTPException(status_code=400, detail={"code": "KNOWLEDGE_MANIFEST_INVALID"}) from None
