"""Bounded, in-process cache for immutable metadata reads."""

from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import Future
from threading import Lock
from typing import Generic, TypeVar

Key = TypeVar("Key")
Value = TypeVar("Value")


class MetadataReadCache(Generic[Key, Value]):
    def __init__(self, max_entries: int, max_weight: int, weight: Callable[[Value], int]):
        self._max_entries = max_entries
        self._max_weight = max_weight
        self._weight = weight
        self._entries: OrderedDict[Key, tuple[Value, int]] = OrderedDict()
        self._pending: dict[Key, Future[Value]] = {}
        self._total_weight = 0
        self._lock = Lock()

    def get_or_read(self, key: Key, read: Callable[[], Value]) -> Value:
        with self._lock:
            if key in self._entries:
                self._entries.move_to_end(key)
                return self._entries[key][0]
            pending = self._pending.get(key)
            if pending is None:
                self._pending[key] = Future()

        if pending is not None:
            return pending.result()

        try:
            value = read()
            weight = self._weight(value)
        except BaseException as exc:
            with self._lock:
                self._pending.pop(key).set_exception(exc)
            raise

        with self._lock:
            if weight <= self._max_weight:
                self._entries[key] = (value, weight)
                self._total_weight += weight
                while (
                    len(self._entries) > self._max_entries or self._total_weight > self._max_weight
                ):
                    _, (_, evicted_weight) = self._entries.popitem(last=False)
                    self._total_weight -= evicted_weight
            self._pending.pop(key).set_result(value)
        return value
