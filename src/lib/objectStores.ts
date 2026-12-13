// Every FDBObjectStore adds itself here when it is constructed, so FDBCursor can check whether its source is an object
// store without importing FDBObjectStore, which would cause a circular import. Like "instanceof FDBObjectStore", this
// only matches object stores created by this copy of fake-indexeddb.
export const objectStores = new WeakSet<object>();
