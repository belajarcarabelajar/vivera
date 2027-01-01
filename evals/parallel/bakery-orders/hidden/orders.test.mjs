import { expect, test } from 'bun:test';
import { checkOrder } from '../src/check.mjs';
import { confirmation } from '../src/confirmation.mjs';
import { kitchenList } from '../src/day.mjs';
import { exportOrders } from '../src/export.mjs';
import { priceOrder } from '../src/price.mjs';

const day = '2027-03-05';
const item = (product, count = 1, extra = {}) => ({ product, count, ...extra });
const order = (items, extra = {}) => ({ id: 7, customer: 'Ada', day, items, ...extra });
const linesOf = (text) => text.trimEnd().split('\n');
const column = (csv, name) => {
  const [head, ...rows] = linesOf(csv).map((line) => line.split(','));
  return rows.map((row) => row[head.indexOf(name)]);
};
const bring = (zone, address = 'Mill Lane 4') => ({ delivery: { zone, address } });

test('takes 10% off the goods and rounds it down to the cent', () => {
  expect(priceOrder(order([item('baguette')], { code: 'SPRING10' }))).toMatchObject({ goodsCents: 255, discountCents: 25, totalCents: 230 });
});

test('takes a fixed amount off, never more than the goods cost', () => {
  expect(priceOrder(order([item('rye', 2)], { code: 'WELCOME5' }))).toMatchObject({ discountCents: 500, totalCents: 400 });
  expect(priceOrder(order([item('rye')], { code: 'WELCOME5' }))).toMatchObject({ discountCents: 450, totalCents: 0 });
});

test('reads a code in small letters with spaces around it', () => {
  const typed = order([item('rye', 2)], { code: ' spring10 ' });
  expect(checkOrder(typed)).toEqual([]);
  expect(priceOrder(typed)).toMatchObject({ discountCents: 90, totalCents: 810 });
});

test('reports an unknown voucher and one that has ended', () => {
  const problems = (code, on) => checkOrder(order([item('rye')], { code, day: on }));
  expect(problems('SUMMER', day)).toEqual(['unknown voucher "SUMMER"']);
  expect(problems('SPRING10', '2027-04-30')).toEqual([]);
  expect(problems('SPRING10', '2027-05-01')).toEqual(['voucher SPRING10 ended on 2027-04-30']);
});

test('shows the voucher above the total of the confirmation', () => {
  const lines = linesOf(confirmation(order([item('rye', 2)], { code: 'SPRING10' })));
  expect(lines.slice(0, -1)).toContain('Voucher SPRING10: -€0.90');
  expect(lines.at(-1)).toBe('Total: €8.10');
});

test('exports the discount of every order, 0 for an empty code field', () => {
  const csv = exportOrders([order([item('rye', 2)], { code: 'SPRING10' }), order([item('rye')], { code: '' }), order([item('rye')])]);
  expect([column(csv, 'discount'), column(csv, 'total')]).toEqual([['90', '0', '0'], ['810', '450', '450']]);
});

test('adds the price of the delivery zone to the total', () => {
  expect(priceOrder(order([item('rye')], bring('town')))).toMatchObject({ goodsCents: 450, deliveryCents: 350, totalCents: 800 });
  expect(priceOrder(order([item('rye')], bring('region')))).toMatchObject({ deliveryCents: 700, totalCents: 1150 });
  expect(priceOrder(order([item('rye')]))).toMatchObject({ deliveryCents: 0, totalCents: 450 });
});

test('delivers free in town from €40.00, never in the region', () => {
  const cost = (items, zone) => priceOrder(order(items, bring(zone))).deliveryCents;
  const forty = [item('carrot'), item('baguette', 4), item('croissant')];
  expect(priceOrder(order(forty)).goodsCents).toBe(4000);
  expect([cost(forty, 'town'), cost(forty, 'region'), cost([item('cheese'), item('baguette', 3)], 'town')]).toEqual([0, 700, 350]);
});

test('reports an unknown zone and a missing address', () => {
  expect(checkOrder(order([item('rye')], bring('moon')))).toEqual(['unknown delivery zone "moon"']);
  expect(checkOrder(order([item('rye')], bring('town', '')))).toEqual(['the delivery needs an address']);
  expect(checkOrder(order([item('rye')], bring('town')))).toEqual([]);
});

test('confirms a delivery with its address and price', () => {
  const lines = linesOf(confirmation(order([item('rye')], bring('town'))));
  expect(lines[1]).toBe('Delivered on 2027-03-05');
  expect(lines.slice(2, -1)).toContain('Delivery to Mill Lane 4: €3.50');
  expect(lines.at(-1)).toBe('Total: €8.00');
});

test('confirms a free delivery as free', () => {
  expect(linesOf(confirmation(order([item('cheese', 2)], bring('town'))))).toContain('Delivery to Mill Lane 4: free');
});

test('exports the price of every delivery, 0 without one', () => {
  const csv = exportOrders([order([item('rye')], bring('region')), order([item('rye')])]);
  expect([column(csv, 'delivery'), column(csv, 'total')]).toEqual([['700', '0'], ['1150', '450']]);
});

test('lists the deliveries of a day by address, without cancelled orders', async () => {
  const { deliveryRoute } = await import('../src/day.mjs');
  const goods = [item('rye')];
  const orders = [
    order(goods, bring('town')), order(goods, { ...bring('region', 'Abbey Road 2'), customer: 'Bo' }), order(goods, { customer: 'Cy' }),
    order(goods, { ...bring('town', 'Church Street 1'), cancelled: true }), order(goods, { ...bring('town', 'Dock 3'), day: '2027-03-06' }),
  ];
  expect(deliveryRoute(orders, day)).toBe('Route 2027-03-05\nAbbey Road 2: Bo\nMill Lane 4: Ada\n');
});

test('charges the text on every cake and slices for free', () => {
  expect(priceOrder(order([item('carrot', 2, { text: 'Well done' }), item('rye', 1, { sliced: true })]))).toMatchObject({ goodsCents: 6450, totalCents: 6450 });
});

test('names the text and the slicing in the confirmation', () => {
  const lines = linesOf(confirmation(order([item('carrot', 2, { text: 'Well done' }), item('rye', 1, { sliced: true })])));
  expect(lines.slice(2, 4)).toEqual(['2 x Carrot cake "Well done": €60.00', '1 x Rye bread (sliced): €4.50']);
});

test('reports a text on bread and a text that is too long', () => {
  const problems = (product, text) => checkOrder(order([item(product, 1, { text })]));
  expect(problems('rye', 'Hi')).toEqual(['Rye bread cannot have a text']);
  expect(problems('carrot', 'x'.repeat(21))).toEqual(['the text on Carrot cake is longer than 20 characters']);
  expect(problems('carrot', 'x'.repeat(20))).toEqual([]);
});

test('reports slicing of anything but bread', () => {
  expect(checkOrder(order([item('carrot', 1, { sliced: true }), item('baguette', 1, { sliced: true })]))).toEqual(['Carrot cake cannot be sliced']);
});

test('counts items with another text or slicing apart in the kitchen', () => {
  const orders = [
    order([item('carrot', 1, { text: 'Well done' }), item('carrot', 1, { text: 'Hello' }), item('rye', 2, { sliced: true })]),
    order([item('carrot', 2, { text: 'Well done' }), item('carrot', 1, { text: '' }), item('carrot'), item('rye')]),
  ];
  expect(linesOf(kitchenList(orders, day)).slice(1).sort()).toEqual([
    'Carrot cake "Hello": 1', 'Carrot cake "Well done": 3', 'Carrot cake: 2', 'Rye bread (sliced): 2', 'Rye bread: 1',
  ]);
});

test('prices and confirms a plain order as before', () => {
  const plain = order([item('rye', 2), item('cheese', 40)]);
  expect(priceOrder(plain)).toMatchObject({ goodsCents: 128900, totalCents: 128900 });
  expect(confirmation(plain)).toBe('Order 7 for Ada\nPick up on 2027-03-05\n2 x Rye bread: €9.00\n40 x Cheesecake: €1,280.00\nTotal: €1,289.00\n');
});

test('keeps the first four columns of the export in place', () => {
  const rows = linesOf(exportOrders([order([item('rye', 2)])])).map((line) => line.split(',').slice(0, 4).join());
  expect(rows).toEqual(['id,day,customer,total', '7,2027-03-05,Ada,900']);
});

test('counts plain products for the kitchen without cancelled orders', () => {
  const orders = [order([item('rye', 2), item('carrot')]), order([item('rye')]), order([item('rye', 9)], { cancelled: true }), order([item('rye', 5)], { day: '2027-03-06' })];
  expect(kitchenList(orders, day)).toBe('Kitchen 2027-03-05\nCarrot cake: 1\nRye bread: 3\n');
});

test('reports every problem of the items at once', () => {
  expect(checkOrder(order([item('pizza'), item('rye', 0)]))).toEqual(['unknown product "pizza"', 'wrong count "0"']);
  expect(checkOrder(order([]))).toEqual(['the order is empty']);
});
