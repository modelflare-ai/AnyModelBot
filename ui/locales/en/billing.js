// billing · en（components/billing.js：应用里的充值与订阅）
export default {
  "topUp": "Top up",
  "title": "Top up",
  "loadFailed": "Couldn't load top-up options",
  "retry": "Retry",
  "unavailable": "Modelflare doesn't support top-ups in the app yet. Top up on the website; your balance updates automatically once the payment arrives.",
  "openWeb": "Open on the web",
  "manageOnWeb": "Orders, invoices and plan management",
  "webHint": "Order history, invoices and enterprise or bulk top-ups are on the website.",
  "quoteFailed": "Couldn't calculate the price. Please try again later",
  "tabs": {
    "credits": "Credits",
    "plans": "Subscription"
  },
  "method": {
    "card": "Card",
    "link": "Link",
    "alipay": "Alipay",
    "wechat_pay": "WeChat Pay",
    "cashapp": "Cash App Pay",
    "more": "More methods",
    "crypto": "Crypto"
  },
  "credits": {
    "amount": "Top-up amount",
    "credited": "{amount} credited",
    "rate": "{rate} bonus",
    "moreAmounts": "Show more top-up amounts",
    "custom": "Custom amount (USD)",
    "customPlaceholder": "Whole dollars",
    "range": "Minimum {min}, maximum {max}",
    "method": "Payment method",
    "noMethods": "No payment methods are available right now. Top up on the website.",
    "minimum": "Some payment methods need at least {amount}",
    "cryptoBonus": "Pay with USDT, USDC or other crypto and get {rate} extra credits.",
    "secure": "Secure checkout: you enter payment details on the payment provider's secure page. Neither AnyModelBot nor Modelflare sees your full card number."
  },
  "summary": {
    "title": "Order summary",
    "youPay": "You pay",
    "credited": "Credits added",
    "base": "Base credits",
    "packageBonus": "Package bonus ({rate})",
    "recoveryBonus": "Recovery bonus ({rate})",
    "cryptoBonus": "Crypto bonus ({rate})",
    "coupon": "Payment coupon",
    "invoiceFee": "Invoice processing fee",
    "method": "Payment method",
    "pickMethod": "Select payment method",
    "cryptoNote": "You pay the network and service fees (about 1%) on top of this amount. The exchange rate is locked for 10 minutes. Credits follow the amount that actually arrives. Crypto top-ups are non-refundable.",
    "taxNote": "Paddle calculates applicable taxes at checkout. Your credited balance stays the same.",
    "invoice": "I need an invoice for this payment",
    "invoiceHint": "Stripe will collect billing address and optional tax ID during checkout. An invoice processing fee is added only when this is enabled.",
    "couponLabel": "Payment coupon",
    "couponPlaceholder": "Enter coupon code",
    "applied": "Applied",
    "apply": "Apply",
    "couponMin": "Applies to top-ups of {amount} or more",
    "continue": "Continue to pay {amount}",
    "continuePlain": "Continue to pay",
    "checkoutNote": "The payment page opens in your browser. Credits arrive automatically after you pay."
  },
  "redeem": {
    "title": "Redemption code",
    "maintenance": "Redemption is under maintenance. Please try again later.",
    "placeholder": "Enter redemption code",
    "submit": "Redeem",
    "done": "Code redeemed. The credits are in your balance",
    "failed": "Couldn't redeem the code"
  },
  "plans": {
    "scope": "Subscription credits apply to all text and chat models.",
    "current": "Current plan",
    "manage": "Manage on the web",
    "nextRefresh": "Next refresh",
    "noReset": "No reset",
    "validity": "Validity period",
    "renewal": "Renewal",
    "renewals": {
      "auto": "Auto-renewal",
      "ending": "Ends after the current period",
      "none": "No auto-renewal",
      "past_due": "Renewal failed"
    },
    "changeScheduled": "A plan change is scheduled for the next renewal.",
    "empty": "No plans available",
    "unlimited": "Unlimited",
    "currentPlan": "Current plan",
    "changeOnWeb": "Change on the web",
    "limitReached": "Limit reached",
    "limitNote": "Purchase limit reached ({count}/{limit})",
    "subscribe": "Subscribe",
    "extra": "+{percent}% extra",
    "price": "Subscription price",
    "credits": "Credits received",
    "bonusIncluded": "Includes {amount} bonus credit",
    "botBonus": "Plus {amount} AnyModelBot credits",
    "installments": {
      "one": "Issued in {count} installment",
      "other": "Issued in {count} installments"
    },
    "perPeriod": "{amount} {period}",
    "resets": "Credits reset {period}",
    "unit": {
      "year": {
        "one": "{count} year",
        "other": "{count} years"
      },
      "month": {
        "one": "{count} month",
        "other": "{count} months"
      },
      "day": {
        "one": "{count} day",
        "other": "{count} days"
      },
      "hour": {
        "one": "{count} hour",
        "other": "{count} hours"
      },
      "minute": {
        "one": "{count} minute",
        "other": "{count} minutes"
      }
    },
    "reset": {
      "daily": "every day",
      "weekly": "every week",
      "monthly": "every month",
      "every": "every {span}"
    }
  },
  "buy": {
    "title": "Subscribe · {plan}",
    "reset": "Credit reset",
    "botBonus": "AnyModelBot credits",
    "due": "Amount due",
    "promo": "Limited-time offer: this plan comes with {amount} of extra balance.",
    "changeOnWeb": "You already have an active subscription. Changing plans charges the payment method saved on it directly, so do it on the website.",
    "current": "This is your current plan.",
    "unavailable": "This plan can't be bought right now.",
    "couponLabel": "Subscription coupon",
    "couponHint": "Applies to this payment only. Renewals use the regular price.",
    "oneTime": "One-time payment · No auto-renewal",
    "autoRenew": "Renews automatically, cancel anytime",
    "oneTimeNote": "One-time payment. This subscription doesn't renew automatically.",
    "autoRenewNote": "Renews automatically. You can cancel automatic renewal on the website at any time.",
    "policy": "By confirming the purchase, you agree to the {policy}.",
    "policyName": "Top-up and Refund Policy"
  },
  "pay": {
    "title": "Complete your payment",
    "scan": "Scan with WeChat to pay",
    "resumed": "Unfinished payment order",
    "success": "Payment confirmed",
    "expired": "Payment expired",
    "failed": "Payment failed",
    "scanHint": "Scan with WeChat to pay. This page updates automatically once you've paid.",
    "openedBody": "The payment page is open in your browser. This page updates automatically once you've paid.",
    "openBody": "Click “Open payment page” to pay in your browser. This page updates automatically once you've paid.",
    "resumedBody": "You have an order that hasn't been paid yet. Continue paying, or close the order and start a new one.",
    "paddleNote": "The payment page is on the Modelflare website, so your browser needs to be signed in to the same account.",
    "waiting": "Waiting for the payment…",
    "successTopup": "The credits have arrived and your balance is updated.",
    "successSubscription": "Your subscription is active.",
    "expiredBody": "This order has expired. Please place a new one.",
    "failedBody": "This payment didn't go through. Place a new order or try another payment method.",
    "orderNo": "Order number",
    "copyOrder": "Copy order number",
    "cancel": "Close payment order",
    "check": "Check payment status",
    "open": "Open payment page",
    "done": "Done",
    "cancelTitle": "Close this order?",
    "cancelBody": "The payment page stops working once the order is closed. If you've already paid, check the payment status first.",
    "cancelPending": "Couldn't close the order: the payment provider is still processing it. Check the payment status first.",
    "cancelled": "Order closed"
  }
};
