import { summary } from './summary.mjs';
import { sync } from './sync.mjs';

export function runSync({ laptop, phone, readState, writeState, clock, log }) {
  const state = JSON.parse(readState() || '{}');
  const result = sync({ laptop, phone, state, clock });
  writeState(JSON.stringify(result.state));
  log(summary(result));
}
