export interface GeneratedToken {
  name: string;
  path: string[];
  type: string;
  value: unknown;
  resolvedValue: unknown;
  description: string;
  extensions: Record<string, unknown>;
}
export declare const tokens: GeneratedToken[];
export default tokens;
