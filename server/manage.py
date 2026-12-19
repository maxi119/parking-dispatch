# Copyright (c) 2026 maxi119. All rights reserved. 版權所有，未經授權不得複製、修改或散布。詳見 LICENSE。
"""帳號管理指令（在主機上執行）：

    python3 server/manage.py adduser admin --role admin --name 系統管理者
    python3 server/manage.py passwd admin
    python3 server/manage.py list

密碼用互動方式輸入；自動化時可加 --password-stdin 由標準輸入讀取。
"""

import argparse
import getpass
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from auth import ROLES, Auth, AuthError  # noqa: E402
from store import Store  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


def read_password(args):
    if args.password_stdin:
        return sys.stdin.readline().rstrip("\n")
    pw = getpass.getpass("密碼：")
    if pw != getpass.getpass("再輸入一次："):
        sys.exit("兩次密碼不一致")
    return pw


def main(argv=None):
    p = argparse.ArgumentParser(description="場站停車調度：帳號管理")
    p.add_argument("--db", default=str(ROOT / "data" / "parking.sqlite"))
    sub = p.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("adduser", help="新增帳號")
    a.add_argument("username")
    a.add_argument("--role", choices=list(ROLES), default="dispatcher")
    a.add_argument("--name", default="")
    a.add_argument("--password-stdin", action="store_true")

    w = sub.add_parser("passwd", help="重設密碼（也會解除停用）")
    w.add_argument("username")
    w.add_argument("--password-stdin", action="store_true")

    sub.add_parser("list", help="列出帳號")
    args = p.parse_args(argv)

    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    store = Store(args.db)
    auth = Auth(store)
    try:
        if args.cmd == "list":
            for u in auth.list_users():
                flag = "（停用）" if u["disabled"] else ""
                print(f"{u['id']:>3}  {u['username']:<16} {ROLES[u['role']]:<6} {u['name']}{flag}")
        elif args.cmd == "adduser":
            u = auth.create_user(args.username, args.name, args.role, read_password(args))
            print(f"已建立：{u['username']}（{ROLES[u['role']]}）")
        elif args.cmd == "passwd":
            u = next((x for x in auth.list_users() if x["username"].lower() == args.username.lower()), None)
            if not u:
                sys.exit("找不到帳號")
            auth.update_user(u["id"], password=read_password(args), disabled=False)
            print(f"已重設 {u['username']} 的密碼")
    except AuthError as e:
        sys.exit(f"失敗：{e}")
    finally:
        store.close()


if __name__ == "__main__":
    main()
