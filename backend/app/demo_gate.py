"""Small per-process request budget for the anonymous hackathon demo.

This protects a single free service instance from accidental bursts. It is not
an identity check or a distributed rate limiter.
"""

import asyncio
import time
from collections import deque

MINUTE_WINDOW_SECONDS = 60
DAY_WINDOW_SECONDS = 86_400
MINUTE_ATTEMPT_LIMIT = 8
DAY_ATTEMPT_LIMIT = 80
MAX_ACTIVE_ANALYSES = 2
BUSY_RETRY_SECONDS = 5
WAIT_ROUNDING_SECONDS = 1


class DemoGate:
    """Bound provider attempts for one anonymous demo process."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._minute: deque[float] = deque()
        self._day: deque[float] = deque()
        self._active = 0

    async def acquire(self) -> int | None:
        """Reserve one provider attempt, or return a bounded retry delay."""
        async with self._lock:
            now = time.monotonic()
            while self._minute and now - self._minute[0] >= MINUTE_WINDOW_SECONDS:
                self._minute.popleft()
            while self._day and now - self._day[0] >= DAY_WINDOW_SECONDS:
                self._day.popleft()

            minute_wait = (
                max(
                    1,
                    int(
                        MINUTE_WINDOW_SECONDS
                        + WAIT_ROUNDING_SECONDS
                        - (now - self._minute[0])
                    ),
                )
                if len(self._minute) >= MINUTE_ATTEMPT_LIMIT
                else 0
            )
            day_wait = (
                max(
                    1,
                    int(
                        DAY_WINDOW_SECONDS
                        + WAIT_ROUNDING_SECONDS
                        - (now - self._day[0])
                    ),
                )
                if len(self._day) >= DAY_ATTEMPT_LIMIT
                else 0
            )
            if minute_wait or day_wait:
                return max(minute_wait, day_wait)
            if self._active >= MAX_ACTIVE_ANALYSES:
                return BUSY_RETRY_SECONDS

            self._minute.append(now)
            self._day.append(now)
            self._active += 1
            return None

    async def release(self) -> None:
        """Release an active slot, even when the provider attempt failed."""

        async with self._lock:
            self._active -= 1
