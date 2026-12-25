"""Hands every update of the replay to every browser connected to /ws/alerts."""

import asyncio
import json
from collections.abc import Iterator
from contextlib import contextmanager

# So many messages may wait for one browser: about two minutes of a replay at 60x. One that
# is further behind is stuck, and keeping more for it would only fill the memory.
MAX_WAITING = 256


class Feed:
    def __init__(self):
        self._queues = set()  # one for each browser

    def publish(self, seq: int, type_: str, data: dict) -> None:
        """Put a message in every queue. This never waits, however slow a browser is."""
        text = json.dumps({"seq": seq, "type": type_, "data": data})
        for queue in tuple(self._queues):
            if queue.full():
                self._cut_off(queue)
            else:
                queue.put_nowait(text)

    @contextmanager
    def subscribe(self) -> Iterator[asyncio.Queue[str | None]]:
        """The messages from now on. None means: too slow, no more will come."""
        queue = asyncio.Queue(MAX_WAITING)
        self._queues.add(queue)
        try:
            yield queue
        finally:
            self._queues.discard(queue)

    def _cut_off(self, queue: asyncio.Queue) -> None:
        self._queues.discard(queue)
        while not queue.empty():
            queue.get_nowait()
        queue.put_nowait(None)
