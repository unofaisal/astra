# tests/test_api_models.py
"""POST /providers/models and GET /providers in examples/api/main.py."""
import os

import httpx
import pytest

os.environ.setdefault("ASTRA_API_KEY", "fake")


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("ASTRA_DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setenv("ASTRA_PROVIDER", "openai")
    import importlib

    import examples.api.main as api_main

    importlib.reload(api_main)
    from fastapi.testclient import TestClient

    from astra.providers.catalog import ModelCatalog

    requests: list[httpx.Request] = []

    def handler(req):
        requests.append(req)
        return httpx.Response(200, json={"data": [{"id": f"{req.url.host}-model"}]})

    api_main._model_catalog = ModelCatalog(
        fallback=api_main.MODEL_CHOICES, transport=httpx.MockTransport(handler)
    )
    return TestClient(api_main.app), api_main, requests


def test_providers_lists_every_registry_provider_with_curated_fallbacks(api):
    tc, _, _ = api
    body = tc.get("/providers").json()
    from astra.providers.registry import get_provider_choices

    assert set(body) == set(get_provider_choices())
    assert body["openai"]  # curated
    assert body["cerebras"] == []  # supported, just not curated


def test_saved_provider_uses_the_saved_key(api):
    tc, _, requests = api
    r = tc.post("/providers/models", json={"provider": "openai"})
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "live" and body["models"] == ["api.openai.com-model"]
    assert requests[0].headers["authorization"] == "Bearer fake"


def test_other_provider_never_borrows_the_saved_key(api):
    tc, _, requests = api
    r = tc.post("/providers/models", json={"provider": "groq"})
    body = r.json()
    assert requests == []  # the OpenAI key must not be sent to Groq
    assert body["source"] == "fallback" and "API key" in body["error"]


def test_other_provider_with_a_typed_key_goes_live(api):
    tc, _, requests = api
    r = tc.post("/providers/models", json={"provider": "groq", "api_key": " gsk-typed "})
    assert r.json()["source"] == "live"
    assert str(requests[0].url) == "https://api.groq.com/openai/v1/models"
    assert requests[0].headers["authorization"] == "Bearer gsk-typed"


def test_base_url_override_and_empty_string_meaning_default(api):
    tc, _, requests = api
    tc.post("/providers/models", json={"provider": "openai", "base_url_override": "https://proxy.example/v1"})
    assert str(requests[-1].url) == "https://proxy.example/v1/models"
    tc.post("/providers/models", json={"provider": "openai", "base_url_override": "", "refresh": True})
    assert str(requests[-1].url) == "https://api.openai.com/v1/models"


def test_cache_and_refresh(api):
    tc, _, requests = api
    tc.post("/providers/models", json={"provider": "openai"})
    assert tc.post("/providers/models", json={"provider": "openai"}).json()["source"] == "cached"
    assert len(requests) == 1
    assert tc.post("/providers/models", json={"provider": "openai", "refresh": True}).json()["source"] == "live"
    assert len(requests) == 2


def test_unknown_provider_is_404(api):
    tc, _, _ = api
    assert tc.post("/providers/models", json={"provider": "nope"}).status_code == 404


def test_response_never_contains_the_key(api):
    tc, _, _ = api
    r = tc.post("/providers/models", json={"provider": "groq", "api_key": "gsk-very-secret"})
    assert "gsk-very-secret" not in r.text
