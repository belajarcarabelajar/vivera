import { decimalsOf } from './currencies.mjs';
import { roundUnits } from './money.mjs';
import { sumByRate } from './taxes.mjs';

const sumAll = (values) => values.reduce((all, value) => all + value, 0);

function shareOut(discount, nets) {
  if (discount === 0) return nets.map(() => 0);
  const whole = sumAll(nets);
  const shares = nets.map((net) => Math.floor(discount * net / whole));
  const left = discount - sumAll(shares);
  return shares.map((share, i) => share + (i < left ? 1 : 0));
}

export function buildInvoice({ number, currency, dueDate, discount = 0, lines }) {
  decimalsOf(currency);
  const priced = lines.map((line) => {
    const percent = line.discountPercent ?? 0;
    if (!(percent >= 0 && percent <= 100)) throw new Error('Discount must be between 0 and 100');
    const gross = roundUnits(line.quantity * line.unitPrice);
    const off = roundUnits(gross * percent / 100);
    return { ...line, discount: off, net: gross - off };
  });
  const nets = priced.map((line) => line.net);
  if (discount > 0 && discount > sumAll(nets)) throw new Error('Discount is larger than the invoice');
  const shares = shareOut(discount, nets);
  const taxes = sumByRate(priced.map((line, i) => ({ taxRate: line.taxRate, net: line.net - shares[i], tax: 0 })))
    .map((row) => ({ ...row, tax: roundUnits(row.net * row.rate / 100) }));
  const net = sumAll(taxes.map((row) => row.net));
  const tax = sumAll(taxes.map((row) => row.tax));
  return { number, currency, dueDate, lines: priced, discount, taxes, net, tax, total: net + tax };
}
