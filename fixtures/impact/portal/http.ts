export async function display() {
  const response = await fetch('https://billing.example/invoices/17?expand=tax');
  const bill = await response.json();
  const total = bill.total;
  if (typeof total !== 'number') throw new Error('Bad total');
  return total + 1;
}

export async function format() {
  const value = await (await fetch(new URL('/invoices/17', 'https://billing.example'))).json();
  const { total } = value;
  if (typeof total !== 'number' && total == null) throw new Error('Missing');
  return String(total);
}
