"""毎朝の通知係（GitHub Actions から動かす）

1. スプレッドシート（Apps Script）に「daily」を頼む
   → 買う時期が近い定期品が買い物メモに入り、通知の文面と送り先が返ってくる
2. 文面があれば、登録されている全部のiPhoneに通知を送る
3. もう使われていない端末（アプリを消した等）はスプレッドシートから消す

使い方:
  python push/remind.py          毎朝の仕事
  python push/remind.py test     全部の端末にテスト通知だけ送る
  python push/remind.py dry      スプレッドシートには頼むが、通知は送らずに表示だけする
  python push/remind.py added    家族が買い物メモに追加した物を、追加した人以外に知らせる

必要な環境変数（GitHub の Secrets に入れる）:
  GAS_URL       Apps Script のウェブアプリURL
  GAS_TOKEN     合言葉
  VAPID_PRIVATE 通知用の秘密鍵
"""
import json
import os
import sys
import time

import requests

APP_URL = "https://24tu.github.io/kaimono-app/"
VAPID_SUB = "https://24tu.github.io"   # 通知の送り主（決まりでパスなしのURLかメールアドレス）


def ask(action, **payload):
    res = requests.post(
        os.environ["GAS_URL"],
        data=json.dumps({"token": os.environ["GAS_TOKEN"], "action": action, **payload}),
        headers={"Content-Type": "text/plain;charset=utf-8"},
        timeout=60,
    )
    res.raise_for_status()
    j = res.json()
    if not j.get("ok"):
        raise SystemExit(f"スプレッドシートがエラーを返しました: {j.get('error')}")
    return j


def send_all(subs, message):
    from pywebpush import WebPushException, webpush

    data = json.dumps({**message, "url": APP_URL}, ensure_ascii=False)
    sent = 0
    for s in subs:
        try:
            webpush(
                subscription_info={"endpoint": s["endpoint"], "keys": {"p256dh": s["p256dh"], "auth": s["auth"]}},
                data=data,
                vapid_private_key=os.environ["VAPID_PRIVATE"].strip(),
                vapid_claims={"sub": VAPID_SUB},
                ttl=12 * 3600,
                headers={"Urgency": "normal"},
            )
            sent += 1
        except WebPushException as e:
            code = e.response.status_code if e.response is not None else None
            if code in (404, 410):
                print("使われていない端末を1台消します")
                ask("unsubscribe", id=s["id"])
            else:
                print(f"送れなかった端末があります（{code}）")
    return sent


def notify_added():
    j = ask("added")
    items = j["items"]
    print(f"追加された物 {len(items)}件")
    if not items:
        return
    sent = 0
    for s in j["subs"]:
        mine = (s.get("who") or "").strip()
        others = [x for x in items if x["by"].strip() != mine] if mine else items
        if not others:
            continue
        people = "・".join(dict.fromkeys(x["by"] for x in others))
        names = "、".join(dict.fromkeys(x["name"] + (f"（{x['memo']}）" if x["memo"] else "") for x in others))
        message = {"title": f"🛒 {people}が買い物メモに追加", "body": names, "tag": f"added-{int(time.time())}"}
        sent += send_all([s], message)
    print(f"{sent}台に送りました")


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "daily"
    if mode == "added":
        notify_added()
        return
    if mode == "test":
        subs = ask("subs")["subs"]
        message = {"title": "🛒 テスト通知", "body": "おかいものメモの通知が届きました", "tag": "test"}
    else:
        j = ask("daily")
        print(f"{j['today']}: 新しく入れた物 {len(j['added'])}件 / 知らせ直す物 {len(j['waiting'])}件")
        subs, message = j["subs"], j.get("notify")

    if not message:
        print("今日は知らせることがありません")
        return
    # 公開リポジトリの実行ログは誰でも見られるので、品名や名前は出さない
    print(f"通知を {len(subs)}台に送ります")
    if mode == "dry":
        if os.environ.get("SHOW_TEXT"):   # PCで確かめるときだけ文面を出す
            print(message)
        return
    if not subs:
        print("通知を受け取る端末がまだありません（アプリの設定で「通知を受け取る」を押してください）")
        return
    send_all(subs, message)


if __name__ == "__main__":
    main()
