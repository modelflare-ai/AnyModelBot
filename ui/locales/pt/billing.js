// billing · pt（components/billing.js：应用里的充值与订阅）
export default {
  "topUp": "Recarregar",
  "title": "Recarregar",
  "loadFailed": "Não foi possível carregar as opções de recarga",
  "retry": "Tentar de novo",
  "unavailable": "O Modelflare ainda não aceita recargas pelo app. Recarregue no site; seu saldo é atualizado sozinho quando o pagamento chegar.",
  "openWeb": "Abrir no site",
  "manageOnWeb": "Pedidos, notas fiscais e gestão do plano",
  "webHint": "Histórico de pedidos, notas fiscais e recargas empresariais ou de alto valor ficam no site.",
  "quoteFailed": "Não foi possível calcular o preço. Tente de novo mais tarde",
  "tabs": {
    "credits": "Créditos",
    "plans": "Assinatura"
  },
  "method": {
    "card": "Cartão",
    "link": "Link",
    "alipay": "Alipay",
    "wechat_pay": "WeChat Pay",
    "cashapp": "Cash App Pay",
    "more": "Mais formas",
    "crypto": "Criptomoedas"
  },
  "credits": {
    "amount": "Valor da recarga",
    "credited": "Você recebe {amount}",
    "rate": "{rate} de bônus",
    "moreAmounts": "Ver mais valores",
    "custom": "Valor personalizado (USD)",
    "customPlaceholder": "Dólares inteiros",
    "range": "Mínimo {min}, máximo {max}",
    "method": "Forma de pagamento",
    "noMethods": "No momento não há formas de pagamento disponíveis. Recarregue no site.",
    "minimum": "Algumas formas de pagamento exigem pelo menos {amount}",
    "cryptoBonus": "Pague com USDT, USDC ou outras criptomoedas e receba {rate} a mais em créditos.",
    "secure": "Pagamento seguro: você informa os dados de pagamento na página segura do provedor de pagamento. Nem o AnyModelBot nem o Modelflare veem o número completo do seu cartão."
  },
  "summary": {
    "title": "Resumo do pedido",
    "youPay": "Você paga",
    "credited": "Créditos recebidos",
    "base": "Créditos base",
    "packageBonus": "Bônus por valor ({rate})",
    "recoveryBonus": "Bônus de retorno ({rate})",
    "cryptoBonus": "Bônus por criptomoedas ({rate})",
    "coupon": "Cupom de pagamento",
    "invoiceFee": "Taxa de nota fiscal",
    "method": "Forma de pagamento",
    "pickMethod": "Escolha a forma de pagamento",
    "cryptoNote": "Além deste valor, você paga as taxas de rede e de serviço (cerca de 1%). A cotação fica travada por 10 minutos. Os créditos seguem o valor que realmente chega. Recargas com criptomoedas não são reembolsáveis.",
    "taxNote": "A Paddle calcula os impostos aplicáveis no pagamento. Os créditos recebidos não mudam.",
    "invoice": "Preciso de nota fiscal para este pagamento",
    "invoiceHint": "A Stripe vai pedir o endereço de cobrança e, se quiser, um número fiscal no pagamento. A taxa de nota fiscal só é cobrada se você marcar esta opção.",
    "couponLabel": "Cupom de pagamento",
    "couponPlaceholder": "Digite o código do cupom",
    "applied": "Aplicado",
    "apply": "Aplicar",
    "couponMin": "Vale para recargas a partir de {amount}",
    "continue": "Pagar {amount}",
    "continuePlain": "Continuar para o pagamento",
    "checkoutNote": "A página de pagamento abre no seu navegador. Os créditos chegam sozinhos depois que você pagar."
  },
  "redeem": {
    "title": "Código de resgate",
    "maintenance": "O resgate está em manutenção. Tente de novo mais tarde.",
    "placeholder": "Digite um código de resgate",
    "submit": "Resgatar",
    "done": "Código resgatado. Os créditos já estão no seu saldo",
    "failed": "Não foi possível resgatar o código"
  },
  "plans": {
    "scope": "Os créditos da assinatura valem para todos os modelos de texto e chat.",
    "current": "Plano atual",
    "manage": "Gerenciar no site",
    "nextRefresh": "Próxima renovação dos créditos",
    "noReset": "Sem reinício",
    "validity": "Validade",
    "renewal": "Renovação",
    "renewals": {
      "auto": "Renovação automática",
      "ending": "Termina no fim do período atual",
      "none": "Sem renovação automática",
      "past_due": "A renovação falhou"
    },
    "changeScheduled": "Há uma troca de plano agendada para a próxima renovação.",
    "empty": "Nenhum plano disponível",
    "unlimited": "Ilimitado",
    "currentPlan": "Plano atual",
    "changeOnWeb": "Trocar no site",
    "limitReached": "Limite atingido",
    "limitNote": "Limite de compras atingido ({count}/{limit})",
    "subscribe": "Assinar",
    "extra": "+{percent}% extra",
    "price": "Preço da assinatura",
    "credits": "Créditos recebidos",
    "bonusIncluded": "Inclui {amount} de bônus",
    "botBonus": "Mais {amount} em créditos do AnyModelBot",
    "installments": {
      "one": "Liberado em {count} parcela",
      "many": "Liberado em {count} parcelas",
      "other": "Liberado em {count} parcelas"
    },
    "perPeriod": "{amount} {period}",
    "resets": "Os créditos reiniciam {period}",
    "unit": {
      "year": {
        "one": "{count} ano",
        "many": "{count} anos",
        "other": "{count} anos"
      },
      "month": {
        "one": "{count} mês",
        "many": "{count} meses",
        "other": "{count} meses"
      },
      "day": {
        "one": "{count} dia",
        "many": "{count} dias",
        "other": "{count} dias"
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
      "daily": "todo dia",
      "weekly": "toda semana",
      "monthly": "todo mês",
      "every": "a cada {span}"
    }
  },
  "buy": {
    "title": "Assinar · {plan}",
    "reset": "Reinício dos créditos",
    "botBonus": "Créditos do AnyModelBot",
    "due": "Valor a pagar",
    "promo": "Oferta por tempo limitado: este plano vem com {amount} de saldo extra.",
    "changeOnWeb": "Você já tem uma assinatura ativa. Trocar de plano cobra direto a forma de pagamento salva nela, então faça isso no site.",
    "current": "Este é o seu plano atual.",
    "unavailable": "Este plano não pode ser comprado agora.",
    "couponLabel": "Cupom da assinatura",
    "couponHint": "Vale só para este pagamento. As renovações usam o preço normal.",
    "oneTime": "Pagamento único · Sem renovação automática",
    "autoRenew": "Renova sozinha, cancele quando quiser",
    "oneTimeNote": "Pagamento único. Esta assinatura não renova automaticamente.",
    "autoRenewNote": "Renova automaticamente. Você pode cancelar a renovação automática no site quando quiser.",
    "policy": "Ao confirmar a compra, você concorda com a {policy}.",
    "policyName": "Política de Recarga e Reembolso"
  },
  "pay": {
    "title": "Conclua o pagamento",
    "scan": "Escaneie com o WeChat para pagar",
    "resumed": "Pedido não pago",
    "success": "Pagamento confirmado",
    "expired": "Pagamento expirado",
    "failed": "O pagamento falhou",
    "scanHint": "Escaneie com o WeChat para pagar. Esta janela se atualiza sozinha depois que você pagar.",
    "openedBody": "A página de pagamento está aberta no seu navegador. Esta janela se atualiza sozinha depois que você pagar.",
    "openBody": "Clique em “Abrir página de pagamento” para pagar no navegador. Esta janela se atualiza sozinha depois que você pagar.",
    "resumedBody": "Você tem um pedido que ainda não foi pago. Continue o pagamento ou feche o pedido e faça um novo.",
    "paddleNote": "A página de pagamento fica no site do Modelflare, então seu navegador precisa estar conectado à mesma conta.",
    "waiting": "Aguardando o pagamento…",
    "successTopup": "Os créditos chegaram e seu saldo foi atualizado.",
    "successSubscription": "Sua assinatura está ativa.",
    "expiredBody": "Este pedido expirou. Faça um novo.",
    "failedBody": "Este pagamento não foi concluído. Faça um novo pedido ou tente outra forma de pagamento.",
    "orderNo": "Número do pedido",
    "copyOrder": "Copiar número do pedido",
    "cancel": "Fechar pedido",
    "check": "Verificar pagamento",
    "open": "Abrir página de pagamento",
    "done": "Concluído",
    "cancelTitle": "Fechar este pedido?",
    "cancelBody": "Depois de fechar o pedido, a página de pagamento deixa de funcionar. Se você já pagou, verifique o pagamento primeiro.",
    "cancelPending": "Não foi possível fechar o pedido: o provedor de pagamento ainda está processando. Verifique o pagamento primeiro.",
    "cancelled": "Pedido fechado"
  }
};
