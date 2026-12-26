"""The time, for everything that has to wait. The tests use a clock that they move themselves."""

import asyncio
import time


class Clock:
    """Real time."""

    def now(self) -> float:
        return time.monotonic()

    async def sleep(self, seconds: float) -> None:
        await asyncio.sleep(seconds)
