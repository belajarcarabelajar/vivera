export const PRODUCTS = {
  baguette: { name: 'Baguette', kind: 'bread', cents: 255 },
  carrot: { name: 'Carrot cake', kind: 'cake', cents: 2800 },
  cheese: { name: 'Cheesecake', kind: 'cake', cents: 3200 },
  croissant: { name: 'Croissant', kind: 'pastry', cents: 180 },
  rye: { name: 'Rye bread', kind: 'bread', cents: 450 },
};

export function itemName({ product, text, sliced }) {
  return `${PRODUCTS[product].name}${text ? ` "${text}"` : ''}${sliced ? ' (sliced)' : ''}`;
}
