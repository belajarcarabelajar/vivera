export function formatLine(time, level, message) {
  return `${time.toISOString()} ${level} ${message.replaceAll('\n', '\\n')}\n`;
}

export function parseLine(line) {
  const [time, level, ...words] = line.split(' ');
  return { time: new Date(time), level, message: words.join(' ') };
}
