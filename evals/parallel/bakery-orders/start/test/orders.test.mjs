import { expect, test } from 'bun:test';
import { checkOrder } from '../src/check.mjs';
import { confirmation } from '../src/confirmation.mjs';
import { kitchenList } from '../src/day.mjs';
import { priceOrder } from '../src/price.mjs';

const order = { id: 7, customer: 'Ada', day: '2027-03-05', items: [{ product: 'rye', count: 2 }, { product: 'croissant', count: 4 }] };

test('accepts a good order and names an unknown product', () => {
  expect(checkOrder(order)).toEqual([]);
  expect(checkOrder({ ...order, items: [{ product: 'pizza', count: 1 }] })).toEqual(['unknown product "pizza"']);
});

test('adds up the goods', () => {
  expect(priceOrder(order).totalCents).toBe(1620);
});

test('confirms the total', () => {
  expect(confirmation(order)).toContain('Total: €16.20\n');
});

test('lists what the kitchen bakes on a day', () => {
  expect(kitchenList([order], '2027-03-05')).toBe('Kitchen 2027-03-05\nCroissant: 4\nRye bread: 2\n');
});
