// billing · ja（components/billing.js：应用里的充值与订阅）
export default {
  "topUp": "チャージ",
  "title": "チャージ",
  "loadFailed": "チャージ情報を読み込めませんでした",
  "retry": "再試行",
  "unavailable": "Modelflare はまだアプリ内でのチャージに対応していません。Web でチャージしてください。入金されると残高は自動で更新されます。",
  "openWeb": "Web で開く",
  "manageOnWeb": "注文履歴・請求書・プランの管理",
  "webHint": "注文履歴、請求書、法人・大口チャージは Web で行えます。",
  "quoteFailed": "料金を計算できませんでした。しばらくしてからもう一度お試しください",
  "tabs": {
    "credits": "クレジット",
    "plans": "サブスクリプション"
  },
  "method": {
    "card": "カード",
    "link": "Link",
    "alipay": "Alipay",
    "wechat_pay": "WeChat Pay",
    "cashapp": "Cash App Pay",
    "more": "その他の支払い方法",
    "crypto": "暗号資産"
  },
  "credits": {
    "amount": "チャージ金額",
    "credited": "{amount} 付与",
    "rate": "{rate} ボーナス",
    "moreAmounts": "ほかの金額を表示",
    "custom": "金額を指定（米ドル）",
    "customPlaceholder": "整数で入力",
    "range": "最低 {min}、最高 {max}",
    "method": "支払い方法",
    "noMethods": "現在利用できる支払い方法がありません。Web でチャージしてください。",
    "minimum": "一部の支払い方法は {amount} 以上から利用できます",
    "cryptoBonus": "USDT・USDC などの暗号資産で支払うと、チャージ額の {rate} 分のクレジットが追加で付与されます。",
    "secure": "安全な決済：支払い情報は決済事業者の安全なページで入力します。AnyModelBot と Modelflare にカード番号全体が伝わることはありません。"
  },
  "summary": {
    "title": "注文内容",
    "youPay": "お支払い額",
    "credited": "付与されるクレジット",
    "base": "基本クレジット",
    "packageBonus": "金額ボーナス（{rate}）",
    "recoveryBonus": "復帰ボーナス（{rate}）",
    "cryptoBonus": "暗号資産ボーナス（{rate}）",
    "coupon": "支払いクーポン",
    "invoiceFee": "請求書発行手数料",
    "method": "支払い方法",
    "pickMethod": "支払い方法を選択",
    "cryptoNote": "この金額とは別に、ネットワーク手数料とサービス手数料（約 1%）がかかります。為替レートは 10 分間固定されます。クレジットは実際に着金した金額で反映されます。暗号資産でのチャージは返金できません。",
    "taxNote": "適用される税金は Paddle が決済時に計算します。付与されるクレジットは変わりません。",
    "invoice": "この支払いの請求書が必要",
    "invoiceHint": "Stripe が決済ページで請求先住所と任意の税番号を入力していただきます。請求書発行手数料はこれを有効にした場合のみかかります。",
    "couponLabel": "支払いクーポン",
    "couponPlaceholder": "クーポンコードを入力",
    "applied": "適用済み",
    "apply": "適用",
    "couponMin": "{amount} 以上のチャージで利用できます",
    "continue": "{amount} を支払う",
    "continuePlain": "支払いに進む",
    "checkoutNote": "ブラウザで支払いページが開きます。支払いが済むとクレジットは自動で反映されます。"
  },
  "redeem": {
    "title": "引き換えコード",
    "maintenance": "引き換えは現在メンテナンス中です。しばらくしてからもう一度お試しください。",
    "placeholder": "引き換えコードを入力",
    "submit": "引き換える",
    "done": "引き換えました。クレジットが残高に追加されました",
    "failed": "引き換えできませんでした"
  },
  "plans": {
    "scope": "サブスクリプションのクレジットは、すべてのテキスト・チャットモデルで使えます。",
    "current": "現在のプラン",
    "manage": "Web で管理",
    "nextRefresh": "次回リセット",
    "noReset": "リセットなし",
    "validity": "有効期間",
    "renewal": "更新方法",
    "renewals": {
      "auto": "自動更新",
      "ending": "今期の終了で終了",
      "none": "自動更新なし",
      "past_due": "更新に失敗"
    },
    "changeScheduled": "次回の更新時にプランが変更される予定です。",
    "empty": "購入できるプランはありません",
    "unlimited": "無制限",
    "currentPlan": "現在のプラン",
    "changeOnWeb": "Web で変更",
    "limitReached": "上限に達しました",
    "limitNote": "購入上限に達しました（{count}/{limit}）",
    "subscribe": "申し込む",
    "extra": "{percent}% お得",
    "price": "プラン料金",
    "credits": "付与クレジット",
    "bonusIncluded": "うち {amount} はボーナス",
    "botBonus": "さらに AnyModelBot クレジット {amount}",
    "installments": {
      "other": "{count} 回に分けて付与"
    },
    "perPeriod": "{period} {amount} 付与",
    "resets": "クレジットは{period}リセット",
    "unit": {
      "year": {
        "other": "{count} 年"
      },
      "month": {
        "other": "{count} か月"
      },
      "day": {
        "other": "{count} 日"
      },
      "hour": {
        "other": "{count} 時間"
      },
      "minute": {
        "other": "{count} 分"
      }
    },
    "reset": {
      "daily": "毎日",
      "weekly": "毎週",
      "monthly": "毎月",
      "every": "{span}ごと"
    }
  },
  "buy": {
    "title": "プランを申し込む · {plan}",
    "reset": "クレジットのリセット",
    "botBonus": "AnyModelBot クレジット",
    "due": "お支払い額",
    "promo": "期間限定：このプランには残高 {amount} が追加で付きます。",
    "changeOnWeb": "すでに有効なサブスクリプションがあります。プラン変更は登録済みの支払い方法に直接請求されるため、Web で行ってください。",
    "current": "現在ご利用中のプランです。",
    "unavailable": "このプランは現在購入できません。",
    "couponLabel": "サブスクリプションのクーポン",
    "couponHint": "今回のお支払いにのみ適用されます。更新時は通常料金です。",
    "oneTime": "1 回払い · 自動更新なし",
    "autoRenew": "自動更新・いつでも解約可",
    "oneTimeNote": "1 回払いです。このサブスクリプションは自動更新されません。",
    "autoRenewNote": "自動更新されます。自動更新はいつでも Web で停止できます。",
    "policy": "購入を確定すると、{policy}に同意したものとみなされます。",
    "policyName": "チャージおよび返金ポリシー"
  },
  "pay": {
    "title": "支払いを完了してください",
    "scan": "WeChat でスキャンして支払う",
    "resumed": "未完了の注文があります",
    "success": "支払いを確認しました",
    "expired": "支払いの期限が切れました",
    "failed": "支払いに失敗しました",
    "scanHint": "WeChat でスキャンして支払ってください。支払いが済むとこの画面は自動で更新されます。",
    "openedBody": "ブラウザで支払いページを開きました。支払いが済むとこの画面は自動で更新されます。",
    "openBody": "「支払いページを開く」を押してブラウザで支払ってください。支払いが済むとこの画面は自動で更新されます。",
    "resumedBody": "支払いが済んでいない注文があります。支払いを続けるか、注文を閉じて新しく注文してください。",
    "paddleNote": "支払いページは Modelflare のサイト上にあるため、ブラウザで同じアカウントにログインしている必要があります。",
    "waiting": "支払いを待っています…",
    "successTopup": "クレジットが付与され、残高が更新されました。",
    "successSubscription": "サブスクリプションが有効になりました。",
    "expiredBody": "この注文は期限切れです。新しく注文してください。",
    "failedBody": "この支払いは完了しませんでした。新しく注文するか、別の支払い方法をお試しください。",
    "orderNo": "注文番号",
    "copyOrder": "注文番号をコピー",
    "cancel": "注文を閉じる",
    "check": "支払い状況を確認",
    "open": "支払いページを開く",
    "done": "完了",
    "cancelTitle": "この注文を閉じますか？",
    "cancelBody": "注文を閉じると、この支払いページは使えなくなります。すでに支払った場合は、先に支払い状況を確認してください。",
    "cancelPending": "注文を閉じられませんでした。決済事業者が処理中です。先に支払い状況を確認してください。",
    "cancelled": "注文を閉じました"
  }
};
