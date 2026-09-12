import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const webRoot = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));

async function lintJsx(source: string) {
  // Start outside Web to exercise ESLint 10's file-relative config discovery.
  const eslint = new ESLint({ cwd: repositoryRoot });
  const [result] = await eslint.lintText(source, {
    filePath: `${webRoot}/src/lint-contract-fixture.jsx`,
  });
  return result;
}

describe("ESLint 10 Web configuration", () => {
  it("resolves JSX references without exempting unused uppercase names", async () => {
    const used = await lintJsx(`
      import { Card } from "./card.jsx";
      export default function Example() { return <Card />; }
    `);
    expect(used.errorCount).toBe(0);

    const unused = await lintJsx(`
      const UnusedCard = 1;
      export default function Example() { return <div />; }
    `);
    expect(unused.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: "no-unused-vars", severity: 2 }),
      ]),
    );

    const missing = await lintJsx(`
      export default function Example() { return <MissingCard />; }
    `);
    expect(missing.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: "no-undef", severity: 2 }),
      ]),
    );
  });

  it("keeps the new core recommended checks enabled", async () => {
    const result = await lintJsx(`
      let value;
      console.log(value);
      let count = 0;
      count = 1;
      console.log(count);
      try { JSON.parse("invalid"); }
      catch (error) { throw new Error("Unable to parse"); }
    `);
    const rules = result.messages.map((message) => message.ruleId);
    expect(rules).toEqual(
      expect.arrayContaining([
        "no-unassigned-vars",
        "no-useless-assignment",
        "preserve-caught-error",
      ]),
    );
  });

  it("resolves the TypeScript project from the config rather than the caller directory", async () => {
    const eslint = new ESLint({ cwd: repositoryRoot });
    const config = await eslint.calculateConfigForFile(
      `${webRoot}/src/hooks/useModalFocus.ts`,
    );
    expect(config.languageOptions.parserOptions).toMatchObject({
      project: "./tsconfig.eslint.json",
      tsconfigRootDir: resolve(webRoot),
    });
  });
});
