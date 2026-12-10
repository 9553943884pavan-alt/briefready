"""Small per-process request budget for the anonymous hackathon demo.

This protects a single free service instance from accidental bursts. It is not
an identity check or a distributed rate limiter.
"""

import asyncio
import time
from collections import deque


class DemoGate:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._minute: deque[float] = deque()
        self._day: deque[float] = deque()
        self._active = 0

    async def acquire(self) -> int | None:
        """Reserve one provider attempt, or return a bounded retry delay."""
        async with self._lock:
            now = time.monotonic()
            while self._minute and now - self._minute[0] >= 60:
                self._minute.popleft()
            while self._day and now - self._day[0] >= 86_400:
                self._day.popleft()

            if self._active >= 2:
                return 5
            if len(self._minute) >= 8:
                return max(1, int(61 - (now - self._minute[0])))
            if len(self._day) >= 80:
                return max(1, int(86_401 - (now - self._day[0])))

            self._minute.append(now)
            self._day.append(now)
            self._active += 1
            return None

    async def release(self) -> None:
        async with self._lock:
            self._active -= 1
