import asyncio
import json
import multiprocessing
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.docling_workers import (
    DoclingWorkerRegistry,
    DoclingWorkerIdentity,
    DoclingWorkerCancelledError,
    DoclingWorkerError,
    _write_worker_result,
)


def fixture_worker(source, filename, result, cancelled):
    duration = float(Path(source).read_text())
    until = time.monotonic() + duration
    while time.monotonic() < until:
        if cancelled.wait(0.01):
            return
    _write_worker_result(result, {"ok": True, "document": {"filename": filename}})


def hanging_worker(source, filename, result, cancelled):
    time.sleep(30)


class ConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temporary = TemporaryDirectory(prefix="lorehelm-pdf-concurrency-")
        self.directory = Path(self.temporary.name)
        self.registries = []

    async def asyncTearDown(self):
        await asyncio.gather(*(registry.shutdown() for registry in self.registries))
        self.temporary.cleanup()
        self.assertFalse([child for child in multiprocessing.active_children() if child.name.startswith("docling-")])

    def registry(self, **options):
        registry = DoclingWorkerRegistry(worker_target=fixture_worker, **options)
        self.registries.append(registry)
        return registry

    def identity(self, index):
        return DoclingWorkerIdentity("audit-rate", "base", f"document-{index}", f"run-{index}", "revision")

    def parse(self, registry, index, duration=0.06):
        source = self.directory / f"{index}.pdf"
        source.write_text(str(duration))
        return registry.parse(self.identity(index), source, f"{index}.pdf", self.directory / f"{index}.json")

    async def until(self, predicate):
        for _ in range(100):
            if predicate():
                return
            await asyncio.sleep(0.01)
        self.fail("Fixture did not reach expected state")

    async def test_twenty_pdf_jobs_execute_two_at_a_time_and_all_complete(self):
        registry = self.registry(max_workers=2)
        tasks = [asyncio.create_task(self.parse(registry, index)) for index in range(20)]
        peak = queued = 0
        while not all(task.done() for task in tasks):
            peak = max(peak, registry.active_count())
            queued = max(queued, registry.queued_count())
            await asyncio.sleep(0.01)
        documents = await asyncio.gather(*tasks)
        self.assertEqual([document["filename"] for document in documents], [f"{index}.pdf" for index in range(20)])
        self.assertEqual(peak, 2)
        self.assertGreaterEqual(queued, 18)
        self.assertEqual(registry.active_count(), 0)
        self.assertEqual(registry.queued_count(), 0)
        self.assertEqual(registry._active_slots, 0)

    async def test_cancel_queued_job_never_starts_its_worker(self):
        registry = self.registry(max_workers=1)
        first = asyncio.create_task(self.parse(registry, 0, 0.3))
        await self.until(lambda: registry.active_count() == 1)
        queued = asyncio.create_task(self.parse(registry, 1))
        await self.until(lambda: registry.queued_count() == 1)
        result = await registry.cancel(self.identity(1))
        self.assertEqual(result["status"], "CANCEL_ACCEPTED")
        with self.assertRaises(DoclingWorkerCancelledError):
            await queued
        self.assertFalse((self.directory / "1.json").exists())
        await first
        self.assertEqual((await self.parse(registry, 2))["filename"], "2.pdf")

    async def test_active_cancellation_reaps_the_process_and_releases_slot(self):
        registry = self.registry(max_workers=1)
        task = asyncio.create_task(self.parse(registry, 0, 30))
        await self.until(lambda: registry.active_count() == 1)
        result = await registry.cancel(self.identity(0))
        self.assertTrue(result["reaped"])
        with self.assertRaises(DoclingWorkerCancelledError):
            await task
        self.assertEqual((await self.parse(registry, 1))["filename"], "1.pdf")

    async def test_request_task_cancellation_stops_child_and_does_not_block_following_tasks(self):
        registry = self.registry(max_workers=1)
        task = asyncio.create_task(self.parse(registry, 0, 30))
        await self.until(lambda: registry.active_count() == 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(registry.active_count(), 0)
        self.assertEqual((await self.parse(registry, 1))["filename"], "1.pdf")

    async def test_queue_bound_and_duplicate_identity_do_not_consume_extra_slots(self):
        registry = self.registry(max_workers=1, max_queue=1)
        first = asyncio.create_task(self.parse(registry, 0, 0.3))
        await self.until(lambda: registry.active_count() == 1)
        second = asyncio.create_task(self.parse(registry, 1))
        await self.until(lambda: registry.queued_count() == 1)
        with self.assertRaises(DoclingWorkerError) as duplicate:
            await self.parse(registry, 1)
        self.assertEqual(duplicate.exception.code, "DOCLING_WORKER_ALREADY_RUNNING")
        with self.assertRaises(DoclingWorkerError) as overflow:
            await self.parse(registry, 2)
        self.assertEqual(overflow.exception.code, "DOCLING_PARSE_QUEUE_FULL")
        await asyncio.gather(first, second)
        self.assertEqual(registry._active_slots, 0)

    async def test_shutdown_cancels_waiters_and_terminates_noncooperative_worker(self):
        registry = DoclingWorkerRegistry(max_workers=1, worker_target=hanging_worker, cooperative_grace_seconds=0.05, terminate_grace_seconds=0.1)
        self.registries.append(registry)
        first = asyncio.create_task(self.parse(registry, 0))
        await self.until(lambda: registry.active_count() == 1)
        second = asyncio.create_task(self.parse(registry, 1))
        await self.until(lambda: registry.queued_count() == 1)
        await registry.shutdown()
        outcomes = await asyncio.gather(first, second, return_exceptions=True)
        self.assertTrue(all(isinstance(outcome, DoclingWorkerCancelledError) for outcome in outcomes))
        self.assertEqual(registry._active_slots, 0)
        self.assertEqual(registry.active_count(), 0)

    async def test_query_executor_keeps_moving_while_index_executor_is_busy(self):
        import ast
        import typing
        from concurrent.futures import Executor
        source = Path(__file__).resolve().parents[1] / "app/services/vector_store/async_pg_vector.py"
        tree = ast.parse(source.read_text())
        adapter = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "AsyncPgVector")
        method = next(node for node in adapter.body if isinstance(node, ast.AsyncFunctionDef) and node.name == "_run_in_executor")
        method.decorator_list = []
        namespace = {**vars(typing), "Executor": Executor, "asyncio": asyncio, "T": typing.TypeVar("T")}
        exec(compile(ast.fix_missing_locations(ast.Module(body=[method], type_ignores=[])), str(source), "exec"), namespace)
        run = namespace["_run_in_executor"]
        with ThreadPoolExecutor(max_workers=1) as index_pool, ThreadPoolExecutor(max_workers=1) as query_pool:
            busy = asyncio.create_task(run(index_pool, lambda: time.sleep(0.3)))
            await asyncio.sleep(0.01)
            self.assertEqual(await asyncio.wait_for(run(query_pool, lambda: "query"), 0.1), "query")
            self.assertFalse(busy.done())
            await busy

    async def test_twenty_legacy_queries_do_not_block_the_async_event_loop(self):
        import ast
        from types import SimpleNamespace
        source = Path(__file__).resolve().parents[1] / "app/routes/document_routes.py"
        tree = ast.parse(source.read_text())
        method = next(node for node in tree.body if isinstance(node, ast.AsyncFunctionDef) and node.name == "query_embeddings_by_file_id")
        method.decorator_list = []

        class ExternalVectorStore:
            def similarity_search_with_score_by_vector(self, embedding, **options):
                time.sleep(0.01)
                return [embedding]

        def external_embedding(query):
            time.sleep(0.03)
            return query

        namespace = {
            "asyncio": asyncio, "QueryRequestBody": object, "Request": object,
            "resolve_scope": lambda request, entity: SimpleNamespace(predicate=lambda *clauses: {"tenant": "fixture"}),
            "_embedding_context_for_request": lambda request: None,
            "get_cached_query_embedding": external_embedding,
            "file_clause": lambda file_id: {"file_id": file_id},
            "AsyncPgVector": type("AsyncAdapter", (), {}),
            "vector_store": ExternalVectorStore(),
            "_apply_distance_threshold": lambda values: values,
        }
        exec(compile(ast.fix_missing_locations(ast.Module(body=[method], type_ignores=[])), str(source), "exec"), namespace)
        with ThreadPoolExecutor(max_workers=8) as pool:
            request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(query_pool=pool)))
            started = time.monotonic()
            tasks = [asyncio.create_task(namespace["query_embeddings_by_file_id"](SimpleNamespace(entity_id=None, query=f"query-{index}", file_id="fixture", k=5), request)) for index in range(20)]
            await asyncio.sleep(0.005)
            self.assertLess(time.monotonic() - started, 0.25)
            self.assertEqual(await asyncio.gather(*tasks), [[f"query-{index}"] for index in range(20)])


if __name__ == "__main__":
    unittest.main()
