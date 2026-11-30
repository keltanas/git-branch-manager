export function formatMessage(
  message: string,
  args?: ReadonlyArray<string | number>,
): string {
  return message.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = args?.[Number(index)];
    return value === undefined ? match : String(value);
  });
}
