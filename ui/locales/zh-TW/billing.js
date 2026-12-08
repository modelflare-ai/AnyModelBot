// billing · zh-TW（components/billing.js：应用里的充值与订阅）
export default {
  "topUp": "儲值",
  "title": "儲值",
  "loadFailed": "讀取儲值資訊失敗",
  "retry": "重試",
  "unavailable": "Modelflare 還不支援在應用程式裡儲值。請在網頁上儲值，到帳後餘額會自動更新。",
  "openWeb": "在網頁上開啟",
  "manageOnWeb": "訂單紀錄、發票和方案管理",
  "webHint": "訂單紀錄、發票和企業 / 大額儲值在網頁上。",
  "quoteFailed": "暫時算不出價格，請稍後再試",
  "tabs": {
    "credits": "額度",
    "plans": "訂閱"
  },
  "method": {
    "card": "信用卡",
    "link": "Link",
    "alipay": "支付寶",
    "wechat_pay": "微信支付",
    "cashapp": "Cash App Pay",
    "more": "更多付款方式",
    "crypto": "加密貨幣"
  },
  "credits": {
    "amount": "儲值金額",
    "credited": "到帳 {amount}",
    "rate": "贈送 {rate}",
    "moreAmounts": "查看更多儲值檔位",
    "custom": "自訂金額（美元）",
    "customPlaceholder": "輸入整數金額",
    "range": "最低 {min}，最高 {max}",
    "method": "付款方式",
    "noMethods": "暫時沒有可用的付款方式，請在網頁上儲值。",
    "minimum": "部分付款方式的最低儲值金額是 {amount}",
    "cryptoBonus": "用 USDT、USDC 等加密貨幣付款，額外多送儲值金額的 {rate}。",
    "secure": "安全結帳：付款資訊在支付服務商的安全頁面上填寫，AnyModelBot 和 Modelflare 都看不到你的完整卡號。"
  },
  "summary": {
    "title": "訂單摘要",
    "youPay": "你支付",
    "credited": "到帳額度",
    "base": "基礎額度",
    "packageBonus": "檔位贈送（{rate}）",
    "recoveryBonus": "補償加贈（{rate}）",
    "cryptoBonus": "加密貨幣加贈（{rate}）",
    "coupon": "付款優惠券",
    "invoiceFee": "發票處理費",
    "method": "付款方式",
    "pickMethod": "選擇付款方式",
    "cryptoNote": "需在此金額之外另付約 1% 的服務費及鏈上網路費；匯率鎖定 10 分鐘；按實際到帳金額入帳；加密貨幣儲值不支援退款。",
    "taxNote": "Paddle 在結帳時計算適用稅費，到帳額度保持不變。",
    "invoice": "我需要這筆付款的發票",
    "invoiceHint": "Stripe 會在結帳頁收集帳單地址和選填的稅號。只有開啟此項時才會加收發票處理費。",
    "couponLabel": "付款優惠券",
    "couponPlaceholder": "輸入優惠券代碼",
    "applied": "已套用",
    "apply": "套用",
    "couponMin": "儲值滿 {amount} 才能使用",
    "continue": "繼續支付 {amount}",
    "continuePlain": "繼續支付",
    "checkoutNote": "會在瀏覽器裡開啟付款頁面，付款完成後額度自動到帳。"
  },
  "redeem": {
    "title": "兌換碼",
    "maintenance": "兌換碼暫時維護中，請稍後再試。",
    "placeholder": "輸入兌換碼",
    "submit": "兌換",
    "done": "兌換成功，額度已到帳",
    "failed": "兌換沒有成功"
  },
  "plans": {
    "scope": "訂閱額度適用於所有文字與對話模型。",
    "current": "目前方案",
    "manage": "在網頁上管理",
    "nextRefresh": "下次重置",
    "noReset": "不重置",
    "validity": "有效期",
    "renewal": "續訂方式",
    "renewals": {
      "auto": "自動續訂",
      "ending": "本週期結束後到期",
      "none": "不自動續訂",
      "past_due": "續訂失敗"
    },
    "changeScheduled": "已安排在下次續訂時更換方案。",
    "empty": "暫無可購買的方案",
    "unlimited": "不限",
    "currentPlan": "目前方案",
    "changeOnWeb": "在網頁上更換",
    "limitReached": "已達上限",
    "limitNote": "已達購買上限（{count}/{limit}）",
    "subscribe": "立即訂閱",
    "extra": "多送 {percent}%",
    "price": "訂閱價格",
    "credits": "獲得額度",
    "bonusIncluded": "含 {amount} 贈額",
    "botBonus": "另贈 {amount} AnyModelBot 額度",
    "installments": {
      "other": "分 {count} 次發放"
    },
    "perPeriod": "{period}發放 {amount}",
    "resets": "額度{period}重置",
    "unit": {
      "year": {
        "other": "{count} 年"
      },
      "month": {
        "other": "{count} 個月"
      },
      "day": {
        "other": "{count} 天"
      },
      "hour": {
        "other": "{count} 小時"
      },
      "minute": {
        "other": "{count} 分鐘"
      }
    },
    "reset": {
      "daily": "每天",
      "weekly": "每週",
      "monthly": "每月",
      "every": "每 {span}"
    }
  },
  "buy": {
    "title": "購買訂閱 · {plan}",
    "reset": "額度重置",
    "botBonus": "另贈 AnyModelBot 額度",
    "due": "應付金額",
    "promo": "限時活動：購買這個方案額外贈送 {amount} 餘額。",
    "changeOnWeb": "你已經有生效中的訂閱。更換方案會直接從原訂閱儲存的付款方式扣款，請在網頁上操作。",
    "current": "這是你目前的方案。",
    "unavailable": "這個方案暫時不能購買。",
    "couponLabel": "訂閱優惠券",
    "couponHint": "僅折抵本次付款，續訂按原價收取。",
    "oneTime": "單次購買 · 不自動續訂",
    "autoRenew": "到期自動續訂，可隨時取消",
    "oneTimeNote": "單次購買，不自動續訂。",
    "autoRenewNote": "到期自動續訂；你可以隨時在網頁上取消自動續訂。",
    "policy": "確認購買即表示你同意{policy}。",
    "policyName": "《儲值與退款政策》"
  },
  "pay": {
    "title": "完成付款",
    "scan": "使用微信掃碼付款",
    "resumed": "有訂單尚未完成付款",
    "success": "付款已確認",
    "expired": "付款已過期",
    "failed": "付款失敗",
    "scanHint": "用微信掃一掃付款，付款後這裡會自動更新。",
    "openedBody": "已在瀏覽器裡開啟付款頁面。付款完成後這裡會自動更新。",
    "openBody": "點「開啟付款頁面」在瀏覽器裡付款，付款完成後這裡會自動更新。",
    "resumedBody": "你有一筆還沒付完的訂單。可以繼續付款，或關閉這筆訂單後重新下單。",
    "paddleNote": "付款頁面在 Modelflare 網站上，瀏覽器裡登入的需要是同一個帳號。",
    "waiting": "正在等待付款結果…",
    "successTopup": "額度已到帳，餘額已更新。",
    "successSubscription": "訂閱已生效。",
    "expiredBody": "這筆訂單已過期，請重新下單。",
    "failedBody": "這筆付款沒有完成，請重新下單或換一種付款方式。",
    "orderNo": "訂單編號",
    "copyOrder": "複製訂單編號",
    "cancel": "關閉付款訂單",
    "check": "檢查付款狀態",
    "open": "開啟付款頁面",
    "done": "完成",
    "cancelTitle": "關閉這筆訂單？",
    "cancelBody": "關閉後這個付款頁面就不能用了。如果你已經付款，請先檢查付款狀態。",
    "cancelPending": "沒能關閉訂單：支付服務商還在處理，請先檢查付款狀態。",
    "cancelled": "訂單已關閉"
  }
};
