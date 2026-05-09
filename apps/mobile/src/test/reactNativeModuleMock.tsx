import React from "react";
import { createReactNativeMock } from "./reactNativeTestingMocks";

const reactNativeMock = createReactNativeMock(React);

export const ActivityIndicator = reactNativeMock.ActivityIndicator;
export const Animated = reactNativeMock.Animated;
export const Dimensions = reactNativeMock.Dimensions;
export const KeyboardAvoidingView = reactNativeMock.KeyboardAvoidingView;
export const Modal = reactNativeMock.Modal;
export const PanResponder = reactNativeMock.PanResponder;
export const Platform = reactNativeMock.Platform;
export const Pressable = reactNativeMock.Pressable;
export const ScrollView = reactNativeMock.ScrollView;
export const StyleSheet = reactNativeMock.StyleSheet;
export const Switch = reactNativeMock.Switch;
export const Text = reactNativeMock.Text;
export const TextInput = reactNativeMock.TextInput;
export const TouchableOpacity = reactNativeMock.TouchableOpacity;
export const View = reactNativeMock.View;

export default reactNativeMock;
