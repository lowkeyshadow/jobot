"""Job source adapters."""

from __future__ import annotations

from .ashby import AshbyAdapter
from .base import Adapter, FetchResult
from .feeds import FeedAdapter
from .greenhouse import GreenhouseAdapter
from .hn import HackerNewsHiringAdapter
from .lever import LeverAdapter
from .smartrecruiters import SmartRecruitersAdapter
from .yc import YCombinatorAdapter

SOURCE_ADAPTERS = {
    "greenhouse": GreenhouseAdapter,
    "lever": LeverAdapter,
    "ashby": AshbyAdapter,
    "smartrecruiters": SmartRecruitersAdapter,
    "hn": HackerNewsHiringAdapter,
    "yc": YCombinatorAdapter,
}

__all__ = [
    "Adapter",
    "AshbyAdapter",
    "FetchResult",
    "FeedAdapter",
    "GreenhouseAdapter",
    "HackerNewsHiringAdapter",
    "LeverAdapter",
    "SmartRecruitersAdapter",
    "SOURCE_ADAPTERS",
    "YCombinatorAdapter",
    "build_adapter",
]


def build_adapter(adapter: str, token: str, label: str | None = None) -> Adapter:
    """Instantiate an ATS or discovery adapter by name."""

    try:
        factory = SOURCE_ADAPTERS[adapter]
    except KeyError as exc:
        raise ValueError(f"unsupported adapter: {adapter}") from exc
    return factory(token, label)
