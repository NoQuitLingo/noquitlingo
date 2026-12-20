/**
 * Only the managed App may opt back into selected ASR profiles. Dictionary,
 * recovery and package probes must not get them from the shell or dotenv.
 * @param {NodeJS.ProcessEnv} base
 * @returns {NodeJS.ProcessEnv}
 */
export function isolatedChildEnv(base) {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    // Windows treats differently cased environment keys as the same name.
    if (
      /^(?:ASR_|LUMORALINGO_ASR_PROCESS_ONLY$|TRANSCRIPTION_SERVICE_API_KEYS$)/i.test(
        key,
      )
    )
      delete env[key];
  }
  // Desktop's loopback runtime isn't an externally authenticated worker.
  env.TRANSCRIPTION_SERVICE_API_KEYS = "[]";
  env.LUMORALINGO_ASR_PROCESS_ONLY = "1";
  return env;
}
