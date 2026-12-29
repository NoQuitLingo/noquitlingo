import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const openModalStack: symbol[] = [];
let bodyScrollLockCount = 0;
let bodyOverflowBeforeLock = "";

function pushOpenModal(token: symbol) {
  const existingIndex = openModalStack.indexOf(token);
  if (existingIndex >= 0) openModalStack.splice(existingIndex, 1);
  openModalStack.push(token);
}

function removeOpenModal(token: symbol) {
  const index = openModalStack.indexOf(token);
  const wasTopmost = index === openModalStack.length - 1;
  if (index >= 0) openModalStack.splice(index, 1);
  return wasTopmost;
}

function isTopmostModal(token: symbol) {
  return openModalStack[openModalStack.length - 1] === token;
}

function lockBodyScroll() {
  if (bodyScrollLockCount === 0) {
    bodyOverflowBeforeLock = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  bodyScrollLockCount += 1;
}

function unlockBodyScroll() {
  bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
  if (bodyScrollLockCount === 0) {
    document.body.style.overflow = bodyOverflowBeforeLock;
    bodyOverflowBeforeLock = "";
  }
}

interface UseModalFocusOptions {
  open: boolean;
  onClose: () => void;
  closeDisabled?: boolean;
  focusContainerOnOpen?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Applies the keyboard and focus behavior expected from custom modal dialogs.
 * Only the topmost open modal responds when dialogs are nested.
 */
export function useModalFocus<T extends HTMLElement>({
  open,
  onClose,
  closeDisabled = false,
  focusContainerOnOpen = false,
  initialFocusRef,
}: UseModalFocusOptions) {
  const containerRef = useRef<T>(null);
  const modalTokenRef = useRef(Symbol("modal"));
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);
  const focusContainerOnOpenRef = useRef(focusContainerOnOpen);
  const initialFocusRefRef = useRef(initialFocusRef);

  // Keyboard events must see the latest committed props, never a suspended render.
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    closeDisabledRef.current = closeDisabled;
    focusContainerOnOpenRef.current = focusContainerOnOpen;
    initialFocusRefRef.current = initialFocusRef;
  }, [onClose, closeDisabled, focusContainerOnOpen, initialFocusRef]);

  useEffect(() => {
    if (!open) return;

    const container = containerRef.current;
    if (!container) return;

    const token = modalTokenRef.current;
    const previouslyFocusedElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    pushOpenModal(token);
    lockBodyScroll();

    const focusableElements = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((element) => {
        const style = window.getComputedStyle(element);
        return (
          !element.hasAttribute("disabled") &&
          element.tabIndex >= 0 &&
          !element.hidden &&
          !element.closest('[aria-hidden="true"]') &&
          style.display !== "none" &&
          style.visibility !== "hidden"
        );
      });

    const focusInitialElement = () => {
      const requestedInitialFocus = initialFocusRefRef.current?.current;
      const target =
        requestedInitialFocus && container.contains(requestedInitialFocus)
          ? requestedInitialFocus
          : focusContainerOnOpenRef.current
            ? container
            : focusableElements()[0] || container;
      target.focus({ preventScroll: true });
    };

    focusInitialElement();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isTopmostModal(token) || event.defaultPrevented) return;

      if (event.key === "Escape") {
        if (closeDisabledRef.current) return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = focusableElements();
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeElement = document.activeElement;

      const activeFocusable =
        activeElement instanceof HTMLElement &&
        focusable.includes(activeElement);
      if (
        !(activeElement instanceof Node) ||
        !container.contains(activeElement) ||
        !activeFocusable
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const wasTopmost = removeOpenModal(token);
      unlockBodyScroll();
      if (wasTopmost && previouslyFocusedElement?.isConnected) {
        previouslyFocusedElement.focus({ preventScroll: true });
      }
    };
  }, [open]);

  return containerRef;
}
