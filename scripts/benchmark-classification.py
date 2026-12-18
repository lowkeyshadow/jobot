#!/usr/bin/env python3
"""Benchmark jobot_scraper.taxonomy.analyze against a ground-truth dataset."""

from __future__ import annotations

import argparse
import csv
import html
import importlib.util
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
SCRAPER_SRC = REPO_ROOT / "scraper" / "src"
if str(SCRAPER_SRC) not in sys.path:
    sys.path.insert(0, str(SCRAPER_SRC))

try:
    from jobot_scraper.taxonomy import analyze
except ModuleNotFoundError:
    _TAXONOMY_PATH = SCRAPER_SRC / "jobot_scraper" / "taxonomy.py"
    _SPEC = importlib.util.spec_from_file_location("jobot_scraper_taxonomy", _TAXONOMY_PATH)
    if _SPEC is None or _SPEC.loader is None:
        raise
    _MOD = importlib.util.module_from_spec(_SPEC)
    sys.modules[_SPEC.name] = _MOD
    _SPEC.loader.exec_module(_MOD)
    analyze = _MOD.analyze

_TAG_RE = re.compile(r"<[^>]+>")
_ID_KEYS = ("id", "job_id", "canonical_key", "apply_url", "url")
_ROLE_KEYS = ("role_category", "role", "expected_role", "primary_role", "label")
_SENIORITY_KEYS = (
    "experience_level",
    "seniority",
    "expected_experience_level",
    "expected_seniority",
    "exp",
)


def _load_records(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        raise FileNotFoundError(f"Input file not found: {path}")
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".csv":
        return [dict(row) for row in csv.DictReader(text.splitlines())]
    stripped = text.strip()
    if not stripped:
        return []
    if stripped.startswith("[") or stripped.startswith("{"):
        try:
            payload = json.loads(stripped)
        except json.JSONDecodeError:
            payload = None
        if isinstance(payload, list):
            if (
                len(payload) == 1
                and isinstance(payload[0], dict)
                and isinstance(payload[0].get("results"), list)
            ):
                return [item for item in payload[0]["results"] if isinstance(item, dict)]
            return [item for item in payload if isinstance(item, dict)]
        if isinstance(payload, dict):
            for key in ("results", "jobs", "items", "records", "data"):
                value = payload.get(key)
                if isinstance(value, list):
                    return [item for item in value if isinstance(item, dict)]
            return [payload]
    records: list[dict[str, Any]] = []
    for lineno, line in enumerate(stripped.splitlines(), start=1):
        entry = line.strip()
        if not entry:
            continue
        parsed = json.loads(entry)
        if not isinstance(parsed, dict):
            raise ValueError(f"{path}:{lineno}: expected JSON object")
        records.append(parsed)
    return records


def _first_present(record: dict[str, Any], keys: tuple[str, ...]) -> Any:
    for key in keys:
        value = record.get(key)
        if value is not None and str(value).strip() != "":
            return value
    return None


def _strip_html(raw_html: str) -> str:
    return html.unescape(_TAG_RE.sub(" ", raw_html))


def _parse_tags(raw_tags: Any) -> list[str]:
    if raw_tags is None:
        return []
    if isinstance(raw_tags, list):
        return [str(tag).strip() for tag in raw_tags if str(tag).strip()]
    if isinstance(raw_tags, str):
        stripped = raw_tags.strip()
        if stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
                if isinstance(parsed, list):
                    return [str(tag).strip() for tag in parsed if str(tag).strip()]
            except json.JSONDecodeError:
                pass
        return [part.strip() for part in re.split(r"[\s,]+", stripped) if part.strip()]
    return []


def _align_pairs(
    raw_records: list[dict[str, Any]], gt_records: list[dict[str, Any]]
) -> list[tuple[str, dict[str, Any], dict[str, Any]]]:
    raw_by_id: dict[str, dict[str, Any]] = {}
    for record in raw_records:
        rec_id = _first_present(record, _ID_KEYS)
        if rec_id is not None:
            raw_by_id[str(rec_id)] = record

    gt_has_ids = any(_first_present(record, _ID_KEYS) is not None for record in gt_records)
    pairs: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
    if raw_by_id and gt_has_ids:
        for index, gt in enumerate(gt_records):
            rec_id = _first_present(gt, _ID_KEYS)
            key = str(rec_id) if rec_id is not None else str(index)
            raw = raw_by_id.get(key)
            if raw is not None:
                pairs.append((key, raw, gt))
        return pairs

    if len(raw_records) != len(gt_records):
        raise ValueError(
            f"Cannot align --raw ({len(raw_records)}) and --gt ({len(gt_records)}) without matching IDs"
        )
    for index, (raw, gt) in enumerate(zip(raw_records, gt_records, strict=True)):
        rec_id = _first_present(raw, _ID_KEYS) or _first_present(gt, _ID_KEYS) or index
        pairs.append((str(rec_id), raw, gt))
    return pairs


def _description_from_raw(raw: dict[str, Any]) -> str:
    for key in ("description", "description_plain", "description_text", "description_snippet"):
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            return val
    raw_html = raw.get("description_html")
    if isinstance(raw_html, str) and raw_html.strip():
        return _strip_html(raw_html)
    return ""


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Benchmark jobot_scraper.taxonomy.analyze against ground-truth labels."
    )
    parser.add_argument("--raw", required=True, type=Path, help="Path to raw jobs JSON/JSONL/CSV")
    parser.add_argument("--gt", required=True, type=Path, help="Path to ground-truth JSON/JSONL/CSV")
    parser.add_argument(
        "--samples",
        type=int,
        default=10,
        help="Maximum sample misclassifications to print (default: 10)",
    )
    args = parser.parse_args()

    raw_records = _load_records(args.raw)
    gt_records = _load_records(args.gt)
    pairs = _align_pairs(raw_records, gt_records)
    if not pairs:
        print("No aligned records found between --raw and --gt.", file=sys.stderr)
        return 1

    role_correct = 0
    role_total = 0
    sen_correct = 0
    sen_total = 0
    tp: Counter[str] = Counter()
    fp: Counter[str] = Counter()
    fn: Counter[str] = Counter()
    confusion: Counter[tuple[str, str]] = Counter()
    misclassifications: list[dict[str, Any]] = []

    for rec_id, raw, gt in pairs:
        title = str(raw.get("title") or "")
        location = str(raw.get("location") or "")
        description = _description_from_raw(raw)
        raw_tags = (
            raw.get("base_tags")
            if "base_tags" in raw
            else raw.get("tags")
            if "tags" in raw
            else raw.get("tags_json")
        )
        base_tags = _parse_tags(raw_tags)
        source = str(raw.get("source") or "")

        pred = analyze(
            title=title,
            location=location,
            description=description,
            base_tags=base_tags,
            source=source,
        )

        gt_role_raw = _first_present(gt, _ROLE_KEYS)
        gt_role = str(gt_role_raw).strip() if gt_role_raw is not None else None
        gt_sen_raw = _first_present(gt, _SENIORITY_KEYS)
        gt_sen = str(gt_sen_raw).strip() if gt_sen_raw is not None else None

        role_mismatch = False
        sen_mismatch = False

        if gt_role is not None:
            role_total += 1
            if pred.role_category == gt_role:
                role_correct += 1
                tp[gt_role] += 1
            else:
                role_mismatch = True
                fp[pred.role_category] += 1
                fn[gt_role] += 1
                confusion[(gt_role, pred.role_category)] += 1

        if gt_sen is not None:
            sen_total += 1
            if pred.experience_level == gt_sen:
                sen_correct += 1
            else:
                sen_mismatch = True

        if (role_mismatch or sen_mismatch) and len(misclassifications) < max(0, args.samples):
            misclassifications.append(
                {
                    "id": rec_id,
                    "title": title,
                    "gt_role": gt_role,
                    "pred_role": pred.role_category,
                    "role_source": pred.role_source,
                    "role_confidence": pred.role_confidence,
                    "gt_seniority": gt_sen,
                    "pred_seniority": pred.experience_level,
                }
            )

    if role_total == 0:
        print("No ground-truth role labels found in --gt.", file=sys.stderr)
        return 1

    all_roles = sorted(set(tp) | set(fp) | set(fn))
    role_acc = role_correct / role_total

    print(f"Evaluated records: {len(pairs)} (role-labeled: {role_total}, seniority-labeled: {sen_total})")
    print(f"Primary-role accuracy: {role_acc:.2%} ({role_correct}/{role_total})")
    if sen_total > 0:
        print(f"Seniority accuracy:    {sen_correct / sen_total:.2%} ({sen_correct}/{sen_total})")
    else:
        print("Seniority accuracy:    N/A (no seniority labels in --gt)")

    print("\nPer-role Precision / Recall / F1:")
    print(f"{'Role':<14} {'Prec':>8} {'Recall':>8} {'F1':>8} {'Support':>8}")
    f1_scores: list[float] = []
    for role in all_roles:
        c_tp = tp[role]
        c_fp = fp[role]
        c_fn = fn[role]
        support = c_tp + c_fn
        prec = c_tp / (c_tp + c_fp) if (c_tp + c_fp) else 0.0
        rec = c_tp / support if support else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0
        f1_scores.append(f1)
        print(f"{role:<14} {prec:>8.4f} {rec:>8.4f} {f1:>8.4f} {support:>8d}")

    macro_f1 = sum(f1_scores) / len(f1_scores) if f1_scores else 0.0
    print(f"\nMacro-F1 ({len(f1_scores)} roles): {macro_f1:.4f}")

    print("\nRole confusion pairs (gt -> pred):")
    if confusion:
        for (gt_role, pred_role), count in confusion.most_common(15):
            print(f"  {gt_role} -> {pred_role}: {count}")
    else:
        print("  None")

    print(f"\nSample misclassifications (up to {max(0, args.samples)}):")
    if misclassifications:
        for item in misclassifications:
            parts = [f"[{item['id']}] {item['title']!r}"]
            if item["gt_role"] is not None and item["gt_role"] != item["pred_role"]:
                parts.append(
                    f"role: {item['gt_role']} -> {item['pred_role']} "
                    f"(source={item['role_source']}, conf={item['role_confidence']})"
                )
            if item["gt_seniority"] is not None and item["gt_seniority"] != item["pred_seniority"]:
                parts.append(
                    f"seniority: {item['gt_seniority']} -> {item['pred_seniority']}"
                )
            print("  - " + " | ".join(parts))
    else:
        print("  None")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
