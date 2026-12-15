import { billing as sdk, getInvoice as load } from '@demo/billing';

export const invoice = () => sdk.getInvoice('INV-7');
export async function standalone() {
  return await load('INV-8');
}
