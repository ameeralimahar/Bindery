"""Small bounded conversion queue with Plus priority.

One job runs at a time. Paid jobs jump ahead of waiting free jobs, but never
interrupt a conversion that has already started.
"""
from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass, field


class QueueFull(Exception):
    pass


@dataclass
class _Waiter:
    job_id: str
    paid: bool
    event: asyncio.Event = field(default_factory=asyncio.Event)


class PriorityQueue:
    def __init__(self, bound: int):
        self.bound = max(1, bound)
        self._paid: deque[_Waiter] = deque()
        self._free: deque[_Waiter] = deque()
        self._running: _Waiter | None = None
        self._jobs: dict[str, _Waiter] = {}
        self._lock = asyncio.Lock()

    def snapshot(self, job_id: str) -> dict:
        running = self._running.job_id if self._running else None
        waiting = [w.job_id for w in list(self._paid) + list(self._free)]
        if job_id == running:
            return {"state": "running", "position": 0, "waiting": len(waiting)}
        if job_id in waiting:
            # Position is 1-based among jobs still waiting, after the running job.
            order = [w.job_id for w in self._paid] + [w.job_id for w in self._free]
            return {
                "state": "queued",
                "position": order.index(job_id) + 1,
                "waiting": len(order),
            }
        return {"state": "unknown", "position": 0, "waiting": len(waiting)}

    async def acquire(self, job_id: str, paid: bool) -> None:
        async with self._lock:
            waiting = len(self._paid) + len(self._free)
            busy = self._running is not None
            if busy and waiting >= self.bound:
                raise QueueFull()
            waiter = _Waiter(job_id=job_id, paid=paid)
            self._jobs[job_id] = waiter
            if not busy:
                self._running = waiter
                waiter.event.set()
            elif paid:
                self._paid.append(waiter)
            else:
                self._free.append(waiter)
        await waiter.event.wait()

    async def release(self, job_id: str) -> None:
        async with self._lock:
            self._jobs.pop(job_id, None)
            if self._running and self._running.job_id == job_id:
                self._running = None
            nxt = self._paid.popleft() if self._paid else (
                self._free.popleft() if self._free else None
            )
            if nxt:
                self._running = nxt
                nxt.event.set()
