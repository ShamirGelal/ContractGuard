import { billing } from '@demo/billing';

export async function unrelated() {
  const sameName = { total: 8 };
  const wrongHost = await (await fetch('https://other.example/invoices/17')).json();
  const post = await (await fetch('https://billing.example/invoices/17', { method: 'POST' })).json();
  const different = await billing.getReceipt('R1');
  return [sameName.total, wrongHost.total, post.total, different.total];
}
export function shadow(billing: { getInvoice(): { total: number } }) {
  const invoice = billing.getInvoice();
  return invoice.total;
}
export function sameType(bill: { total: string }) {
  return bill.total;
}
export const note = 'bill.total';
// const {total} = await billing.getInvoice();
