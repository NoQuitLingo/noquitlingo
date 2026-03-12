import pytest
from fastapi import HTTPException

from app.api.routers.aui import aui_debug, aui_input
from app.services.aui.renderer import AUIComponent, AUIRenderPacket


@pytest.mark.asyncio
async def test_debug_render_ui_returns_renderer_packet(monkeypatch):
    expected = AUIRenderPacket(
        intention="debug",
        ui=AUIComponent(
            component="MarkdownMessage",
            props={"title": "Debug"},
        ),
        fallback_text="Debug",
    )

    monkeypatch.setattr(aui_debug.aui_renderer, "render", lambda **kwargs: expected)

    req = aui_debug.DebugRenderRequest(intent="test", data={"x": 1}, user_level=2)
    result = await aui_debug.debug_render_ui(req)
    assert result.intention == "debug"
    assert result.ui.props["title"] == "Debug"


@pytest.mark.asyncio
async def test_handle_aui_input_success_and_failure(monkeypatch):
    async def fake_submit_input(db, input_data):
        return input_data.action != "fail"

    monkeypatch.setattr(aui_input.input_service, "submit_input", fake_submit_input)

    ok = aui_input.AUIUserInput(session_id="s1", action="click", payload={"id": 1})
    result = await aui_input.handle_aui_input(ok, db=object())
    assert result == {"status": "accepted", "action": "click"}

    bad = aui_input.AUIUserInput(session_id="s1", action="fail", payload={})
    with pytest.raises(HTTPException) as exc:
        await aui_input.handle_aui_input(bad, db=object())
    assert exc.value.status_code == 500
