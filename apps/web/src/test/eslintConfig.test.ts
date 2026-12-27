import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

const webRoot = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const jsxFixturePath = `${webRoot}/src/lint-contract-fixture.jsx`;
// Start outside Web to exercise ESLint 10's file-relative config discovery.
const eslint = new ESLint({ cwd: repositoryRoot });

beforeAll(async () => {
  // Load the real parser/plugins as fixture setup, not in the first rule case's
  // assertion budget. Every case still lints its own source with the real rules.
  await eslint.calculateConfigForFile(jsxFixturePath);
});

async function lintJsx(source: string) {
  const [result] = await eslint.lintText(source, {
    filePath: jsxFixturePath,
  });
  return result;
}

describe("ESLint 10 Web configuration", () => {
  it.each([
    'alert("message")',
    'confirm("question")',
    'prompt("value")',
    'window.confirm("question")',
    'globalThis.alert("message")',
    'self["prompt"]("value")',
    'window?.confirm?.("question")',
    '(confirm)("question")',
  ])("rejects native browser dialogs: %s", async (source) => {
    const result = await lintJsx(source);
    expect(
      result.messages.some(
        ({ ruleId }) =>
          ruleId === "no-restricted-globals" ||
          ruleId === "no-restricted-properties",
      ),
    ).toBe(true);
  });

  it("directs destructive dialog buttons to the shared confirmation", async () => {
    const result = await lintJsx(`
      import { DialogButton, ConfirmDialog } from "./components/ui/Dialog";
      export default function Example({ busy }) {
        return <>
          <DialogButton variant="secondary">Close</DialogButton>
          <DialogButton variant={busy ? "secondary" : "danger"}>Remove</DialogButton>
          <ConfirmDialog confirmVariant="danger" />
        </>;
      }
    `);
    const violations = result.messages.filter(
      (m) => m.ruleId === "no-restricted-syntax",
    );
    expect(violations).toHaveLength(1);
    expect(violations[0].message).toContain("ConfirmDialog");
  });

  it("does not confuse custom actions or text with browser dialogs", async () => {
    const result = await lintJsx(`
      const actions = { confirm: () => undefined };
      actions . confirm();
      actions["confirm"]();
      const copy = "window.confirm(question)";
      // window.confirm("comment");
      export default function Dialog() { return <button onClick={() => actions.confirm()}>{copy}</button>; }
    `);
    expect(result.errorCount).toBe(0);
  });

  it("requires bounded logging outside the three explicit sinks", async () => {
    expect(
      (await lintJsx('console["error"]("private payload")')).messages,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: "no-console", severity: 2 }),
      ]),
    );
    const eslint = new ESLint({ cwd: repositoryRoot });
    for (const path of [
      "components/content/registry.ts",
      "utils/actionFailureReporting.ts",
      "utils/logBridge.ts",
    ]) {
      const config = await eslint.calculateConfigForFile(
        `${webRoot}/src/${path}`,
      );
      expect(config.rules["no-console"][0]).toBe(0);
    }
  });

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
