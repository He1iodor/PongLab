
import PaymentReturnClient from "@/components/PaymentReturnClient";
import { sanitizePaymentReturnTo } from "@/lib/payment-return";

export const dynamic = "force-dynamic";

export default async function PaymentReturnPage({
  searchParams,
}: {
  searchParams: Promise<{
    payment_group_id?: string | string[];
    return_to?: string | string[];
  }>;
}) {
  const params = await searchParams;

  const rawGroupId = params.payment_group_id;
  const paymentGroupId = Array.isArray(rawGroupId)
    ? rawGroupId[0] ?? ""
    : rawGroupId ?? "";

  const rawReturnTo = params.return_to;
  const returnToValue = Array.isArray(rawReturnTo)
    ? rawReturnTo[0] ?? ""
    : rawReturnTo ?? "";

  const returnTo = sanitizePaymentReturnTo(returnToValue);

  return (
    <PaymentReturnClient
      paymentGroupId={paymentGroupId}
      returnTo={returnTo}
    />
  );
}
