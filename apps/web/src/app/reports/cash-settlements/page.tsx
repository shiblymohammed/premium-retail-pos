import { redirect } from 'next/navigation';

export default function CashSettlementsPage() {
  redirect('/reports?tab=cashSettlements');
}
