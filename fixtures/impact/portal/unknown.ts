import { lookup } from './missing';
import { getInvoice } from '@demo/billing';

export async function unknown(key: string, url: string) {
  const bill = await getInvoice('INV-5');
  const unsafe: any = bill;
  const remote = await fetch(url);
  const missing = await lookup();
  let mutable = bill;
  mutable = {total: 4};
  return [bill[key], unsafe.total, remote, missing.total, mutable.total, unresolved.total];
}
