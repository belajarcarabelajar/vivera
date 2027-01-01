export function logOrder(log, { id, customer, lines }) {
  log.write('INFO', `order ${id} from ${customer}`);
  for (const line of lines) log.write('INFO', `order ${id} has ${line}`);
}
