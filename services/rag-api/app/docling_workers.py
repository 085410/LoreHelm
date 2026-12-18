import asyncio
import json
import multiprocessing
import os
import threading
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional
from multiprocessing.synchronize import Event as EventType


class DoclingWorkerCancelledError(Exception):
    code = "DOCLING_PARSE_CANCELLED"


class DoclingWorkerError(Exception):
    def __init__(self, code: str, stage: str, error_type: str):
        super().__init__(code)
        self.code = code
        self.stage = stage
        self.error_type = error_type


@dataclass(frozen=True)
class DoclingWorkerIdentity:
    tenant_id: str
    knowledge_base_id: str
    document_id: str
    run_id: str
    revision: str

    @property
    def key(self) -> str:
        return ":".join(
            (
                self.tenant_id,
                self.knowledge_base_id,
                self.document_id,
                self.run_id,
                self.revision,
            )
        )


@dataclass
class _WorkerRecord:
    identity: DoclingWorkerIdentity
    worker_id: str
    process: multiprocessing.Process
    cancel_event: EventType
    result_path: Path
    stop_lock: threading.Lock = field(default_factory=threading.Lock)


@dataclass
class _QueuedParse:
    identity: DoclingWorkerIdentity
    ready: asyncio.Future
    cancelled: bool = False


def _write_worker_result(result_path: str, payload: dict) -> None:
    target = Path(result_path)
    temporary = target.with_suffix(f".{uuid.uuid4().hex}.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    os.replace(temporary, target)


def _run_docling_worker(
    source_path: str,
    filename: str,
    result_path: str,
    cancel_event,
) -> None:
    if cancel_event.is_set():
        return
    try:
        from app.parsers import parse_pdf_with_docling

        parsed = parse_pdf_with_docling(source_path, filename)
        if cancel_event.is_set():
            return
        _write_worker_result(result_path, {"ok": True, "document": parsed})
    except BaseException as error:
        code = getattr(error, "code", "DOCLING_UNKNOWN_FAILED")
        stage = getattr(error, "stage", "unknown")
        _write_worker_result(
            result_path,
            {
                "ok": False,
                "code": code if isinstance(code, str) else "DOCLING_UNKNOWN_FAILED",
                "stage": stage if isinstance(stage, str) else "unknown",
                "errorType": type(error).__name__,
            },
        )


class DoclingWorkerRegistry:
    def __init__(
        self,
        *,
        context=None,
        cooperative_grace_seconds: float = 0.25,
        terminate_grace_seconds: float = 1.0,
        process_factory: Optional[Callable[..., multiprocessing.Process]] = None,
        worker_target: Callable = _run_docling_worker,
        max_workers: Optional[int] = None,
        max_queue: Optional[int] = None,
    ):
        self._context = context or multiprocessing.get_context("spawn")
        self._cooperative_grace_seconds = cooperative_grace_seconds
        self._terminate_grace_seconds = terminate_grace_seconds
        self._process_factory = process_factory or self._context.Process
        self._worker_target = worker_target
        self._records: dict[str, _WorkerRecord] = {}
        self._lock = threading.Lock()
        self._max_workers = max(1, int(max_workers if max_workers is not None else os.getenv("RAG_PDF_MAX_WORKERS", "2")))
        self._max_queue = max(1, int(max_queue if max_queue is not None else os.getenv("RAG_PDF_MAX_QUEUE", "100")))
        self._active_slots = 0
        self._queue = deque()
        self._waiting: dict[str, _QueuedParse] = {}
        self._closing = False

    def _drain(self) -> None:
        while not self._closing and self._active_slots < self._max_workers and self._queue:
            entry = self._queue.popleft()
            if entry.ready.done():
                continue
            self._active_slots += 1
            entry.ready.set_result(None)

    def _release(self) -> None:
        self._active_slots -= 1
        self._drain()

    async def _admit(self, identity: DoclingWorkerIdentity) -> None:
        if self._closing:
            raise DoclingWorkerCancelledError()
        if identity.key in self._waiting or self._get(identity):
            raise DoclingWorkerError("DOCLING_WORKER_ALREADY_RUNNING", "worker_init", "Conflict")
        if self.queued_count() >= self._max_queue:
            raise DoclingWorkerError("DOCLING_PARSE_QUEUE_FULL", "worker_queue", "Busy")
        entry = _QueuedParse(identity, asyncio.get_running_loop().create_future())
        self._waiting[identity.key] = entry
        self._queue.append(entry)
        self._drain()
        try:
            await asyncio.shield(entry.ready)
        except BaseException:
            if entry.ready.done() and not entry.ready.cancelled():
                self._release()
            else:
                entry.ready.cancel()
                try:
                    self._queue.remove(entry)
                except ValueError:
                    pass
                self._drain()
            if entry.cancelled:
                raise DoclingWorkerCancelledError() from None
            raise
        finally:
            self._waiting.pop(identity.key, None)
        if entry.cancelled:
            self._release()
            raise DoclingWorkerCancelledError()

    def _get(self, identity: DoclingWorkerIdentity) -> Optional[_WorkerRecord]:
        with self._lock:
            record = self._records.get(identity.key)
            return record if record and record.identity == identity else None

    def _remove(self, record: _WorkerRecord) -> None:
        with self._lock:
            if self._records.get(record.identity.key) is record:
                self._records.pop(record.identity.key, None)

    def _stop(self, record: _WorkerRecord) -> dict:
        with record.stop_lock:
            return self._stop_locked(record)

    def _stop_locked(self, record: _WorkerRecord) -> dict:
        record.cancel_event.set()
        record.process.join(self._cooperative_grace_seconds)
        terminated = False
        killed = False
        if record.process.is_alive():
            terminated = True
            record.process.terminate()
            record.process.join(self._terminate_grace_seconds)
        if record.process.is_alive():
            killed = True
            record.process.kill()
            record.process.join(max(self._terminate_grace_seconds, 1.0))
        reaped = not record.process.is_alive()
        if reaped:
            self._remove(record)
        return {
            "workerId": record.worker_id,
            "pid": record.process.pid,
            "terminated": terminated,
            "killed": killed,
            "reaped": reaped,
        }

    async def parse(
        self,
        identity: DoclingWorkerIdentity,
        source_path: Path,
        filename: str,
        result_path: Path,
    ) -> dict:
        await self._admit(identity)
        try:
            return await self._parse_admitted(identity, source_path, filename, result_path)
        finally:
            self._release()

    async def _parse_admitted(
        self,
        identity: DoclingWorkerIdentity,
        source_path: Path,
        filename: str,
        result_path: Path,
    ) -> dict:
        cancel_event = self._context.Event()
        worker_id = uuid.uuid4().hex
        process = self._process_factory(
            target=self._worker_target,
            args=(str(source_path), filename, str(result_path), cancel_event),
            name=f"docling-{worker_id[:12]}",
            daemon=True,
        )
        record = _WorkerRecord(identity, worker_id, process, cancel_event, result_path)
        with self._lock:
            if identity.key in self._records:
                raise DoclingWorkerError("DOCLING_WORKER_ALREADY_RUNNING", "worker_init", "Conflict")
            self._records[identity.key] = record
        try:
            process.start()
        except BaseException:
            self._remove(record)
            raise
        try:
            # Do not block a second thread in Process.join while cancellation
            # may concurrently terminate and reap this child. Polling keeps the
            # event loop responsive and leaves a single join owner at a time.
            while process.is_alive():
                await asyncio.sleep(0.05)
            process.join()
            if cancel_event.is_set():
                raise DoclingWorkerCancelledError()
            if not result_path.exists():
                raise DoclingWorkerError(
                    "DOCLING_WORKER_FAILED", "worker_execution", "MissingWorkerResult"
                )
            payload = json.loads(result_path.read_text(encoding="utf-8"))
            if payload.get("ok") is True and isinstance(payload.get("document"), dict):
                return payload["document"]
            raise DoclingWorkerError(
                str(payload.get("code") or "DOCLING_UNKNOWN_FAILED"),
                str(payload.get("stage") or "unknown"),
                str(payload.get("errorType") or "WorkerError"),
            )
        finally:
            if process.is_alive():
                await asyncio.to_thread(self._stop, record)
            self._remove(record)
            result_path.unlink(missing_ok=True)

    async def cancel(self, identity: DoclingWorkerIdentity) -> dict:
        entry = self._waiting.get(identity.key)
        if entry:
            entry.cancelled = True
            if not entry.ready.done():
                entry.ready.cancel()
                try:
                    self._queue.remove(entry)
                except ValueError:
                    pass
            self._drain()
            return {"status": "CANCEL_ACCEPTED", "workerId": None, "reaped": True}
        record = self._get(identity)
        if not record:
            return {"status": "NOT_RUNNING", "workerId": None, "reaped": True}
        result = await asyncio.to_thread(self._stop, record)
        return {"status": "CANCEL_ACCEPTED", **result}

    async def shutdown(self) -> None:
        self._closing = True
        for entry in list(self._waiting.values()):
            entry.cancelled = True
            if not entry.ready.done():
                entry.ready.cancel()
        self._queue.clear()
        with self._lock:
            records = list(self._records.values())
        if records:
            await asyncio.gather(*(asyncio.to_thread(self._stop, record) for record in records))
        await asyncio.sleep(0)

    def active_count(self) -> int:
        with self._lock:
            return len(self._records)

    def queued_count(self) -> int:
        return sum(not entry.ready.done() for entry in self._waiting.values())
