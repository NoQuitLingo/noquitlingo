export const scheduleOnRN = <Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
  ...args: Args
) => callback(...args);
