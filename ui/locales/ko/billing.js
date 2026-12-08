// billing · ko（components/billing.js：应用里的充值与订阅）
export default {
  "topUp": "충전",
  "title": "충전",
  "loadFailed": "충전 정보를 불러오지 못했습니다",
  "retry": "다시 시도",
  "unavailable": "Modelflare는 아직 앱 안에서의 충전을 지원하지 않습니다. 웹에서 충전하세요. 입금되면 잔액이 자동으로 업데이트됩니다.",
  "openWeb": "웹에서 열기",
  "manageOnWeb": "주문 내역, 인보이스, 요금제 관리",
  "webHint": "주문 내역, 인보이스, 기업·대량 충전은 웹에서 할 수 있습니다.",
  "quoteFailed": "가격을 계산하지 못했습니다. 잠시 후 다시 시도하세요",
  "tabs": {
    "credits": "크레딧",
    "plans": "구독"
  },
  "method": {
    "card": "카드",
    "link": "Link",
    "alipay": "Alipay",
    "wechat_pay": "WeChat Pay",
    "cashapp": "Cash App Pay",
    "more": "기타 결제 수단",
    "crypto": "암호화폐"
  },
  "credits": {
    "amount": "충전 금액",
    "credited": "{amount} 충전",
    "rate": "{rate} 보너스",
    "moreAmounts": "다른 충전 금액 보기",
    "custom": "직접 입력(USD)",
    "customPlaceholder": "정수 금액",
    "range": "최소 {min}, 최대 {max}",
    "method": "결제 수단",
    "noMethods": "지금 사용할 수 있는 결제 수단이 없습니다. 웹에서 충전하세요.",
    "minimum": "일부 결제 수단은 {amount} 이상부터 사용할 수 있습니다",
    "cryptoBonus": "USDT, USDC 등 암호화폐로 결제하면 충전 금액의 {rate}를 크레딧으로 더 드립니다.",
    "secure": "안전한 결제: 결제 정보는 결제 대행사의 안전한 페이지에서 입력합니다. AnyModelBot과 Modelflare는 전체 카드 번호를 볼 수 없습니다."
  },
  "summary": {
    "title": "주문 요약",
    "youPay": "결제 금액",
    "credited": "충전되는 크레딧",
    "base": "기본 크레딧",
    "packageBonus": "금액 보너스({rate})",
    "recoveryBonus": "복귀 보너스({rate})",
    "cryptoBonus": "암호화폐 보너스({rate})",
    "coupon": "결제 쿠폰",
    "invoiceFee": "인보이스 발행 수수료",
    "method": "결제 수단",
    "pickMethod": "결제 수단 선택",
    "cryptoNote": "이 금액 외에 네트워크 수수료와 서비스 수수료(약 1%)를 추가로 부담합니다. 환율은 10분간 고정됩니다. 크레딧은 실제로 도착한 금액 기준으로 충전됩니다. 암호화폐 충전은 환불되지 않습니다.",
    "taxNote": "적용되는 세금은 Paddle이 결제할 때 계산합니다. 충전되는 크레딧은 그대로입니다.",
    "invoice": "이 결제의 인보이스가 필요합니다",
    "invoiceHint": "Stripe가 결제 페이지에서 청구지 주소와 선택 입력 세금 번호를 받습니다. 인보이스 발행 수수료는 이 항목을 켰을 때만 붙습니다.",
    "couponLabel": "결제 쿠폰",
    "couponPlaceholder": "쿠폰 코드 입력",
    "applied": "적용됨",
    "apply": "적용",
    "couponMin": "{amount} 이상 충전할 때 사용할 수 있습니다",
    "continue": "{amount} 결제하기",
    "continuePlain": "결제하기",
    "checkoutNote": "브라우저에서 결제 페이지가 열립니다. 결제가 끝나면 크레딧이 자동으로 충전됩니다."
  },
  "redeem": {
    "title": "교환 코드",
    "maintenance": "교환 기능을 점검 중입니다. 잠시 후 다시 시도하세요.",
    "placeholder": "교환 코드 입력",
    "submit": "교환",
    "done": "교환했습니다. 크레딧이 잔액에 추가되었습니다",
    "failed": "교환하지 못했습니다"
  },
  "plans": {
    "scope": "구독 크레딧은 모든 텍스트·채팅 모델에 사용할 수 있습니다.",
    "current": "현재 요금제",
    "manage": "웹에서 관리",
    "nextRefresh": "다음 초기화",
    "noReset": "초기화 없음",
    "validity": "유효 기간",
    "renewal": "갱신 방식",
    "renewals": {
      "auto": "자동 갱신",
      "ending": "이번 기간이 끝나면 종료",
      "none": "자동 갱신 안 함",
      "past_due": "갱신 실패"
    },
    "changeScheduled": "다음 갱신 때 요금제가 바뀌도록 예약되어 있습니다.",
    "empty": "구매할 수 있는 요금제가 없습니다",
    "unlimited": "무제한",
    "currentPlan": "현재 요금제",
    "changeOnWeb": "웹에서 변경",
    "limitReached": "한도 도달",
    "limitNote": "구매 한도에 도달했습니다({count}/{limit})",
    "subscribe": "구독하기",
    "extra": "{percent}% 추가",
    "price": "구독 가격",
    "credits": "받는 크레딧",
    "bonusIncluded": "보너스 {amount} 포함",
    "botBonus": "AnyModelBot 크레딧 {amount} 추가 증정",
    "installments": {
      "other": "{count}회에 나눠 지급"
    },
    "perPeriod": "{period} {amount} 지급",
    "resets": "크레딧은 {period} 초기화",
    "unit": {
      "year": {
        "other": "{count}년"
      },
      "month": {
        "other": "{count}개월"
      },
      "day": {
        "other": "{count}일"
      },
      "hour": {
        "other": "{count}시간"
      },
      "minute": {
        "other": "{count}분"
      }
    },
    "reset": {
      "daily": "매일",
      "weekly": "매주",
      "monthly": "매월",
      "every": "{span}마다"
    }
  },
  "buy": {
    "title": "구독하기 · {plan}",
    "reset": "크레딧 초기화",
    "botBonus": "AnyModelBot 크레딧",
    "due": "결제할 금액",
    "promo": "기간 한정: 이 요금제를 구매하면 잔액 {amount}을(를) 추가로 드립니다.",
    "changeOnWeb": "이미 사용 중인 구독이 있습니다. 요금제를 바꾸면 기존 구독에 저장된 결제 수단으로 바로 청구되므로 웹에서 진행하세요.",
    "current": "현재 사용 중인 요금제입니다.",
    "unavailable": "지금은 이 요금제를 구매할 수 없습니다.",
    "couponLabel": "구독 쿠폰",
    "couponHint": "이번 결제에만 적용되며, 갱신 때는 정가로 청구됩니다.",
    "oneTime": "1회 결제 · 자동 갱신 없음",
    "autoRenew": "자동 갱신, 언제든 해지 가능",
    "oneTimeNote": "1회 결제입니다. 이 구독은 자동으로 갱신되지 않습니다.",
    "autoRenewNote": "자동으로 갱신됩니다. 자동 갱신은 웹에서 언제든 해지할 수 있습니다.",
    "policy": "구매를 확정하면 {policy}에 동의하는 것으로 간주됩니다.",
    "policyName": "충전 및 환불 정책"
  },
  "pay": {
    "title": "결제를 완료하세요",
    "scan": "WeChat으로 스캔해 결제",
    "resumed": "결제가 끝나지 않은 주문이 있습니다",
    "success": "결제 확인됨",
    "expired": "결제 기한 만료",
    "failed": "결제 실패",
    "scanHint": "WeChat으로 스캔해 결제하세요. 결제가 끝나면 이 화면이 자동으로 업데이트됩니다.",
    "openedBody": "브라우저에서 결제 페이지를 열었습니다. 결제가 끝나면 이 화면이 자동으로 업데이트됩니다.",
    "openBody": "‘결제 페이지 열기’를 눌러 브라우저에서 결제하세요. 결제가 끝나면 이 화면이 자동으로 업데이트됩니다.",
    "resumedBody": "아직 결제가 끝나지 않은 주문이 있습니다. 결제를 계속하거나, 주문을 닫고 새로 주문하세요.",
    "paddleNote": "결제 페이지가 Modelflare 웹사이트에 있으므로 브라우저에서 같은 계정으로 로그인되어 있어야 합니다.",
    "waiting": "결제를 기다리는 중…",
    "successTopup": "크레딧이 충전되어 잔액이 업데이트되었습니다.",
    "successSubscription": "구독이 시작되었습니다.",
    "expiredBody": "이 주문은 기한이 지났습니다. 새로 주문하세요.",
    "failedBody": "이 결제는 완료되지 않았습니다. 새로 주문하거나 다른 결제 수단을 사용해 보세요.",
    "orderNo": "주문 번호",
    "copyOrder": "주문 번호 복사",
    "cancel": "주문 닫기",
    "check": "결제 상태 확인",
    "open": "결제 페이지 열기",
    "done": "완료",
    "cancelTitle": "이 주문을 닫을까요?",
    "cancelBody": "주문을 닫으면 이 결제 페이지는 더 이상 쓸 수 없습니다. 이미 결제했다면 먼저 결제 상태를 확인하세요.",
    "cancelPending": "주문을 닫지 못했습니다. 결제 대행사가 아직 처리 중입니다. 먼저 결제 상태를 확인하세요.",
    "cancelled": "주문을 닫았습니다"
  }
};
