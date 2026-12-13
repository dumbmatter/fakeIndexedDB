// Loading fake-indexeddb with both require and import gives two separate copies of the library. Like "instanceof",
// cursor code from one copy must not treat an object store from the other copy as an object store.

import assert from "node:assert";
import { createRequire } from "node:module";

const copies = {
    require: createRequire(import.meta.url)("fake-indexeddb"),
    import: await import("fake-indexeddb"),
};
assert.notStrictEqual(copies.require.IDBCursor, copies.import.IDBCursor);

// Opens a cursor on an object store and calls callback with it while its transaction is active
const withCursor = (copy, callback) =>
    new Promise((resolve, reject) => {
        const openRequest = copy.indexedDB.open("test");
        openRequest.onupgradeneeded = () => {
            openRequest.result.createObjectStore("store").add("value", "key");
        };
        openRequest.onerror = () => reject(openRequest.error);
        openRequest.onsuccess = () => {
            const request = openRequest.result
                .transaction("store")
                .objectStore("store")
                .openCursor();
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                request.onsuccess = null;
                try {
                    resolve(callback(request.result));
                } catch (error) {
                    reject(error);
                }
            };
        };
    });

for (const [a, b] of [
    ["require", "import"],
    ["import", "require"],
]) {
    await withCursor(copies[a], (cursor) =>
        copies[a].IDBCursor.prototype.continue.call(cursor),
    );
    await assert.rejects(
        withCursor(copies[a], (cursor) =>
            copies[b].IDBCursor.prototype.continue.call(cursor),
        ),
        TypeError,
        `the ${b} copy accepted an object store from the ${a} copy`,
    );
}
