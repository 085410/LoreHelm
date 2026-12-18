import json
import unittest

import httpx

from app.services.lorehelm_embedding import (
    DynamicEmbeddingContext,
    EMBEDDING_PROVIDER,
    INTERNAL_CONTROL_PLANE,
    LoreHelmEmbeddingClient,
    LoreHelmEmbeddingError,
    embedding_http_exception,
)


class GatewayTests(unittest.IsolatedAsyncioTestCase):
    def context(self):
        return DynamicEmbeddingContext(
            bearer_token="fixture-token-never-disclosed",
            profile_id="fixture-profile",
            fingerprint="fixture-fingerprint",
        )

    async def failure(self, status, payload, headers=None):
        async def handler(request):
            self.assertEqual(request.url.path, "/api/internal/rag/embeddings")
            self.assertEqual(json.loads(request.content), {"inputs": ["fixture input"]})
            return httpx.Response(status, json=payload, headers=headers)

        client = LoreHelmEmbeddingClient(
            base_url="http://fixture.invalid",
            transport=httpx.MockTransport(handler),
        )
        with self.assertRaises(LoreHelmEmbeddingError) as captured:
            await client.embed_inputs(context=self.context(), inputs=["fixture input"])
        return captured.exception

    async def test_gateway_authorization_rejections_keep_status_and_identity(self):
        for code, status in (
            ("INVALID_RAG_AUTHORIZATION", 401),
            ("KNOWLEDGE_BASE_ACCESS_REQUIRED", 403),
            ("KNOWLEDGE_BASE_NOT_AUTHORIZED", 404),
            ("EMBEDDING_PROFILE_NOT_AUTHORIZED", 404),
            ("PLATFORM_KNOWLEDGE_ENTITLEMENT_REQUIRED", 403),
        ):
            with self.subTest(code=code):
                error = await self.failure(status, {"code": code})
                self.assertEqual(error.code, code)
                self.assertEqual(error.stage, INTERNAL_CONTROL_PLANE)
                response = embedding_http_exception(error)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.detail, {"code": code})

    async def test_configuration_and_policy_rejections_do_not_become_provider_outages(self):
        for code, status in (
            ("STALE_PROFILE_CONFIGURATION", 409),
            ("EMBEDDING_PROFILE_NOT_READY", 409),
            ("NETWORK_POLICY_BLOCKED", 403),
            ("INVALID_EMBEDDING_INPUTS", 400),
        ):
            with self.subTest(code=code):
                error = await self.failure(status, {"code": code})
                self.assertEqual(error.stage, INTERNAL_CONTROL_PLANE)
                self.assertEqual(embedding_http_exception(error).status_code, status)
                self.assertEqual(error.code, code)

    async def test_unknown_unauthorized_responses_are_sanitized_and_remain_denied(self):
        for status in (401, 403):
            with self.subTest(status=status):
                secret = "unexpected-secret-value"
                error = await self.failure(status, {"code": secret, "message": secret})
                self.assertEqual(error.code, "INTERNAL_GATEWAY_AUTHORIZATION_DENIED")
                self.assertEqual(error.stage, INTERNAL_CONTROL_PLANE)
                response = embedding_http_exception(error)
                self.assertEqual(response.status_code, status)
                self.assertNotIn(secret, str(error))
                self.assertNotIn(secret, str(response.detail))

    async def test_unknown_request_rejections_keep_4xx_without_echoing_arbitrary_codes(self):
        for status in (400, 404, 409, 422):
            with self.subTest(status=status):
                error = await self.failure(status, {"code": {"unexpected": "value"}})
                self.assertEqual(error.code, "INTERNAL_GATEWAY_REQUEST_REJECTED")
                self.assertEqual(error.stage, INTERNAL_CONTROL_PLANE)
                self.assertEqual(embedding_http_exception(error).status_code, status)

    async def test_provider_authentication_is_not_misrepresented_as_rag_authorization(self):
        error = await self.failure(403, {"code": "EMBEDDING_AUTH_FAILED"})
        self.assertEqual(error.code, "EMBEDDING_AUTH_FAILED")
        self.assertEqual(error.stage, EMBEDDING_PROVIDER)
        response = embedding_http_exception(error)
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.detail, {"code": "EMBEDDING_AUTH_FAILED"})

    async def test_provider_timeout_keeps_its_stage_and_rate_limit_keeps_retry_after(self):
        error = await self.failure(504, {"code": "EMBEDDING_PROVIDER_TIMEOUT"})
        self.assertEqual(error.stage, EMBEDDING_PROVIDER)
        self.assertEqual(embedding_http_exception(error).status_code, 502)
        rate_limited = await self.failure(
            429, {"code": "EMBEDDING_RATE_LIMITED"}, {"Retry-After": "7"}
        )
        response = embedding_http_exception(rate_limited)
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers, {"Retry-After": "7.0"})

    async def test_transport_timeouts_are_control_plane_failures(self):
        for timeout in (httpx.ConnectTimeout, httpx.ReadTimeout):
            with self.subTest(timeout=timeout):
                async def handler(request):
                    raise timeout("fixture timeout", request=request)

                client = LoreHelmEmbeddingClient(
                    base_url="http://fixture.invalid",
                    transport=httpx.MockTransport(handler),
                )
                with self.assertRaises(LoreHelmEmbeddingError) as captured:
                    await client.embed_inputs(
                        context=self.context(), inputs=["fixture input"]
                    )
                self.assertEqual(captured.exception.code, "INTERNAL_BACKEND_TIMEOUT")
                self.assertEqual(captured.exception.stage, INTERNAL_CONTROL_PLANE)

    async def test_valid_gateway_result_still_passes_real_identity_and_vector_validation(self):
        context = self.context()

        async def handler(request):
            self.assertEqual(
                request.headers["Authorization"], f"Bearer {context.bearer_token}"
            )
            return httpx.Response(200, json={
                "profileId": context.profile_id,
                "embeddingFingerprint": context.fingerprint,
                "dimensions": 2,
                "vectors": [[0.0, 1.0]],
            })

        result = await LoreHelmEmbeddingClient(
            base_url="http://fixture.invalid",
            transport=httpx.MockTransport(handler),
        ).embed_inputs(context=context, inputs=["fixture input"])
        self.assertEqual(result.vectors, [[0.0, 1.0]])
        self.assertEqual(result.dimensions, 2)


if __name__ == "__main__":
    unittest.main()
