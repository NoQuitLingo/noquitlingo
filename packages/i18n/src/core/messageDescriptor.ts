import type { MessageKey } from "../generated/message-keys";

export type MessagePrimitive =
  string | number | boolean | Date | null | undefined;

/**
 * Message values may reference another descriptor so domain projections can
 * compose locale-neutral phrases without translating below the UI boundary.
 */
export type MessageValue = MessagePrimitive | MessageDescriptor;

export type MessageValues = Readonly<Record<string, MessageValue>>;

export interface MessageDescriptor<K extends MessageKey = MessageKey> {
  id: K;
  values?: MessageValues;
}

export function isMessageDescriptor(
  value: unknown,
): value is MessageDescriptor {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { id?: unknown }).id === "string"
  );
}

export function message<K extends MessageKey>(
  id: K,
  values?: MessageValues,
): MessageDescriptor<K> {
  return values ? { id, values } : { id };
}
