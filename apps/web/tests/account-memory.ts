/** In-memory Storage for node vitest. Account tests need localStorage and sessionStorage. */

export function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

export function installAccountMemory(): { local: Storage; session: Storage } {
  const local = memoryStorage();
  const session = memoryStorage();
  const windowTarget = new EventTarget();
  Object.defineProperty(globalThis, 'window', { value: windowTarget, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true, writable: true });
  Object.defineProperty(windowTarget, 'localStorage', { value: local, configurable: true });
  Object.defineProperty(windowTarget, 'sessionStorage', { value: session, configurable: true });
  Object.defineProperty(windowTarget, 'dispatchEvent', {
    value: windowTarget.dispatchEvent.bind(windowTarget),
    configurable: true,
  });
  return { local, session };
}

export const FIRM_A = {
  slug: 'sec-crd-106176',
  name: 'Weinberger Asset Management',
  crd: '106176',
  kind: 'official_firm' as const,
};

export const FIRM_B = {
  slug: 'sec-crd-104571',
  name: 'Second Research Firm',
  crd: '104571',
  kind: 'official_firm' as const,
};

export const FIRM_C = {
  slug: 'sec-crd-110441',
  name: 'Third Research Firm',
  crd: '110441',
  kind: 'official_firm' as const,
};
