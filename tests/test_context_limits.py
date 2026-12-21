from astra.context import ContextManager, ContextPolicy


def test_overhead_reported_by_provider_still_triggers_clearing():
    cm = ContextManager(ContextPolicy(max_tokens=10_000, keep_last_tool_results=1))
    messages = [{"role": "tool", "content": "x" * 8000} for _ in range(4)]
    out = cm.prepare(messages, last_prompt_tokens=12_000)
    assert out[0]["content"] == cm.policy.clear_placeholder
    assert messages[0]["content"] != cm.policy.clear_placeholder
    assert cm.shrink(messages)[-1]["content"] != cm.policy.clear_placeholder
