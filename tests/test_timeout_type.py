import openai

from astra.providers.pool import _build_timeout


def test_timeout_is_the_type_the_installed_openai_accepts():
    # openai 3.x rejects httpx.Timeout; building the client raised TypeError.
    assert type(_build_timeout(60, 5)) is type(openai.DEFAULT_TIMEOUT)
    openai.AsyncOpenAI(api_key="x", timeout=_build_timeout(60, 5))
