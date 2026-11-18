/** Narrow portable css-tree 3 exports, typed using DefinitelyTyped's AST API.
 * The full entry point loads Node-specific grammar data we do not need. */
declare module "css-tree/parser" {
  const parse: typeof import("css-tree").parse;
  export default parse;
}
declare module "css-tree/walker" {
  const walk: typeof import("css-tree").walk;
  export default walk;
}
declare module "css-tree/generator" {
  const generate: typeof import("css-tree").generate;
  export default generate;
}
declare module "css-tree/utils" {
  export const List: typeof import("css-tree").List;
  export type List<T> = import("css-tree").List<T>;
  export const ident: typeof import("css-tree").ident;
}
declare module "css-tree/tokenizer" {
  export function tokenize(source: string, onToken: (type: number, start: number, end: number) => void): void;
  export const tokenTypes: {
    Function: number; LeftParenthesis: number; RightParenthesis: number;
    LeftSquareBracket: number; RightSquareBracket: number;
    LeftCurlyBracket: number; RightCurlyBracket: number;
  };
}
