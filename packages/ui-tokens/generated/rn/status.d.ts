export declare const statusStyles: Record<string, { borderColor: string; backgroundColor: string; textColor: string }>;
export declare const statusToViewStyle: (key: keyof typeof statusStyles) => { borderColor: string; backgroundColor: string };
export declare const statusToTextStyle: (key: keyof typeof statusStyles) => { color: string };
declare const _default: { statusStyles: typeof statusStyles; statusToViewStyle: typeof statusToViewStyle; statusToTextStyle: typeof statusToTextStyle };
export default _default;
