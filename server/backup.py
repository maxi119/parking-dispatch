# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""備份資料庫（服務執行中也可以）：

    python3 server/backup.py --db data/parking.sqlite --dir backups --keep 30
"""

import argparse
import sqlite3
import time
from pathlib import Path


def main(argv=None):
    p = argparse.ArgumentParser(description="備份場站停車調度資料庫")
    p.add_argument("--db", default="data/parking.sqlite")
    p.add_argument("--dir", default="backups")
    p.add_argument("--keep", type=int, default=30, help="保留最近幾份")
    args = p.parse_args(argv)

    out_dir = Path(args.dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    dest = out_dir / f"parking-{time.strftime('%Y%m%d-%H%M%S')}.sqlite"
    src = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    dst = sqlite3.connect(dest)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()

    files = sorted(out_dir.glob("parking-*.sqlite"))
    for old in files[: max(0, len(files) - args.keep)]:
        old.unlink()
    print(f"已備份：{dest}")


if __name__ == "__main__":
    main()
