/** Unset enables availability; explicit legacy flags remain opt-outs. */
export function localDictionariesEnabled() {
  const flag = process.env.NOQUITLINGO_LINKED_DICTIONARIES_EXPERIMENTAL;
  return (flag === undefined || flag === "1") && !process.mas;
}

/** Engine admission remains exact; availability is not release qualification. */
export function dictionaryRuntimeEnabled() {
  return (
    localDictionariesEnabled() &&
    (process.env.NOQUITLINGO_DICTIONARY_RUNTIME_EXPERIMENTAL === undefined ||
      process.env.NOQUITLINGO_DICTIONARY_RUNTIME_EXPERIMENTAL === "1") &&
    process.versions.electron === "44.9.1" &&
    process.versions.chrome === "152.0.7977.167"
  );
}
