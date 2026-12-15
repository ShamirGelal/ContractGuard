import type { Invoice as Bill } from '@demo/billing';
import { current as load, standalone } from './index';

export function Summary(bill: Bill) {
  return <strong>{bill.total}</strong>;
}

export async function render() {
  const invoice = await load();
  const copy = invoice;
  const { total: amount } = copy;
  const second = await standalone();
  return [invoice.total, copy['total'], amount, second?.total, copy.tax];
}
