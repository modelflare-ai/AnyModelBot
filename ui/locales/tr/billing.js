// billing · tr（components/billing.js：应用里的充值与订阅）
export default {
  "topUp": "Bakiye yükle",
  "title": "Bakiye yükle",
  "loadFailed": "Yükleme seçenekleri alınamadı",
  "retry": "Tekrar dene",
  "unavailable": "Modelflare henüz uygulama içinden bakiye yüklemeyi desteklemiyor. Web sitesinden yükle; ödeme ulaşınca bakiyen kendiliğinden güncellenir.",
  "openWeb": "Web'de aç",
  "manageOnWeb": "Siparişler, faturalar ve plan yönetimi",
  "webHint": "Sipariş geçmişi, faturalar ve kurumsal ya da yüksek tutarlı yüklemeler web sitesinde.",
  "quoteFailed": "Fiyat hesaplanamadı. Biraz sonra tekrar dene",
  "tabs": {
    "credits": "Kredi",
    "plans": "Abonelik"
  },
  "method": {
    "card": "Kart",
    "link": "Link",
    "alipay": "Alipay",
    "wechat_pay": "WeChat Pay",
    "cashapp": "Cash App Pay",
    "more": "Diğer yöntemler",
    "crypto": "Kripto para"
  },
  "credits": {
    "amount": "Yükleme tutarı",
    "credited": "{amount} yüklenir",
    "rate": "{rate} bonus",
    "moreAmounts": "Daha fazla tutar göster",
    "custom": "Özel tutar (USD)",
    "customPlaceholder": "Tam dolar",
    "range": "En az {min}, en fazla {max}",
    "method": "Ödeme yöntemi",
    "noMethods": "Şu anda kullanılabilir ödeme yöntemi yok. Web sitesinden yükle.",
    "minimum": "Bazı ödeme yöntemleri en az {amount} gerektirir",
    "cryptoBonus": "USDT, USDC veya başka bir kripto parayla ödeyin, tutarın {rate} kadarını ek kredi olarak alın.",
    "secure": "Güvenli ödeme: ödeme bilgilerini ödeme sağlayıcısının güvenli sayfasında girersin. Ne AnyModelBot ne de Modelflare kart numaranın tamamını görür."
  },
  "summary": {
    "title": "Sipariş özeti",
    "youPay": "Ödeyeceğin",
    "credited": "Yüklenecek kredi",
    "base": "Temel kredi",
    "packageBonus": "Tutar bonusu ({rate})",
    "recoveryBonus": "Geri dönüş bonusu ({rate})",
    "cryptoBonus": "Kripto para bonusu ({rate})",
    "coupon": "Ödeme kuponu",
    "invoiceFee": "Fatura işlem ücreti",
    "method": "Ödeme yöntemi",
    "pickMethod": "Ödeme yöntemi seç",
    "cryptoNote": "Bu tutarın üzerine ağ ve hizmet ücretlerini (yaklaşık %1) sen ödersin. Kur 10 dakika boyunca sabitlenir. Krediler gerçekte ulaşan tutara göre eklenir. Kripto para yüklemeleri iade edilmez.",
    "taxNote": "Geçerli vergileri Paddle ödeme sırasında hesaplar. Yüklenecek kredi değişmez.",
    "invoice": "Bu ödeme için fatura istiyorum",
    "invoiceHint": "Stripe ödeme sayfasında fatura adresini ve isteğe bağlı vergi numarasını ister. Fatura işlem ücreti yalnızca bu seçenek açıksa eklenir.",
    "couponLabel": "Ödeme kuponu",
    "couponPlaceholder": "Kupon kodunu gir",
    "applied": "Uygulandı",
    "apply": "Uygula",
    "couponMin": "{amount} ve üzeri yüklemelerde geçerli",
    "continue": "{amount} öde",
    "continuePlain": "Ödemeye geç",
    "checkoutNote": "Ödeme sayfası tarayıcında açılır. Ödeme yapınca kredi kendiliğinden yüklenir."
  },
  "redeem": {
    "title": "Kullanım kodu",
    "maintenance": "Kod kullanımı bakımda. Biraz sonra tekrar dene.",
    "placeholder": "Bir kullanım kodu gir",
    "submit": "Kullan",
    "done": "Kod kullanıldı, kredi bakiyene eklendi",
    "failed": "Kod kullanılamadı"
  },
  "plans": {
    "scope": "Abonelik kredisi tüm metin ve sohbet modellerinde geçerlidir.",
    "current": "Mevcut plan",
    "manage": "Web'de yönet",
    "nextRefresh": "Sonraki yenileme",
    "noReset": "Sıfırlanmaz",
    "validity": "Geçerlilik süresi",
    "renewal": "Yenileme",
    "renewals": {
      "auto": "Otomatik yenileme",
      "ending": "Bu dönemin sonunda biter",
      "none": "Otomatik yenileme yok",
      "past_due": "Yenileme başarısız"
    },
    "changeScheduled": "Bir sonraki yenilemede plan değişikliği planlandı.",
    "empty": "Satın alınabilecek plan yok",
    "unlimited": "Sınırsız",
    "currentPlan": "Mevcut plan",
    "changeOnWeb": "Web'de değiştir",
    "limitReached": "Sınıra ulaşıldı",
    "limitNote": "Satın alma sınırına ulaşıldı ({count}/{limit})",
    "subscribe": "Abone ol",
    "extra": "%{percent} fazla",
    "price": "Abonelik fiyatı",
    "credits": "Alınacak kredi",
    "bonusIncluded": "{amount} bonus dahil",
    "botBonus": "Ayrıca {amount} AnyModelBot kredisi",
    "installments": {
      "one": "{count} taksitte verilir",
      "other": "{count} taksitte verilir"
    },
    "perPeriod": "{period} {amount}",
    "resets": "Kredi {period} sıfırlanır",
    "unit": {
      "year": {
        "one": "{count} yıl",
        "other": "{count} yıl"
      },
      "month": {
        "one": "{count} ay",
        "other": "{count} ay"
      },
      "day": {
        "one": "{count} gün",
        "other": "{count} gün"
      },
      "hour": {
        "one": "{count} saat",
        "other": "{count} saat"
      },
      "minute": {
        "one": "{count} dakika",
        "other": "{count} dakika"
      }
    },
    "reset": {
      "daily": "her gün",
      "weekly": "her hafta",
      "monthly": "her ay",
      "every": "her {span}"
    }
  },
  "buy": {
    "title": "Abone ol · {plan}",
    "reset": "Kredi sıfırlama",
    "botBonus": "AnyModelBot kredisi",
    "due": "Ödenecek tutar",
    "promo": "Sınırlı süreli teklif: bu planla birlikte {amount} ek bakiye gelir.",
    "changeOnWeb": "Zaten etkin bir aboneliğin var. Plan değiştirmek, abonelikte kayıtlı ödeme yönteminden doğrudan tahsil eder; bu yüzden bunu web sitesinden yap.",
    "current": "Bu senin mevcut planın.",
    "unavailable": "Bu plan şu anda satın alınamıyor.",
    "couponLabel": "Abonelik kuponu",
    "couponHint": "Yalnızca bu ödemede geçerli. Yenilemeler normal fiyattan ücretlendirilir.",
    "oneTime": "Tek seferlik ödeme · Otomatik yenileme yok",
    "autoRenew": "Otomatik yenilenir, istediğin zaman iptal et",
    "oneTimeNote": "Tek seferlik ödeme. Bu abonelik otomatik yenilenmez.",
    "autoRenewNote": "Otomatik yenilenir. Otomatik yenilemeyi istediğin zaman web sitesinden iptal edebilirsin.",
    "policy": "Satın almayı onaylayarak {policy} kabul etmiş olursun.",
    "policyName": "Yükleme ve İade Politikası'nı"
  },
  "pay": {
    "title": "Ödemeyi tamamla",
    "scan": "Ödemek için WeChat ile tara",
    "resumed": "Ödenmemiş sipariş var",
    "success": "Ödeme onaylandı",
    "expired": "Ödemenin süresi doldu",
    "failed": "Ödeme başarısız",
    "scanHint": "Ödemek için WeChat ile tara. Ödeme yapınca bu pencere kendiliğinden güncellenir.",
    "openedBody": "Ödeme sayfası tarayıcında açıldı. Ödeme yapınca bu pencere kendiliğinden güncellenir.",
    "openBody": "Tarayıcında ödemek için “Ödeme sayfasını aç”a tıkla. Ödeme yapınca bu pencere kendiliğinden güncellenir.",
    "resumedBody": "Henüz ödenmemiş bir siparişin var. Ödemeye devam et ya da siparişi kapatıp yenisini ver.",
    "paddleNote": "Ödeme sayfası Modelflare web sitesinde, bu yüzden tarayıcında aynı hesapla oturum açık olmalı.",
    "waiting": "Ödeme bekleniyor…",
    "successTopup": "Kredi yüklendi, bakiyen güncellendi.",
    "successSubscription": "Aboneliğin etkin.",
    "expiredBody": "Bu siparişin süresi doldu. Yeni bir sipariş ver.",
    "failedBody": "Bu ödeme tamamlanmadı. Yeni bir sipariş ver ya da başka bir ödeme yöntemi dene.",
    "orderNo": "Sipariş numarası",
    "copyOrder": "Sipariş numarasını kopyala",
    "cancel": "Siparişi kapat",
    "check": "Ödeme durumunu kontrol et",
    "open": "Ödeme sayfasını aç",
    "done": "Tamam",
    "cancelTitle": "Bu sipariş kapatılsın mı?",
    "cancelBody": "Sipariş kapatılınca ödeme sayfası çalışmaz. Ödemeyi zaten yaptıysan önce ödeme durumunu kontrol et.",
    "cancelPending": "Sipariş kapatılamadı: ödeme sağlayıcısı hâlâ işliyor. Önce ödeme durumunu kontrol et.",
    "cancelled": "Sipariş kapatıldı"
  }
};
