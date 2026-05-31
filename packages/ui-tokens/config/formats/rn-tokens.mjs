export function formatRnTokens(name, value) {
  if (name?.dictionary) {
    value = name.dictionary.allTokens.map((token) => ({
      name: token.name,
      path: token.path,
      type: token.type ?? token.$type,
      value: token.value ?? token.$value,
    }));
    name = "tokens";
  }
  const serialized = JSON.stringify(value, null, 2);
  return `export const ${name} = ${serialized};\nexport default ${name};\n`;
}

export default formatRnTokens;
