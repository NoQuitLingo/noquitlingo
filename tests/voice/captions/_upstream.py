"""In-memory caption transport; only the provider socket is replaced."""

import asyncio
import json


class FakeUpstream:
    def __init__(self) -> None:
        self.sent: list[object] = []
        self.incoming: asyncio.Queue[object] = asyncio.Queue()
        self.closed = False

    async def send(self, message):
        self.sent.append(message)

    async def close(self):
        self.closed = True

    def __aiter__(self):
        return self

    async def __anext__(self):
        item = await self.incoming.get()
        if item is StopAsyncIteration:
            raise StopAsyncIteration
        return item

    async def emit(self, payload):
        await self.incoming.put(
            payload if isinstance(payload, bytes) else json.dumps(payload)
        )


class FunAsrUpstream(FakeUpstream):
    def __init__(self, sentence):
        super().__init__()
        self.sentence = sentence

    async def send(self, message):
        await super().send(message)
        if isinstance(message, bytes):
            return
        header = json.loads(message)["header"]
        action = header["action"]
        if action == "run-task":
            await self.emit({"header": {"event": "task-started"}})
            return
        assert action == "finish-task"
        await self.emit(
            {
                "header": {"event": "result-generated"},
                "payload": {"output": {"sentence": self.sentence}},
            }
        )
        await self.emit(
            {"header": {"event": "task-finished", "task_id": header["task_id"]}}
        )
