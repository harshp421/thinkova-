import { redirect } from "next/navigation";

// Only a verified order can produce a receipt, including for legacy installment links.
export default async function EnrolledPage({ searchParams }: {
  searchParams: Promise<{ orderRef?: string; order_id?: string; orderId?: string }>;
}) {
  const params = await searchParams;
  const reference = params.orderRef || params.order_id || params.orderId;
  redirect(reference ? "/confirmation?order_id=" + encodeURIComponent(reference) : "/confirmation");
}
