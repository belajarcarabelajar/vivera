export function subject(report) {
  const [, week] = /^Week of (.+)$/m.exec(report);
  const [, total] = /^Total: .*net (.+)$/m.exec(report);
  return `Sales week of ${week}: ${total}`;
}
