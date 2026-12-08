// billing · es（components/billing.js：应用里的充值与订阅）
export default {
  "topUp": "Recargar",
  "title": "Recargar",
  "loadFailed": "No se pudieron cargar las opciones de recarga",
  "retry": "Reintentar",
  "unavailable": "Modelflare todavía no admite recargas desde la app. Recarga en la web; tu saldo se actualiza solo cuando llega el pago.",
  "openWeb": "Abrir en la web",
  "manageOnWeb": "Pedidos, facturas y gestión del plan",
  "webHint": "El historial de pedidos, las facturas y las recargas para empresas o de gran volumen están en la web.",
  "quoteFailed": "No se pudo calcular el precio. Vuelve a intentarlo más tarde",
  "tabs": {
    "credits": "Créditos",
    "plans": "Suscripción"
  },
  "method": {
    "card": "Tarjeta",
    "link": "Link",
    "alipay": "Alipay",
    "wechat_pay": "WeChat Pay",
    "cashapp": "Cash App Pay",
    "more": "Más métodos",
    "crypto": "Criptomonedas"
  },
  "credits": {
    "amount": "Importe de la recarga",
    "credited": "Recibes {amount}",
    "rate": "{rate} de bonificación",
    "moreAmounts": "Ver más importes",
    "custom": "Importe personalizado (USD)",
    "customPlaceholder": "Dólares enteros",
    "range": "Mínimo {min}, máximo {max}",
    "method": "Método de pago",
    "noMethods": "Ahora mismo no hay métodos de pago disponibles. Recarga en la web.",
    "minimum": "Algunos métodos de pago requieren al menos {amount}",
    "cryptoBonus": "Paga con USDT, USDC u otras criptomonedas y recibe un {rate} más en créditos.",
    "secure": "Pago seguro: introduces los datos de pago en la página segura del proveedor de pagos. Ni AnyModelBot ni Modelflare ven el número completo de tu tarjeta."
  },
  "summary": {
    "title": "Resumen del pedido",
    "youPay": "Pagas",
    "credited": "Créditos que recibes",
    "base": "Créditos base",
    "packageBonus": "Bonificación por importe ({rate})",
    "recoveryBonus": "Bonificación de regreso ({rate})",
    "cryptoBonus": "Bonificación por criptomonedas ({rate})",
    "coupon": "Cupón de pago",
    "invoiceFee": "Cargo por factura",
    "method": "Método de pago",
    "pickMethod": "Elige un método de pago",
    "cryptoNote": "Además de este importe pagas las comisiones de red y de servicio (alrededor del 1 %). El tipo de cambio queda fijado durante 10 minutos. Los créditos se calculan sobre el importe que llega realmente. Las recargas con criptomonedas no son reembolsables.",
    "taxNote": "Paddle calcula los impuestos aplicables al pagar. Los créditos que recibes no cambian.",
    "invoice": "Necesito una factura de este pago",
    "invoiceHint": "Stripe pedirá la dirección de facturación y, si quieres, un número fiscal al pagar. El cargo por factura solo se añade si activas esta opción.",
    "couponLabel": "Cupón de pago",
    "couponPlaceholder": "Introduce el código del cupón",
    "applied": "Aplicado",
    "apply": "Aplicar",
    "couponMin": "Válido en recargas de {amount} o más",
    "continue": "Pagar {amount}",
    "continuePlain": "Continuar al pago",
    "checkoutNote": "La página de pago se abre en tu navegador. Los créditos llegan solos cuando pagas."
  },
  "redeem": {
    "title": "Código de canje",
    "maintenance": "El canje está en mantenimiento. Vuelve a intentarlo más tarde.",
    "placeholder": "Introduce un código de canje",
    "submit": "Canjear",
    "done": "Código canjeado. Los créditos ya están en tu saldo",
    "failed": "No se pudo canjear el código"
  },
  "plans": {
    "scope": "Los créditos de la suscripción sirven para todos los modelos de texto y chat.",
    "current": "Plan actual",
    "manage": "Gestionar en la web",
    "nextRefresh": "Próxima renovación de créditos",
    "noReset": "Sin reinicio",
    "validity": "Vigencia",
    "renewal": "Renovación",
    "renewals": {
      "auto": "Renovación automática",
      "ending": "Termina al final del periodo actual",
      "none": "Sin renovación automática",
      "past_due": "La renovación falló"
    },
    "changeScheduled": "Hay un cambio de plan programado para la próxima renovación.",
    "empty": "No hay planes disponibles",
    "unlimited": "Ilimitado",
    "currentPlan": "Plan actual",
    "changeOnWeb": "Cambiar en la web",
    "limitReached": "Límite alcanzado",
    "limitNote": "Límite de compras alcanzado ({count}/{limit})",
    "subscribe": "Suscribirme",
    "extra": "+{percent} % extra",
    "price": "Precio de la suscripción",
    "credits": "Créditos que recibes",
    "bonusIncluded": "Incluye {amount} de bonificación",
    "botBonus": "Además, {amount} en créditos de AnyModelBot",
    "installments": {
      "one": "Se entrega en {count} parte",
      "many": "Se entrega en {count} partes",
      "other": "Se entrega en {count} partes"
    },
    "perPeriod": "{amount} {period}",
    "resets": "Los créditos se reinician {period}",
    "unit": {
      "year": {
        "one": "{count} año",
        "many": "{count} años",
        "other": "{count} años"
      },
      "month": {
        "one": "{count} mes",
        "many": "{count} meses",
        "other": "{count} meses"
      },
      "day": {
        "one": "{count} día",
        "many": "{count} días",
        "other": "{count} días"
      },
      "hour": {
        "one": "{count} hora",
        "many": "{count} horas",
        "other": "{count} horas"
      },
      "minute": {
        "one": "{count} minuto",
        "many": "{count} minutos",
        "other": "{count} minutos"
      }
    },
    "reset": {
      "daily": "cada día",
      "weekly": "cada semana",
      "monthly": "cada mes",
      "every": "cada {span}"
    }
  },
  "buy": {
    "title": "Suscribirse · {plan}",
    "reset": "Reinicio de créditos",
    "botBonus": "Créditos de AnyModelBot",
    "due": "Importe a pagar",
    "promo": "Oferta por tiempo limitado: este plan incluye {amount} de saldo adicional.",
    "changeOnWeb": "Ya tienes una suscripción activa. Cambiar de plan cobra directamente el método de pago guardado en ella, así que hazlo en la web.",
    "current": "Este es tu plan actual.",
    "unavailable": "Este plan no se puede comprar ahora.",
    "couponLabel": "Cupón de suscripción",
    "couponHint": "Solo se aplica a este pago. Las renovaciones usan el precio normal.",
    "oneTime": "Pago único · Sin renovación automática",
    "autoRenew": "Se renueva sola, cancela cuando quieras",
    "oneTimeNote": "Pago único. Esta suscripción no se renueva automáticamente.",
    "autoRenewNote": "Se renueva automáticamente. Puedes cancelar la renovación automática en la web cuando quieras.",
    "policy": "Al confirmar la compra aceptas la {policy}.",
    "policyName": "Política de recargas y reembolsos"
  },
  "pay": {
    "title": "Completa el pago",
    "scan": "Escanea con WeChat para pagar",
    "resumed": "Pedido sin pagar",
    "success": "Pago confirmado",
    "expired": "Pago caducado",
    "failed": "Pago fallido",
    "scanHint": "Escanea con WeChat para pagar. Esta ventana se actualiza sola cuando hayas pagado.",
    "openedBody": "La página de pago está abierta en tu navegador. Esta ventana se actualiza sola cuando hayas pagado.",
    "openBody": "Pulsa «Abrir página de pago» para pagar en tu navegador. Esta ventana se actualiza sola cuando hayas pagado.",
    "resumedBody": "Tienes un pedido que aún no has pagado. Sigue con el pago o cierra el pedido y haz uno nuevo.",
    "paddleNote": "La página de pago está en la web de Modelflare, así que tu navegador debe tener iniciada sesión con la misma cuenta.",
    "waiting": "Esperando el pago…",
    "successTopup": "Los créditos han llegado y tu saldo está actualizado.",
    "successSubscription": "Tu suscripción está activa.",
    "expiredBody": "Este pedido ha caducado. Haz uno nuevo.",
    "failedBody": "Este pago no se completó. Haz un pedido nuevo o prueba otro método de pago.",
    "orderNo": "Número de pedido",
    "copyOrder": "Copiar número de pedido",
    "cancel": "Cerrar pedido",
    "check": "Comprobar el pago",
    "open": "Abrir página de pago",
    "done": "Listo",
    "cancelTitle": "¿Cerrar este pedido?",
    "cancelBody": "Al cerrar el pedido, la página de pago deja de funcionar. Si ya pagaste, comprueba primero el estado del pago.",
    "cancelPending": "No se pudo cerrar el pedido: el proveedor de pagos aún lo está procesando. Comprueba primero el estado del pago.",
    "cancelled": "Pedido cerrado"
  }
};
