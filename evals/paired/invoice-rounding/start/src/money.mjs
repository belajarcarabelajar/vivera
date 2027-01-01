export function roundUnits(value) {
  return Math.round(value);
}

export function formatUnits(units) {
  return (units / 100).toFixed(2);
}
