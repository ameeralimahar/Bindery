"""Small bounded conversion queue with Plus priority.

One job runs at a time. Paid jobs jump ahead of waiting free jobs, but never
interrupt a conversion that has already started. A cancelled waiter is removed
so the queue cannot stall.
"""
from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass, field


class QueueFull(Exception):
    pass


class JobConflict(Exception):
    pass


@dataclass
class _Waiter:
    job_id: str
    paid: bool
    event: asyncio.Event = field(default_factory=asyncio.Event)
    cancelled: bool = False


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
            order = [w.job_id for w in self._paid] + [w.job_id for w in self._free]
            return {
                "state": "queued",
                "position": order.index(job_id) + 1,
                "waiting": len(order),
            }
        return {"state": "unknown", "position": 0, "waiting": len(waiting)}

    def _start_next_locked(self) -> None:
        if self._running is not None:
            return
        nxt = self._paid.popleft() if self._paid else (
            self._free.popleft() if self._free else None
        )
        while nxt and nxt.cancelled:
            self._jobs.pop(nxt.job_id, None)
            nxt = self._paid.popleft() if self._paid else (
                self._free.popleft() if self._free else None
            )
        if nxt:
            self._running = nxt
            nxt.event.set()

    async def acquire(self, job_id: str, paid: bool) -> _Waiter:
        async with self._lock:
            if job_id in self._jobs:
                raise JobConflict()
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
        try:
            await waiter.event.wait()
        except asyncio.CancelledError:
            await self.release(waiter)
            raise
        if waiter.cancelled:
            raise asyncio.CancelledError()
        return waiter

    async def release(self, waiter: _Waiter | str) -> None:
        async with self._lock:
            if isinstance(waiter, str):
                current = self._jobs.get(waiter)
                if current is None:
                    return
                waiter = current
            waiter.cancelled = True
            self._jobs.pop(waiter.job_id, None)
            if self._running is waiter:
                self._running = None
                self._start_next_locked()
                return
            self._paid = deque(w for w in self._paid if w is not waiter)
            self._free = deque(w for w in self._free if w is not waiter)
            if self._running is None:
                self._start_next_locked()
