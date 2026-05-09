import React from "react";
import { createSafeAreaContextMock } from "./reactNativeTestingMocks";

const safeAreaContextMock = createSafeAreaContextMock(React);

export const SafeAreaProvider = safeAreaContextMock.SafeAreaProvider;
export const SafeAreaView = safeAreaContextMock.SafeAreaView;
export const useSafeAreaInsets = safeAreaContextMock.useSafeAreaInsets;

export default safeAreaContextMock;
