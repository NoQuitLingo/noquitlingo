/** Qualification attaches to an exact binary, not a minimum Chromium version. */
export function dictionaryRuntimeEnabled() {
  return (
    process.env.LUMORALINGO_LINKED_DICTIONARIES_EXPERIMENTAL === "1" &&
    process.env.LUMORALINGO_DICTIONARY_RUNTIME_EXPERIMENTAL === "1" &&
    !process.mas &&
    process.versions.electron === "44.7.0" &&
    process.versions.chrome === "152.0.7977.130"
  );
}
