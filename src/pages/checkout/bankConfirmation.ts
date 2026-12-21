export function bankConfirmation(
  order: { bankStatus?: unknown; bankPending?: unknown },
  paid = false,
) {
  if (paid) return { en: 'Payment verified', ar: 'تم تأكيد الدفع' };
  if (order.bankStatus === 'PAYMENT_EXPIRED')
    return {
      en: 'The payment window has expired. Do not transfer funds.',
      ar: 'انتهت مهلة الدفع. لا تحوّل أي مبلغ.',
    };
  if (order.bankStatus === 'UNDER_REVIEW')
    return {
      en: 'Your receipt is under review. Please wait before sending another transfer.',
      ar: 'إيصالك قيد المراجعة. انتظر قبل إرسال حوالة أخرى.',
    };
  return order.bankPending
    ? {
        en: 'Bank transfer instructions will be provided separately. Wait for them before sending any money.',
        ar: 'سيتم تزويدك ببيانات التحويل المصرفي. انتظرها قبل تحويل أي مبلغ.',
      }
    : {
        en: 'Open your order for bank details and upload your receipt. Payment is credited after review.',
        ar: 'افتح تفاصيل الطلب لعرض بيانات الحوالة ورفع الإيصال. يُحتسب الدفع بعد المراجعة.',
      };
}
