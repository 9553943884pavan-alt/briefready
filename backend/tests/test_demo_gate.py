"""The public demo budget must reject bursts before any paid quota is spent."""

import asyncio

from app import demo_gate
from app.demo_gate import DemoGate


def test_concurrent_attempts_are_bounded() -> None:
    async def check() -> None:
        gate = DemoGate()
        assert await gate.acquire() is None
        assert await gate.acquire() is None
        assert await gate.acquire() == 5
        await gate.release()
        assert await gate.acquire() is None
        await gate.release()
        await gate.release()

    asyncio.run(check())


def test_minute_and_day_budgets_recover(monkeypatch) -> None:
    clock = [100.0]
    monkeypatch.setattr(demo_gate.time, "monotonic", lambda: clock[0])

    async def check() -> None:
        gate = DemoGate()
        for _ in range(8):
            assert await gate.acquire() is None
            await gate.release()
        assert await gate.acquire() == 61

        for minute in range(1, 10):
            clock[0] = 100.0 + minute * 61
            for _ in range(8):
                assert await gate.acquire() is None
                await gate.release()

        first_wait = await gate.acquire()
        assert first_wait is not None and first_wait > 85_000
        clock[0] += 61
        assert await gate.acquire() == first_wait - 61

        clock[0] = 100.0 + 86_401
        assert await gate.acquire() is None
        await gate.release()

    asyncio.run(check())
