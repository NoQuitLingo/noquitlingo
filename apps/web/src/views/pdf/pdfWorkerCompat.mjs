const promiseConstructor = Promise;

if (typeof promiseConstructor.withResolvers !== "function") {
  promiseConstructor.withResolvers = () => {
    let resolve;
    let reject;
    const promise = new Promise((nextResolve, nextReject) => {
      resolve = nextResolve;
      reject = nextReject;
    });
    return { promise, resolve, reject };
  };
}

if (typeof promiseConstructor.try !== "function") {
  promiseConstructor.try = (callback, ...args) =>
    new Promise((resolve) => resolve(callback(...args)));
}

if (typeof URL.parse !== "function") {
  URL.parse = (url, base) => {
    try {
      return new URL(url, base);
    } catch {
      return null;
    }
  };
}

if (typeof Uint8Array.prototype.toHex !== "function") {
  Object.defineProperty(Uint8Array.prototype, "toHex", {
    value() {
      return Array.from(this, (byte) => byte.toString(16).padStart(2, "0")).join("");
    },
    configurable: true,
    writable: true,
  });
}

if (typeof Map.prototype.getOrInsertComputed !== "function") {
  Object.defineProperty(Map.prototype, "getOrInsertComputed", {
    value(key, callback) {
      if (this.has(key)) return this.get(key);
      const value = callback(key);
      this.set(key, value);
      return value;
    },
    configurable: true,
    writable: true,
  });
}

if (typeof WeakMap.prototype.getOrInsertComputed !== "function") {
  Object.defineProperty(WeakMap.prototype, "getOrInsertComputed", {
    value(key, callback) {
      if (this.has(key)) return this.get(key);
      const value = callback(key);
      this.set(key, value);
      return value;
    },
    configurable: true,
    writable: true,
  });
}

if (typeof Math.sumPrecise !== "function") {
  Math.sumPrecise = (values) => {
    let sum = 0;
    for (const value of values) {
      sum += value;
    }
    return sum;
  };
}

if (typeof ArrayBuffer.prototype.transferToFixedLength !== "function") {
  Object.defineProperty(ArrayBuffer.prototype, "transferToFixedLength", {
    value(newByteLength) {
      const length = newByteLength ?? this.byteLength;
      const target = new ArrayBuffer(length);
      new Uint8Array(target).set(
        new Uint8Array(this, 0, Math.min(this.byteLength, length)),
      );
      return target;
    },
    configurable: true,
    writable: true,
  });
}

if (typeof ReadableStream !== "undefined" && typeof ReadableStream.prototype[Symbol.asyncIterator] !== "function") {
  Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
    async *value() {
      const reader = this.getReader();
      try {
        while (true) {
          const result = await reader.read();
          if (result.done) return;
          yield result.value;
        }
      } finally {
        reader.releaseLock();
      }
    },
    configurable: true,
    writable: true,
  });
}

await import("pdfjs-dist/build/pdf.worker.mjs");
