"""Hands every update of the replay to every browser connected to /ws/alerts."""

import asyncio
import json
from collections.abc import Iterator
from contextlib import contextmanager

# So many messages may wait for one browser: about two minutes of a replay, or one minute with
# the market. One that is further behind is stuck, and keeping more would only fill the memory.
MAX_WAITING = 256


class Feed:
    def __init__(self):
        self._queues = {}  # one for each browser, and the topic that it has asked for

    def publish(self, seq: int, type_: str, data: dict, topic: str | None = None) -> None:
        """Put a message in every queue. This never waits, however slow a browser is.

        topic: a message only for those who have asked for this topic.
        """
        text = json.dumps({"seq": seq, "type": type_, "data": data})
        for queue, wanted in tuple(self._queues.items()):
            if topic and topic != wanted:
                continue
            if queue.full():
                self._cut_off(queue)
            else:
                queue.put_nowait(text)

    @contextmanager
    def subscribe(self, topic: str | None = None) -> Iterator[asyncio.Queue[str | None]]:
        """The messages from now on. None means: too slow, no more will come."""
        queue = asyncio.Queue(MAX_WAITING)
        self._queues[queue] = topic
        try:
            yield queue
        finally:
            self._queues.pop(queue, None)

    def _cut_off(self, queue: asyncio.Queue) -> None:
        self._queues.pop(queue, None)
        while not queue.empty():
            queue.get_nowait()
        queue.put_nowait(None)
