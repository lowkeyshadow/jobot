"""Jobot scraper package."""

from __future__ import annotations

from .models import NormalizedJob, canonicalize_url, deterministic_id

__all__ = ["NormalizedJob", "canonicalize_url", "deterministic_id"]
__version__ = "0.1.0"
