/* Test double with nested documents and atomic serialized transactions. */
export function memoryFirestore(store: Map<string, any>) {
  let counter = 0;
  const versions = new Map<string, number>();
  const put = (path: string, data: any) => {
    versions.set(path, (versions.get(path) ?? 0) + 1);
    store.set(path, structuredClone(data));
  };
  let lock: Promise<unknown> = Promise.resolve();
  const projections: string[][] = [];
  const doc = (path: string): any => ({
    id: path.split("/").at(-1), path,
    parent: { where: (field: string, op: string, value: unknown) => collection(path.split("/").slice(0, -1).join("/")).where(field, op, value) },
    collection: (name: string) => collection(`${path}/${name}`),
    get: async () => {
      const data = structuredClone(store.get(path));
      const version = versions.get(path) ?? 0;
      return { id: path.split("/").at(-1), exists: store.has(path), data: () => structuredClone(data), ref: doc(path),
        updateTime: store.has(path) ? { version, isEqual: (other: { version: number }) => other.version === version } : undefined };
    },
    set: async (data: any) => put(path, data),
    update: async (data: any) => put(path, { ...store.get(path), ...data }),
    create: async (data: any) => { if (store.has(path)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 }); put(path, data); },
  });
  const collection = (path: string, filters: Array<[string, unknown, string?]> = [], limit = Infinity, fields?: string[]): any => ({
    doc: (id = `doc_${++counter}`) => doc(`${path}/${id}`),
    where: (field: string, op: string, value: unknown) => collection(path, [...filters, [field, value, op]], limit, fields),
    select: (...names: string[]) => { projections.push(names); return collection(path, filters, limit, names); },
    limit: (n: number) => collection(path, filters, n, fields),
    get: async () => {
      const keys = [...store.keys()].filter(k => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/") && filters.every(([f, v, op]) => op === "in" ? (v as Array<{path:string}>).some(ref => ref.path === k) : f === "__name__" ? k === (v as {path:string}).path : store.get(k)[f] === v)).slice(0, limit);
      const docs = await Promise.all(keys.map(async k => { const snap = await doc(k).get(); return fields ? { ...snap, data: () => Object.fromEntries(fields.filter(f => f in snap.data()).map(f => [f,snap.data()[f]])) } : snap; })); return { empty: !docs.length, docs };
    },
  });
  const batch = () => {
    const pending: Array<() => Promise<void>> = [];
    return { set: (ref: any, value: any) => pending.push(() => ref.set(value)), update: (ref: any, value: any) => pending.push(() => ref.update(value)),
      create: (ref: any, value: any) => pending.push(() => ref.create(value)), commit: async () => { for (const f of pending) await f(); } };
  };
  return { collection, batch, projections, getAll: (...refs: Array<{ get: () => Promise<unknown> }>) => Promise.all(refs.map(ref => ref.get())), runTransaction: (fn: (tx: any) => Promise<any>) => {
    const operation = lock.then(async () => { const writes = batch(); const result = await fn({ get: (ref: any) => ref.get(), ...writes }); await writes.commit(); return result; });
    lock = operation.catch(() => {}); return operation;
  } };
}
