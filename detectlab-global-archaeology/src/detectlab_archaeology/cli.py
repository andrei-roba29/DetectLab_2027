"""Reproducible local commands; database writes are deliberately not automatic."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Optional, Sequence

from .export import export_outputs, write_reports
from .pipeline import run_etl
from .sources import PROJECT_ROOT
from .sql import iter_load_batches, schema_sql, validation_sql


def _project_root(value: str) -> Path:
    return Path(value).expanduser().resolve()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="detectlab-archaeology")
    commands = parser.add_subparsers(dest="command", required=True)

    etl = commands.add_parser("etl", help="run normalization and write processed JSONL artifacts")
    etl.add_argument("--project-root", default=str(PROJECT_ROOT))
    etl.add_argument("--export", action="store_true", help="also write local review exports and reports")

    export = commands.add_parser("export", help="export an existing verified run for local review")
    export.add_argument("--project-root", default=str(PROJECT_ROOT))

    sql = commands.add_parser("sql", help="write schema and run-validation SQL; do not execute it")
    sql.add_argument("--project-root", default=str(PROJECT_ROOT))
    sql.add_argument("--output-dir", default=str(PROJECT_ROOT / "sql"))
    sql.add_argument("--counts", action="store_true", help="render and count local insert batches without executing them")

    args = parser.parse_args(argv)
    root = _project_root(args.project_root)
    if args.command == "etl":
        summary = run_etl(root, write_outputs=True)
        if args.export:
            export_outputs(root)
            write_reports(root)
        print(json.dumps(summary, ensure_ascii=False, indent=2, sort_keys=True))
        return 0 if summary["ok"] else 1
    if args.command == "export":
        manifest = export_outputs(root)
        reports = write_reports(root)
        print(json.dumps({"export": manifest, "reports": {key: str(value) for key, value in reports.items()}}, indent=2, sort_keys=True))
        return 0
    if args.command == "sql":
        output = Path(args.output_dir).expanduser().resolve()
        output.mkdir(parents=True, exist_ok=True)
        (output / "schema.sql").write_text(schema_sql(), encoding="utf-8")
        (output / "validation.sql").write_text(validation_sql(root), encoding="utf-8")
        result = {"schema": str(output / "schema.sql"), "validation": str(output / "validation.sql"), "executed": False}
        if args.counts:
            batches = list(iter_load_batches(root))
            result["batches"] = len(batches)
            result["rows"] = sum(batch.rows for batch in batches)
            result["max_batch_bytes"] = max((batch.bytes for batch in batches), default=0)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    parser.error("unknown command")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
