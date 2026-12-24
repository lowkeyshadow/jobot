"""Job source adapters."""

from __future__ import annotations

from .ashby import AshbyAdapter
from .base import Adapter, FetchResult
from .feeds import FeedAdapter
from .greenhouse import GreenhouseAdapter
from .hn import HackerNewsHiringAdapter
from .japandev import JapanDevAdapter
from .lever import LeverAdapter
from .recruitee import RecruiteeAdapter
from .rippling import RipplingAdapter
from .smartrecruiters import SmartRecruitersAdapter
from .web3career import Web3CareerAdapter
from .workable import WorkableAdapter
from .yc import YCombinatorAdapter

SOURCE_ADAPTERS = {
    "greenhouse": GreenhouseAdapter,
    "lever": LeverAdapter,
    "workable": WorkableAdapter,
    "rippling": RipplingAdapter,
    "recruitee": RecruiteeAdapter,
    "ashby": AshbyAdapter,
    "smartrecruiters": SmartRecruitersAdapter,
    "hn": HackerNewsHiringAdapter,
    "yc": YCombinatorAdapter,
    "japandev": JapanDevAdapter,
    "web3career": Web3CareerAdapter,
}

__all__ = [
    "Adapter",
    "AshbyAdapter",
    "FetchResult",
    "FeedAdapter",
    "GreenhouseAdapter",
    "HackerNewsHiringAdapter",
    "JapanDevAdapter",
    "LeverAdapter",
    "RecruiteeAdapter",
    "RipplingAdapter",
    "SmartRecruitersAdapter",
    "SOURCE_ADAPTERS",
    "Web3CareerAdapter",
    "WorkableAdapter",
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
