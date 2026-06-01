export function shouldShowStorybookOpener(env: { DEV?: boolean }) {
  return env.DEV === true;
}
