import * as assert from "assert";
import fakeIndexedDB from "../../fakeIndexedDB.js";
import FDBKeyRange from "../../FDBKeyRange.js";
import type FDBDatabase from "../../FDBDatabase.js";

// A SharedArrayBuffer, or a view on one, is a buffer source and so is a valid key. Converting it must produce a binary
// key holding a copy of its bytes, i.e. a plain ArrayBuffer. Covered upstream by the WPT
// IndexedDB/sharedarraybuffer-key.https.html.

const step = (request: any): Promise<any> =>
    new Promise((resolve, reject) => {
        request.onsuccess = (e: any) => resolve(e.target.result);
        request.onerror = (e: any) => reject(e.target.error);
    });

const openDb = (): Promise<FDBDatabase> => {
    const request = fakeIndexedDB.open("test" + Math.random());
    request.onupgradeneeded = (e: any) => {
        e.target.result.createObjectStore("store");
    };
    return step(request);
};

const createSharedView = () => {
    const view = new Uint8Array(new SharedArrayBuffer(4));
    view.set([1, 2, 3, 4]);
    return view;
};

describe("SharedArrayBuffer keys", () => {
    for (const [description, makeKey, makeExpected] of [
        [
            "SharedArrayBuffer",
            (view: Uint8Array) => view.buffer,
            () => new Uint8Array([1, 2, 3, 4]),
        ],
        [
            "SharedArrayBuffer-backed view",
            (view: Uint8Array) => view,
            () => new Uint8Array([1, 2, 3, 4]),
        ],
        [
            "SharedArrayBuffer in an array",
            (view: Uint8Array) => [view.buffer],
            () => [new Uint8Array([1, 2, 3, 4])],
        ],
    ] as const) {
        it(`can use a ${description} as a key`, async () => {
            const db = await openDb();
            const view = createSharedView();

            const tx = db.transaction("store", "readwrite");
            const store = tx.objectStore("store");
            const put = step(store.put("value", makeKey(view)));

            // Modifying the shared memory after put should have no effect
            view.fill(0);

            const get = step(store.get(makeExpected()));
            await put;
            assert.equal(await get, "value");

            const keys = await step(
                db.transaction("store").objectStore("store").getAllKeys(),
            );
            assert.equal(keys.length, 1);
            const key = Array.isArray(keys[0]) ? keys[0][0] : keys[0];
            assert.ok(
                key instanceof ArrayBuffer,
                `expected ArrayBuffer key, got ${Object.prototype.toString.call(key)}`,
            );
            assert.deepEqual(Array.from(new Uint8Array(key)), [1, 2, 3, 4]);
        });
    }

    it("can compare SharedArrayBuffer keys", () => {
        const view = createSharedView();
        assert.equal(
            fakeIndexedDB.cmp(view.buffer, new Uint8Array([1, 2, 3, 4])),
            0,
        );
        assert.equal(fakeIndexedDB.cmp(view, new Uint8Array([1, 2, 3])), 1);
        assert.ok(
            FDBKeyRange.only(view).includes(new Uint8Array([1, 2, 3, 4])),
        );
    });
});
